// ============================================================
// POST /api/v1/admin/orders/trigger-refund
// Module 6 / F-003 (Section C.5 Option A — Full Refunds Only)
// Authoritative captured payment enforcement (AUD-01), legacy provider lookup,
// strict Razorpay refund amount/currency validation, and single finalizer.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import * as crypto from "crypto";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { requireSuperAdmin, getAuthErrorStatus } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import type { OrderRefundAttempt, RefundProviderCoverage, RefundProviderStatus } from "@/lib/firestoreSchema";
import { getAuthoritativeCapturedPayment } from "@/lib/orders/statusTransitions";
import {
  finalizeVerifiedFullRefundTx,
  flushRefundOutboxJobsBestEffort,
} from "@/lib/orders/refundFinalizer";

const LEASE_TTL_MS = 30_000;
const RAZORPAY_TIMEOUT_MS = 15_000;

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}

interface VerifiedLegacyCapture {
  capturedAmountPaise: number;
  capturedCurrency: "INR";
  capturedEvidenceSource: "provider_payment_lookup";
}

async function verifyLegacyPaymentAtProvider(params: {
  paymentId: string;
  expectedAmountPaise: number;
  expectedRazorpayOrderId: string | null;
  authToken: string;
}): Promise<
  | { ok: true; evidence: VerifiedLegacyCapture }
  | { ok: false; status: 409 | 502 | 504; code: string; error: string }
> {
  let httpStatus: number;
  let rawBody = "";
  try {
    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}`,
      {
        method: "GET",
        headers: { Authorization: `Basic ${params.authToken}` },
        signal: AbortSignal.timeout(RAZORPAY_TIMEOUT_MS),
      }
    );
    httpStatus = res.status;
    rawBody = await res.text();
  } catch (err: unknown) {
    const isTimeout =
      err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      code: isTimeout ? "PROVIDER_LOOKUP_TIMEOUT" : "PROVIDER_LOOKUP_FAILED",
      error: "Failed to verify legacy captured payment with Razorpay",
    };
  }

  if (httpStatus >= 500) {
    return {
      ok: false,
      status: 502,
      code: "PROVIDER_LOOKUP_FAILED",
      error: `Razorpay payment lookup failed with HTTP ${httpStatus}`,
    };
  }

  if (httpStatus < 200 || httpStatus >= 300) {
    return {
      ok: false,
      status: 409,
      code: "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT",
      error: `Unable to verify captured payment at provider (HTTP ${httpStatus})`,
    };
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const json: unknown = rawBody ? JSON.parse(rawBody) : null;
    if (json && typeof json === "object" && !Array.isArray(json)) {
      parsed = json as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (!parsed) {
    return {
      ok: false,
      status: 502,
      code: "MALFORMED_PROVIDER_RESPONSE",
      error: "Malformed payment lookup response from Razorpay",
    };
  }

  // All 6 legacy capture verification checks must pass (fail closed — never assume grandTotal)
  const check1IdMatches = parsed.id === params.paymentId;
  const check2StatusCaptured = parsed.status === "captured";
  const check3CurrencyInr = parsed.currency === "INR";
  const check4AmountPositiveInt =
    typeof parsed.amount === "number" && Number.isInteger(parsed.amount) && parsed.amount > 0;
  const check5AmountMatchesOrder =
    check4AmountPositiveInt && parsed.amount === params.expectedAmountPaise;
  const check6OrderIdMatches =
    !params.expectedRazorpayOrderId || parsed.order_id === params.expectedRazorpayOrderId;

  if (
    !check1IdMatches ||
    !check2StatusCaptured ||
    !check3CurrencyInr ||
    !check4AmountPositiveInt ||
    !check5AmountMatchesOrder ||
    !check6OrderIdMatches
  ) {
    return {
      ok: false,
      status: 409,
      code: !check3CurrencyInr
        ? "REFUND_CURRENCY_MISMATCH"
        : !check5AmountMatchesOrder
          ? "REFUND_AMOUNT_MISMATCH"
          : "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT",
      error:
        "Provider payment verification failed one or more integrity checks; reconciliation required",
    };
  }

  return {
    ok: true,
    evidence: {
      capturedAmountPaise: parsed.amount as number,
      capturedCurrency: "INR",
      capturedEvidenceSource: "provider_payment_lookup",
    },
  };
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonNoStore({ error: "Invalid JSON body" }, { status: 400 });
    }

    const orderId =
      body && typeof body === "object" && "orderId" in body
        ? (body as { orderId?: unknown }).orderId
        : undefined;
    if (typeof orderId !== "string" || !orderId.trim() || orderId.includes("/")) {
      return jsonNoStore({ error: "Valid orderId is required" }, { status: 400 });
    }

    // Fail closed before acquiring any lease or mutating Firestore when credentials are absent.
    const razorpayKeyId = process.env.RAZORPAY_KEY_ID;
    const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!razorpayKeyId || !razorpayKeySecret) {
      return jsonNoStore(
        { error: "Razorpay credentials are not configured" },
        { status: 500 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const authToken = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString("base64");

    // Preflight read: detect legacy orders missing capturedAmountPaise before acquiring tx lease
    let verifiedLegacyCapture: VerifiedLegacyCapture | null = null;
    const preSnap = await orderRef.get();
    if (!preSnap.exists) {
      return jsonNoStore({ error: "Order not found" }, { status: 404 });
    }
    const preData = preSnap.data() as Record<string, unknown>;

    if (preData.status === "refunded") {
      const existingAttempt = preData.refundAttempt as Partial<OrderRefundAttempt> | undefined;
      return jsonNoStore({
        success: true,
        alreadyFinalized: true,
        orderId,
        refundId: existingAttempt?.razorpayRefundId ?? null,
      });
    }

    if (preData.status === "pending_payment" || preData.status === "payment_failed") {
      return jsonNoStore(
        {
          error: `Order in status '${String(preData.status)}' cannot be refunded`,
          code: "CANNOT_REFUND_UNPAID_ORDER",
        },
        { status: 400 }
      );
    }

    const preCaptured = getAuthoritativeCapturedPayment(preData);
    if (!preCaptured.ok) {
      const grandTotal = preData.grandTotal;
      const hasValidGrandTotal =
        typeof grandTotal === "number" && Number.isFinite(grandTotal) && grandTotal > 0;
      const prePaymentId =
        typeof preData.paymentId === "string" && preData.paymentId.trim().length > 0
          ? preData.paymentId.trim()
          : null;

      if (
        preCaptured.code === "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT" &&
        hasValidGrandTotal &&
        prePaymentId
      ) {
        const expectedAmountPaise = Math.round((grandTotal as number) * 100);
        const expectedRazorpayOrderId =
          typeof preData.razorpayOrderId === "string" && preData.razorpayOrderId.trim().length > 0
            ? preData.razorpayOrderId.trim()
            : null;
        const lookup = await verifyLegacyPaymentAtProvider({
          paymentId: prePaymentId,
          expectedAmountPaise,
          expectedRazorpayOrderId,
          authToken,
        });
        if (!lookup.ok) {
          return jsonNoStore(
            { error: lookup.error, code: lookup.code },
            { status: lookup.status }
          );
        }
        verifiedLegacyCapture = lookup.evidence;
      } else {
        return jsonNoStore(
          { error: preCaptured.error, code: preCaptured.code },
          { status: 400 }
        );
      }
    }

    const leaseId = crypto.randomUUID();
    const nowMs = Date.now();
    const nowTs = Timestamp.now();

    type ClaimOutcome =
      | { kind: "already_finalized"; refundId: string | null }
      | { kind: "abort"; status: number; error: string; code?: string }
      | {
          kind: "claimed";
          attempt: OrderRefundAttempt;
          beforeState: { status: unknown; paymentId: unknown };
          capturedAmountPaise: number;
          shouldPollById: boolean;
        };

    const claim = await db.runTransaction<ClaimOutcome>(async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists) {
        return { kind: "abort", status: 404, error: "Order not found" };
      }

      const orderData = snap.data() as Record<string, unknown>;
      const beforeState = { status: orderData.status, paymentId: orderData.paymentId };

      if (orderData.status === "refunded") {
        const curAttempt = orderData.refundAttempt as Partial<OrderRefundAttempt> | undefined;
        return {
          kind: "already_finalized",
          refundId: curAttempt?.razorpayRefundId ?? null,
        };
      }

      if (orderData.status === "pending_payment" || orderData.status === "payment_failed") {
        return {
          kind: "abort",
          status: 400,
          code: "CANNOT_REFUND_UNPAID_ORDER",
          error: `Order in status '${String(orderData.status)}' cannot be refunded`,
        };
      }

      const effectiveOrderForCapture: Record<string, unknown> =
        verifiedLegacyCapture &&
        (typeof orderData.capturedAmountPaise !== "number" || orderData.capturedAmountPaise <= 0)
          ? {
              ...orderData,
              capturedAmountPaise: verifiedLegacyCapture.capturedAmountPaise,
              capturedCurrency: verifiedLegacyCapture.capturedCurrency,
              capturedEvidenceSource: verifiedLegacyCapture.capturedEvidenceSource,
            }
          : orderData;

      const captured = getAuthoritativeCapturedPayment(effectiveOrderForCapture);
      if (!captured.ok) {
        return {
          kind: "abort",
          status: 400,
          code: captured.code,
          error: captured.error,
        };
      }

      const existing = orderData.refundAttempt as OrderRefundAttempt | undefined;
      let nextAttempt: OrderRefundAttempt;
      let shouldPollById = false;

      if (existing) {
        if (existing.paymentId !== captured.paymentId) {
          return {
            kind: "abort",
            status: 409,
            code: "REFUND_PAYMENT_MISMATCH",
            error: "Order paymentId does not match prior refund attempt; reconciliation required",
          };
        }

        if (existing.providerStatus === "processed") {
          return {
            kind: "abort",
            status: 409,
            error: "Refund already processed by provider; use override-status reconciliation",
          };
        }

        if (existing.providerStatus === "reconciliation_required") {
          return {
            kind: "abort",
            status: 409,
            error: "Refund requires provider reconciliation before continuing",
          };
        }

        if (existing.providerStatus === "rejected") {
          return {
            kind: "abort",
            status: 400,
            error: "Previous refund request was rejected; confirm provider state before retrying",
          };
        }

        if (existing.lease && Number(existing.lease.expiresAt) > nowMs) {
          return {
            kind: "abort",
            status: 409,
            error: "Refund operation is already in progress",
          };
        }

        if (existing.providerStatus === "failed") {
          nextAttempt = {
            idempotencyKey: crypto.randomUUID(),
            paymentId: captured.paymentId,
            requestPayload: {
              speed: "normal",
              notes: { orderId, initiatedBy: admin.uid },
            },
            providerStatus: "initiating",
            razorpayRefundId: null,
            lease: { id: leaseId, expiresAt: nowMs + LEASE_TTL_MS },
            lastError: null,
            lastErrorCode: null,
            initiatedBy: admin.uid,
            initiatedAt: nowTs,
            updatedAt: nowTs,
          };
        } else {
          shouldPollById =
            (existing.providerStatus === "pending" || existing.providerStatus === "ambiguous") &&
            typeof existing.razorpayRefundId === "string" &&
            existing.razorpayRefundId.length > 0;

          nextAttempt = {
            idempotencyKey: existing.idempotencyKey,
            paymentId: existing.paymentId,
            requestPayload: existing.requestPayload,
            providerStatus: existing.providerStatus,
            razorpayRefundId: existing.razorpayRefundId ?? null,
            providerAmountPaise: existing.providerAmountPaise ?? null,
            providerCurrency: existing.providerCurrency ?? null,
            providerCoverage: existing.providerCoverage ?? null,
            lease: { id: leaseId, expiresAt: nowMs + LEASE_TTL_MS },
            lastError: existing.lastError ?? null,
            lastErrorCode: existing.lastErrorCode ?? null,
            initiatedBy: existing.initiatedBy,
            initiatedAt: existing.initiatedAt ?? nowTs,
            updatedAt: nowTs,
          };
        }
      } else {
        nextAttempt = {
          idempotencyKey: crypto.randomUUID(),
          paymentId: captured.paymentId,
          requestPayload: {
            speed: "normal",
            notes: { orderId, initiatedBy: admin.uid },
          },
          providerStatus: "initiating",
          razorpayRefundId: null,
          lease: { id: leaseId, expiresAt: nowMs + LEASE_TTL_MS },
          lastError: null,
          lastErrorCode: null,
          initiatedBy: admin.uid,
          initiatedAt: nowTs,
          updatedAt: nowTs,
        };
      }

      const claimUpdate: Record<string, unknown> = {
        refundAttempt: nextAttempt,
        updatedAt: nowTs,
      };
      if (
        verifiedLegacyCapture &&
        (typeof orderData.capturedAmountPaise !== "number" || orderData.capturedAmountPaise <= 0)
      ) {
        claimUpdate.capturedAmountPaise = verifiedLegacyCapture.capturedAmountPaise;
        claimUpdate.capturedCurrency = verifiedLegacyCapture.capturedCurrency;
        claimUpdate.capturedEvidenceSource = verifiedLegacyCapture.capturedEvidenceSource;
      }

      tx.update(orderRef, claimUpdate);

      return {
        kind: "claimed",
        attempt: nextAttempt,
        beforeState,
        capturedAmountPaise: captured.capturedAmountPaise,
        shouldPollById,
      };
    });

    if (claim.kind === "already_finalized") {
      return jsonNoStore({
        success: true,
        alreadyFinalized: true,
        orderId,
        refundId: claim.refundId,
      });
    }

    if (claim.kind === "abort") {
      return jsonNoStore(
        { error: claim.error, ...(claim.code ? { code: claim.code } : {}) },
        { status: claim.status }
      );
    }

    const { attempt, beforeState, capturedAmountPaise, shouldPollById } = claim;

    const persistNonFinalOutcome = async (options: {
      refundId?: string | null;
      providerStatus: RefundProviderStatus;
      providerAmountPaise?: number | null;
      providerCurrency?: string | null;
      providerCoverage?: RefundProviderCoverage | null;
      lastError?: string | null;
      lastErrorCode?: string | null;
    }): Promise<
      | { ok: true; statusSnapshot: unknown }
      | { ok: false; reason: "stale_lease" | "already_refunded" | "payment_mismatch" }
    > => {
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(orderRef);
        if (!snap.exists) {
          return { ok: false, reason: "stale_lease" };
        }
        const cur = snap.data() as Record<string, unknown>;
        if (cur.status === "refunded") {
          return { ok: false, reason: "already_refunded" };
        }
        const curAttempt = cur.refundAttempt as OrderRefundAttempt | undefined;

        if (
          !curAttempt ||
          curAttempt.lease?.id !== leaseId ||
          curAttempt.idempotencyKey !== attempt.idempotencyKey
        ) {
          return { ok: false, reason: "stale_lease" };
        }

        if (curAttempt.paymentId !== attempt.paymentId || cur.paymentId !== attempt.paymentId) {
          return { ok: false, reason: "payment_mismatch" };
        }

        const updateTs = Timestamp.now();
        const updatedAttempt: OrderRefundAttempt = {
          ...curAttempt,
          providerStatus: options.providerStatus,
          razorpayRefundId:
            options.refundId !== undefined ? options.refundId : curAttempt.razorpayRefundId,
          providerAmountPaise:
            options.providerAmountPaise !== undefined
              ? options.providerAmountPaise
              : curAttempt.providerAmountPaise ?? null,
          providerCurrency:
            options.providerCurrency !== undefined
              ? options.providerCurrency
              : curAttempt.providerCurrency ?? null,
          providerCoverage:
            options.providerCoverage !== undefined
              ? options.providerCoverage
              : curAttempt.providerCoverage ?? null,
          lease: null,
          lastError: options.lastError ?? null,
          lastErrorCode: options.lastErrorCode ?? null,
          updatedAt: updateTs,
        };

        tx.update(orderRef, {
          updatedAt: updateTs,
          refundAttempt: updatedAttempt,
        });
        return { ok: true, statusSnapshot: cur.status };
      });
    };

    let httpStatus: number;
    let rawBody = "";
    try {
      const url = shouldPollById
        ? `https://api.razorpay.com/v1/refunds/${encodeURIComponent(attempt.razorpayRefundId!)}`
        : `https://api.razorpay.com/v1/payments/${encodeURIComponent(attempt.paymentId)}/refund`;

      const res = await fetch(url, {
        method: shouldPollById ? "GET" : "POST",
        headers: {
          Authorization: `Basic ${authToken}`,
          ...(shouldPollById
            ? {}
            : {
                "Content-Type": "application/json",
                "X-Refund-Idempotency": attempt.idempotencyKey,
              }),
        },
        ...(shouldPollById ? {} : { body: JSON.stringify(attempt.requestPayload) }),
        signal: AbortSignal.timeout(RAZORPAY_TIMEOUT_MS),
      });

      httpStatus = res.status;
      rawBody = await res.text();
    } catch (fetchErr: unknown) {
      const isTimeout =
        fetchErr instanceof Error &&
        (fetchErr.name === "TimeoutError" || fetchErr.name === "AbortError");
      const errorMsg =
        fetchErr instanceof Error ? fetchErr.message : "Network failure during refund request";

      const persisted = await persistNonFinalOutcome({
        providerStatus: "ambiguous",
        lastError: errorMsg,
        lastErrorCode: isTimeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.ambiguous",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: {
          status: persisted.statusSnapshot,
          providerStatus: "ambiguous",
          reason: isTimeout ? "timeout" : "network_error",
        },
      });

      return jsonNoStore(
        { error: "Refund request timed out or failed; outcome is ambiguous" },
        { status: isTimeout ? 504 : 502 }
      );
    }

    let parsed: Record<string, unknown> | null = null;
    try {
      const json: unknown = rawBody ? JSON.parse(rawBody) : null;
      if (json && typeof json === "object" && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }

    if (httpStatus < 200 || httpStatus >= 300) {
      const errObj =
        parsed?.error && typeof parsed.error === "object"
          ? (parsed.error as Record<string, unknown>)
          : null;
      const errCode = typeof errObj?.code === "string" ? errObj.code : null;
      const errDesc =
        typeof errObj?.description === "string" ? errObj.description : null;
      const combined = `${errCode ?? ""} ${errDesc ?? ""}`.trim();

      if (httpStatus === 409 || httpStatus === 408 || httpStatus === 429 || httpStatus >= 500) {
        const persisted = await persistNonFinalOutcome({
          providerStatus: "ambiguous",
          lastError: errDesc || `HTTP ${httpStatus} from Razorpay`,
          lastErrorCode: errCode || `HTTP_${httpStatus}`,
        });
        if (!persisted.ok) {
          return jsonNoStore(
            { error: "Refund lock superseded; retry to inspect state" },
            { status: 409 }
          );
        }

        await writeAuditLog({
          actorUid: admin.uid,
          action: "order.trigger-refund.ambiguous",
          targetPath: `orders/${orderId}`,
          beforeState,
          afterState: {
            status: persisted.statusSnapshot,
            providerStatus: "ambiguous",
            httpStatus,
            errorCode: errCode,
          },
        });

        return jsonNoStore(
          { error: errDesc || "Refund state is currently in progress or ambiguous at provider" },
          { status: httpStatus >= 500 ? 502 : 409 }
        );
      }

      if (httpStatus === 400 && /fully\s*refunded|already\s*refunded/i.test(combined)) {
        const persisted = await persistNonFinalOutcome({
          providerStatus: "reconciliation_required",
          lastError: errDesc || "Payment already refunded at provider",
          lastErrorCode: errCode || "ALREADY_REFUNDED",
        });
        if (!persisted.ok) {
          return jsonNoStore(
            { error: "Refund lock superseded; retry to inspect state" },
            { status: 409 }
          );
        }

        await writeAuditLog({
          actorUid: admin.uid,
          action: "order.trigger-refund.reconciliation_required",
          targetPath: `orders/${orderId}`,
          beforeState,
          afterState: {
            status: persisted.statusSnapshot,
            providerStatus: "reconciliation_required",
            errorCode: errCode,
          },
        });

        return jsonNoStore(
          { error: "Provider reports payment already refunded; reconciliation required" },
          { status: 409 }
        );
      }

      if (
        httpStatus === 400 &&
        /another.*operation|operation.*in\s*progress|in_progress|already.*in\s*progress/i.test(combined)
      ) {
        const persisted = await persistNonFinalOutcome({
          providerStatus: "ambiguous",
          lastError: errDesc || "Another payment operation is in progress at provider",
          lastErrorCode: errCode || "OPERATION_IN_PROGRESS",
        });
        if (!persisted.ok) {
          return jsonNoStore(
            { error: "Refund lock superseded; retry to inspect state" },
            { status: 409 }
          );
        }

        await writeAuditLog({
          actorUid: admin.uid,
          action: "order.trigger-refund.ambiguous",
          targetPath: `orders/${orderId}`,
          beforeState,
          afterState: {
            status: persisted.statusSnapshot,
            providerStatus: "ambiguous",
            errorCode: errCode,
          },
        });

        return jsonNoStore(
          { error: errDesc || "Another payment operation is in progress at Razorpay" },
          { status: 409 }
        );
      }

      if (httpStatus >= 400 && httpStatus < 500) {
        const persisted = await persistNonFinalOutcome({
          providerStatus: "rejected",
          lastError: errDesc || `Deterministic HTTP ${httpStatus} rejection from Razorpay`,
          lastErrorCode: errCode || `HTTP_${httpStatus}`,
        });
        if (!persisted.ok) {
          return jsonNoStore(
            { error: "Refund lock superseded; retry to inspect state" },
            { status: 409 }
          );
        }

        await writeAuditLog({
          actorUid: admin.uid,
          action: "order.trigger-refund.rejected",
          targetPath: `orders/${orderId}`,
          beforeState,
          afterState: {
            status: persisted.statusSnapshot,
            providerStatus: "rejected",
            httpStatus,
            errorCode: errCode,
            errorDescription: errDesc,
          },
        });

        return jsonNoStore(
          { error: `Refund rejected: ${errDesc || `Razorpay HTTP ${httpStatus}`}` },
          { status: 400 }
        );
      }

      const persisted = await persistNonFinalOutcome({
        providerStatus: "ambiguous",
        lastError: `Unexpected HTTP ${httpStatus} from Razorpay`,
        lastErrorCode: `HTTP_${httpStatus}`,
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      return jsonNoStore({ error: "Unexpected response from payment provider" }, { status: 502 });
    }

    // 2xx HTTP response: validate JSON refund object, lifecycle status, identity, amount & currency.
    const refundId = typeof parsed?.id === "string" && parsed.id.trim() ? parsed.id.trim() : null;
    const refundPaymentId = typeof parsed?.payment_id === "string" ? parsed.payment_id : null;
    const refundStatus = typeof parsed?.status === "string" ? parsed.status : null;

    if (!parsed || !refundId || !refundStatus) {
      const persisted = await persistNonFinalOutcome({
        providerStatus: "ambiguous",
        lastError: "Malformed 2xx refund response from Razorpay",
        lastErrorCode: "MALFORMED_PROVIDER_RESPONSE",
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      return jsonNoStore(
        { error: "Malformed refund response from Razorpay; reconciliation required" },
        { status: 502 }
      );
    }

    if (refundStatus === "failed") {
      if (
        (refundPaymentId !== null && refundPaymentId !== attempt.paymentId) ||
        (shouldPollById && refundId !== attempt.razorpayRefundId)
      ) {
        const persisted = await persistNonFinalOutcome({
          providerStatus: "reconciliation_required",
          lastError: "Provider refund identity mismatch on failed refund payload",
          lastErrorCode: "PROVIDER_IDENTITY_MISMATCH",
        });
        if (!persisted.ok) {
          return jsonNoStore(
            { error: "Refund lock superseded; retry to inspect state" },
            { status: 409 }
          );
        }

        return jsonNoStore(
          { error: "Provider refund identity mismatch; reconciliation required" },
          { status: 409 }
        );
      }

      const persisted = await persistNonFinalOutcome({
        providerStatus: "failed",
        refundId,
        lastError: "Razorpay reported refund status 'failed'",
        lastErrorCode: "REFUND_FAILED",
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.failed",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: { status: persisted.statusSnapshot, refundId, providerStatus: "failed" },
      });

      return jsonNoStore(
        { error: "Razorpay reported that the refund failed", refundId },
        { status: 502 }
      );
    }

    if (refundStatus !== "processed" && refundStatus !== "pending") {
      const persisted = await persistNonFinalOutcome({
        providerStatus: "ambiguous",
        refundId: shouldPollById ? attempt.razorpayRefundId : refundId,
        lastError: `Unexpected refund status '${refundStatus}' from Razorpay`,
        lastErrorCode: "UNKNOWN_REFUND_STATUS",
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      return jsonNoStore(
        { error: `Unexpected refund status '${refundStatus}' from Razorpay` },
        { status: 502 }
      );
    }

    // Strict provider identity binding
    const paymentMatches = refundPaymentId === attempt.paymentId;
    const refundIdMatches = !shouldPollById || refundId === attempt.razorpayRefundId;

    if (!paymentMatches || !refundIdMatches) {
      const persisted = await persistNonFinalOutcome({
        providerStatus: "reconciliation_required",
        lastError: "Provider refund payment_id or id mismatch",
        lastErrorCode: "PROVIDER_IDENTITY_MISMATCH",
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      return jsonNoStore(
        { error: "Provider refund identity mismatch; reconciliation required" },
        { status: 409 }
      );
    }

    // Strict integer paise amount & INR currency validation (Option A — Full Refunds Only)
    const rawAmount = parsed.amount;
    const providerAmountPaise =
      typeof rawAmount === "number" && Number.isInteger(rawAmount) && rawAmount > 0
        ? rawAmount
        : null;
    const providerCurrency =
      typeof parsed.currency === "string" ? parsed.currency.trim().toUpperCase() : null;

    let providerCoverage: RefundProviderCoverage = "unknown";
    let coverageErrorCode: string | null = null;
    let coverageErrorMsg: string | null = null;

    if (providerCurrency !== "INR") {
      providerCoverage = "unknown";
      coverageErrorCode = "REFUND_CURRENCY_MISMATCH";
      coverageErrorMsg = `Provider refund currency '${String(parsed.currency ?? "")}' is not INR; reconciliation required`;
    } else if (providerAmountPaise === null) {
      providerCoverage = "unknown";
      coverageErrorCode = "REFUND_AMOUNT_MISMATCH";
      coverageErrorMsg = "Provider refund amount (paise) is missing or invalid; reconciliation required";
    } else if (providerAmountPaise < capturedAmountPaise) {
      providerCoverage = "partial";
      coverageErrorCode = "PARTIAL_REFUND_CANNOT_MARK_ORDER_REFUNDED";
      coverageErrorMsg = `Partial refund (${providerAmountPaise} paise < captured ${capturedAmountPaise} paise) cannot mark order refunded; manual accounting required`;
    } else if (providerAmountPaise !== capturedAmountPaise) {
      providerCoverage = "mismatch";
      coverageErrorCode = "REFUND_AMOUNT_MISMATCH";
      coverageErrorMsg = `Provider refund amount (${providerAmountPaise} paise) does not match captured payment (${capturedAmountPaise} paise); reconciliation required`;
    } else {
      providerCoverage = "full";
    }

    if (coverageErrorCode) {
      const persisted = await persistNonFinalOutcome({
        providerStatus: "reconciliation_required",
        refundId,
        providerAmountPaise,
        providerCurrency,
        providerCoverage,
        lastError: coverageErrorMsg,
        lastErrorCode: coverageErrorCode,
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.reconciliation_required",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: {
          status: persisted.statusSnapshot,
          refundId,
          providerStatus: "reconciliation_required",
          providerAmountPaise,
          providerCurrency,
          providerCoverage,
          code: coverageErrorCode,
        },
      });

      return jsonNoStore(
        {
          error: coverageErrorMsg,
          code: coverageErrorCode,
          refundId,
          providerStatus: "reconciliation_required",
          providerAmountPaise,
          providerCurrency,
          providerCoverage,
        },
        { status: 409 }
      );
    }

    if (refundStatus === "pending") {
      const persisted = await persistNonFinalOutcome({
        providerStatus: "pending",
        refundId,
        providerAmountPaise,
        providerCurrency: "INR",
        providerCoverage: "full",
      });
      if (!persisted.ok) {
        return jsonNoStore(
          { error: "Refund lock superseded; retry to inspect state" },
          { status: 409 }
        );
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.pending",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: {
          status: persisted.statusSnapshot,
          refundId,
          providerStatus: "pending",
          providerAmountPaise,
          providerCurrency: "INR",
          providerCoverage: "full",
        },
      });

      return jsonNoStore(
        {
          success: false,
          status: "refund_pending",
          orderId,
          refundId,
          providerStatus: "pending",
          providerAmountPaise,
          providerCurrency: "INR",
          providerCoverage: "full",
          message: "Refund created at Razorpay and is pending settlement",
        },
        { status: 202 }
      );
    }

    // refundStatus === "processed" with verified full INR amount:
    // finalize via the single idempotent transactional finalizer.
    let finalized: Awaited<ReturnType<typeof finalizeVerifiedFullRefundTx>>;
    try {
      finalized = await finalizeVerifiedFullRefundTx(db, {
        orderId,
        refundId,
        paymentId: attempt.paymentId,
        amountPaise: providerAmountPaise!,
        currency: "INR",
        actorUid: admin.uid,
        actorRole: "super_admin",
        source: "trigger_refund",
        expectedLeaseId: leaseId,
        expectedIdempotencyKey: attempt.idempotencyKey,
      });
    } catch (txErr: unknown) {
      try {
        await persistNonFinalOutcome({
          refundId,
          providerStatus: "ambiguous",
          providerAmountPaise,
          providerCurrency: "INR",
          providerCoverage: "full",
          lastError:
            txErr instanceof Error ? txErr.message : "Failed to finalize refunded order",
          lastErrorCode: "FINALIZATION_ERROR",
        });
      } catch {
        // Original attempt + idempotencyKey remain intact for safe retry
      }
      throw txErr;
    }

    if (finalized.kind === "already_finalized") {
      return jsonNoStore({
        success: true,
        alreadyFinalized: true,
        orderId,
        refundId: finalized.refundId ?? refundId,
      });
    }

    if (finalized.kind !== "finalized") {
      return jsonNoStore(
        { error: "Order was already finalized or lock was superseded" },
        { status: 409 }
      );
    }

    await flushRefundOutboxJobsBestEffort(db, {
      orderId,
      actorUid: admin.uid,
      notifyOutboxId: finalized.notifyOutboxId,
      alertOutboxId: finalized.alertOutboxId,
      notification: finalized.notification,
    });

    return jsonNoStore({
      success: true,
      orderId,
      refundId,
      providerStatus: "processed",
      providerAmountPaise,
      providerCurrency: "INR",
      providerCoverage: "full",
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message =
      status === 401 || status === 403
        ? err instanceof Error
          ? err.message
          : "Unauthorized"
        : err instanceof Error
          ? err.message
          : "Internal server error";
    return jsonNoStore({ error: message }, { status });
  }
}
