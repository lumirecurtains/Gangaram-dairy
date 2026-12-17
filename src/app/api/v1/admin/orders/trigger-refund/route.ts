// ============================================================
// POST /api/v1/admin/orders/trigger-refund
// Module 6 — Super Admin Platform
// Module 18 — Sends refund.initiated notification to customer
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import * as crypto from "crypto";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { requireSuperAdmin, getAuthErrorStatus } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { createNotification } from "@/lib/notify/createNotification";
import {
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import { resolveOrderAlertLocksBestEffort } from "@/lib/dispatch/alerts";
import {
  readCouponRollbackSnapshotTx,
  writeCouponRollbackTx,
} from "@/lib/promotions/CouponRepository";

type RefundProviderStatus =
  | "initiating"
  | "pending"
  | "processed"
  | "failed"
  | "ambiguous"
  | "reconciliation_required"
  | "rejected";

interface RefundLease {
  id: string;
  expiresAt: number;
}

interface RefundPayload {
  speed: "normal";
  notes: {
    orderId: string;
    initiatedBy: string;
  };
}

interface RefundAttemptRecord {
  idempotencyKey: string;
  paymentId: string;
  requestPayload: RefundPayload;
  providerStatus: RefundProviderStatus;
  razorpayRefundId: string | null;
  lease: RefundLease | null;
  lastError?: string | null;
  lastErrorCode?: string | null;
  initiatedBy: string;
  initiatedAt: FirebaseFirestore.Timestamp;
  updatedAt: FirebaseFirestore.Timestamp;
}

const LEASE_TTL_MS = 30_000;
const RAZORPAY_TIMEOUT_MS = 15_000;

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const orderId =
      body && typeof body === "object" && "orderId" in body
        ? (body as { orderId?: unknown }).orderId
        : undefined;
    if (typeof orderId !== "string" || !orderId.trim() || orderId.includes("/")) {
      return NextResponse.json({ error: "Valid orderId is required" }, { status: 400 });
    }

    // Fail closed before acquiring any lease or mutating Firestore when credentials are absent.
    const razorpayKeyId = process.env.RAZORPAY_KEY_ID;
    const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!razorpayKeyId || !razorpayKeySecret) {
      return NextResponse.json(
        { error: "Razorpay credentials are not configured" },
        { status: 500 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const leaseId = crypto.randomUUID();
    const nowMs = Date.now();
    const nowTs = Timestamp.now();

    type ClaimOutcome =
      | { kind: "abort"; status: number; error: string }
      | {
          kind: "claimed";
          attempt: RefundAttemptRecord;
          beforeState: { status: unknown; paymentId: unknown };
          userId: string | null;
          shouldPollById: boolean;
        };

    const claim = await db.runTransaction<ClaimOutcome>(async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists) {
        return { kind: "abort", status: 404, error: "Order not found" };
      }

      const orderData = snap.data()!;
      const beforeState = { status: orderData.status, paymentId: orderData.paymentId };

      if (typeof orderData.paymentId !== "string" || !orderData.paymentId.trim()) {
        return { kind: "abort", status: 400, error: "Order does not have a captured paymentId" };
      }

      if (orderData.status === "refunded") {
        return { kind: "abort", status: 409, error: "Order is already refunded" };
      }

      if (orderData.status === "pending_payment" || orderData.status === "payment_failed") {
        return {
          kind: "abort",
          status: 400,
          error: `Order in status '${orderData.status}' cannot be refunded`,
        };
      }

      const existing = orderData.refundAttempt as RefundAttemptRecord | undefined;
      let nextAttempt: RefundAttemptRecord;
      let shouldPollById = false;

      if (existing) {
        if (existing.paymentId !== orderData.paymentId) {
          return {
            kind: "abort",
            status: 409,
            error: "Order paymentId does not match prior refund attempt; reconciliation required",
          };
        }

        if (existing.providerStatus === "processed") {
          return { kind: "abort", status: 409, error: "Refund already processed by provider" };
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
          // Only an explicit terminal provider failure permits creating a new idempotency key.
          nextAttempt = {
            idempotencyKey: crypto.randomUUID(),
            paymentId: orderData.paymentId,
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
          // Recovering "initiating" (expired/missing lease), "pending", or "ambiguous":
          // strictly preserve original idempotencyKey, paymentId, and requestPayload.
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
          paymentId: orderData.paymentId,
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

      tx.update(orderRef, {
        refundAttempt: nextAttempt,
        updatedAt: nowTs,
      });

      return {
        kind: "claimed",
        attempt: nextAttempt,
        beforeState,
        userId: typeof orderData.userId === "string" ? orderData.userId : null,
        shouldPollById,
      };
    });

    if (claim.kind === "abort") {
      return NextResponse.json({ error: claim.error }, { status: claim.status });
    }

    const { attempt, beforeState, userId, shouldPollById } = claim;
    const authToken = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString("base64");

    const persistOutcome = async (options: {
      finalizeOrder?: boolean;
      refundId?: string | null;
      providerStatus: RefundProviderStatus;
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
        const cur = snap.data()!;
        const curAttempt = cur.refundAttempt as RefundAttemptRecord | undefined;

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

        if (options.finalizeOrder && (cur.status === "refunded" || curAttempt.providerStatus === "processed")) {
          return { ok: false, reason: "already_refunded" };
        }

        const updateTs = Timestamp.now();
        const updatedAttempt: RefundAttemptRecord = {
          ...curAttempt,
          providerStatus: options.providerStatus,
          razorpayRefundId: options.refundId !== undefined ? options.refundId : curAttempt.razorpayRefundId,
          lease: null,
          lastError: options.lastError ?? null,
          lastErrorCode: options.lastErrorCode ?? null,
          updatedAt: updateTs,
        };

        if (options.finalizeOrder) {
          const riderUid =
            typeof cur.riderId === "string" && cur.riderId.trim().length > 0
              ? cur.riderId.trim()
              : null;
          const shouldRelease = cur.status === "out_for_delivery" && riderUid !== null;
          const capacitySnapshot = shouldRelease
            ? await readRiderCapacitySnapshotTx(
                tx,
                db,
                riderUid,
                typeof cur.merchantId === "string" ? cur.merchantId : undefined
              )
            : null;
          const couponRollbackSnap = await readCouponRollbackSnapshotTx(tx, db, cur);

          const orderUpdate: Record<string, unknown> = {
            status: "refunded",
            refundedAt: updateTs,
            refundedBy: admin.uid,
            updatedAt: updateTs,
            refundAttempt: updatedAttempt,
          };
          writeCouponRollbackTx(tx, couponRollbackSnap, orderUpdate, updateTs);
          tx.update(orderRef, orderUpdate);

          if (shouldRelease && capacitySnapshot && riderUid) {
            writeReleasedRiderSlotTx(tx, db, {
              riderUid,
              riderExists: capacitySnapshot.riderExists,
              currentOrderIds: capacitySnapshot.currentOrderIds,
              orderId,
              wasSeeded: capacitySnapshot.wasSeeded,
              actorUid: admin.uid,
            });
          }

          return { ok: true, statusSnapshot: "refunded" };
        }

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
      const errorMsg = fetchErr instanceof Error ? fetchErr.message : "Network failure during refund request";

      const persisted = await persistOutcome({
        providerStatus: "ambiguous",
        lastError: errorMsg,
        lastErrorCode: isTimeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
      });
      if (!persisted.ok) {
        return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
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

      return NextResponse.json(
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

    // Handle non-2xx HTTP responses cleanly without silently overwriting key/status.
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
        const persisted = await persistOutcome({
          providerStatus: "ambiguous",
          lastError: errDesc || `HTTP ${httpStatus} from Razorpay`,
          lastErrorCode: errCode || `HTTP_${httpStatus}`,
        });
        if (!persisted.ok) {
          return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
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

        return NextResponse.json(
          { error: errDesc || "Refund state is currently in progress or ambiguous at provider" },
          { status: httpStatus >= 500 ? 502 : 409 }
        );
      }

      if (httpStatus === 400 && /fully\s*refunded|already\s*refunded/i.test(combined)) {
        const persisted = await persistOutcome({
          providerStatus: "reconciliation_required",
          lastError: errDesc || "Payment already refunded at provider",
          lastErrorCode: errCode || "ALREADY_REFUNDED",
        });
        if (!persisted.ok) {
          return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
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

        return NextResponse.json(
          { error: "Provider reports payment already refunded; reconciliation required" },
          { status: 409 }
        );
      }

      if (
        httpStatus === 400 &&
        /another.*operation|operation.*in\s*progress|in_progress|already.*in\s*progress/i.test(combined)
      ) {
        const persisted = await persistOutcome({
          providerStatus: "ambiguous",
          lastError: errDesc || "Another payment operation is in progress at provider",
          lastErrorCode: errCode || "OPERATION_IN_PROGRESS",
        });
        if (!persisted.ok) {
          return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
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

        return NextResponse.json(
          { error: errDesc || "Another payment operation is in progress at Razorpay" },
          { status: 409 }
        );
      }

      if (httpStatus >= 400 && httpStatus < 500) {
        const persisted = await persistOutcome({
          providerStatus: "rejected",
          lastError: errDesc || `Deterministic HTTP ${httpStatus} rejection from Razorpay`,
          lastErrorCode: errCode || `HTTP_${httpStatus}`,
        });
        if (!persisted.ok) {
          return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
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

        return NextResponse.json(
          { error: `Refund rejected: ${errDesc || `Razorpay HTTP ${httpStatus}`}` },
          { status: 400 }
        );
      }

      const persisted = await persistOutcome({
        providerStatus: "ambiguous",
        lastError: `Unexpected HTTP ${httpStatus} from Razorpay`,
        lastErrorCode: `HTTP_${httpStatus}`,
      });
      if (!persisted.ok) {
        return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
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
        },
      });

      return NextResponse.json({ error: "Unexpected response from payment provider" }, { status: 502 });
    }

    // 2xx HTTP response: validate JSON refund object and explicit lifecycle status.
    const refundId = typeof parsed?.id === "string" && parsed.id.trim() ? parsed.id.trim() : null;
    const refundPaymentId = typeof parsed?.payment_id === "string" ? parsed.payment_id : null;
    const refundStatus = typeof parsed?.status === "string" ? parsed.status : null;

    if (!parsed || !refundId || !refundStatus) {
      const persisted = await persistOutcome({
        providerStatus: "ambiguous",
        lastError: "Malformed 2xx refund response from Razorpay",
        lastErrorCode: "MALFORMED_PROVIDER_RESPONSE",
      });
      if (!persisted.ok) {
        return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.ambiguous",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: {
          status: persisted.statusSnapshot,
          providerStatus: "ambiguous",
          reason: "malformed_provider_response",
        },
      });

      return NextResponse.json(
        { error: "Malformed refund response from Razorpay; reconciliation required" },
        { status: 502 }
      );
    }

    if (refundStatus === "failed") {
      if (
        (refundPaymentId !== null && refundPaymentId !== attempt.paymentId) ||
        (shouldPollById && refundId !== attempt.razorpayRefundId)
      ) {
        const persisted = await persistOutcome({
          providerStatus: "reconciliation_required",
          lastError: "Provider refund identity mismatch on failed refund payload",
          lastErrorCode: "PROVIDER_IDENTITY_MISMATCH",
        });
        if (!persisted.ok) {
          return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
        }

        await writeAuditLog({
          actorUid: admin.uid,
          action: "order.trigger-refund.reconciliation_required",
          targetPath: `orders/${orderId}`,
          beforeState,
          afterState: {
            status: persisted.statusSnapshot,
            providerStatus: "reconciliation_required",
            expectedPaymentId: attempt.paymentId,
            observedPaymentId: refundPaymentId,
            expectedRefundId: attempt.razorpayRefundId,
            observedRefundId: refundId,
          },
        });

        return NextResponse.json(
          { error: "Provider refund identity mismatch; reconciliation required" },
          { status: 409 }
        );
      }

      const persisted = await persistOutcome({
        providerStatus: "failed",
        refundId,
        lastError: "Razorpay reported refund status 'failed'",
        lastErrorCode: "REFUND_FAILED",
      });
      if (!persisted.ok) {
        return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.failed",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: {
          status: persisted.statusSnapshot,
          refundId,
          providerStatus: "failed",
        },
      });

      return NextResponse.json(
        { error: "Razorpay reported that the refund failed", refundId },
        { status: 502 }
      );
    }

    if (refundStatus !== "processed" && refundStatus !== "pending") {
      const persisted = await persistOutcome({
        providerStatus: "ambiguous",
        refundId: shouldPollById ? attempt.razorpayRefundId : refundId,
        lastError: `Unexpected refund status '${refundStatus}' from Razorpay`,
        lastErrorCode: "UNKNOWN_REFUND_STATUS",
      });
      if (!persisted.ok) {
        return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.ambiguous",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: {
          status: persisted.statusSnapshot,
          providerStatus: "ambiguous",
          observedStatus: refundStatus,
        },
      });

      return NextResponse.json(
        { error: `Unexpected refund status '${refundStatus}' from Razorpay` },
        { status: 502 }
      );
    }

    // Strict provider identity binding before accepting processed or pending.
    const paymentMatches = refundPaymentId === attempt.paymentId;
    const refundIdMatches = !shouldPollById || refundId === attempt.razorpayRefundId;

    if (!paymentMatches || !refundIdMatches) {
      const persisted = await persistOutcome({
        providerStatus: "reconciliation_required",
        lastError: "Provider refund payment_id or id mismatch",
        lastErrorCode: "PROVIDER_IDENTITY_MISMATCH",
      });
      if (!persisted.ok) {
        return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "order.trigger-refund.reconciliation_required",
        targetPath: `orders/${orderId}`,
        beforeState,
        afterState: {
          status: persisted.statusSnapshot,
          providerStatus: "reconciliation_required",
          expectedPaymentId: attempt.paymentId,
          observedPaymentId: refundPaymentId,
          expectedRefundId: attempt.razorpayRefundId,
          observedRefundId: refundId,
        },
      });

      return NextResponse.json(
        { error: "Provider refund identity mismatch; reconciliation required" },
        { status: 409 }
      );
    }

    if (refundStatus === "pending") {
      const persisted = await persistOutcome({
        providerStatus: "pending",
        refundId,
      });
      if (!persisted.ok) {
        return NextResponse.json({ error: "Refund lock superseded; retry to inspect state" }, { status: 409 });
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
        },
      });

      return NextResponse.json(
        {
          success: false,
          status: "refund_pending",
          orderId,
          refundId,
          providerStatus: "pending",
          message: "Refund created at Razorpay and is pending settlement",
        },
        { status: 202 }
      );
    }

    // refundStatus === "processed": finalize order as refunded inside Firestore transaction.
    let finalized: Awaited<ReturnType<typeof persistOutcome>>;
    try {
      finalized = await persistOutcome({
        finalizeOrder: true,
        refundId,
        providerStatus: "processed",
      });
    } catch (txErr: unknown) {
      // Preserve attempt identity & known provider refund ID (guarded by leaseId) so a retry can reconcile via GET.
      try {
        await persistOutcome({
          refundId,
          providerStatus: "ambiguous",
          lastError:
            txErr instanceof Error ? txErr.message : "Failed to finalize refunded order",
          lastErrorCode: "FINALIZATION_ERROR",
        });
      } catch {
        // Original attempt + idempotencyKey remain intact in Firestore for safe retry.
      }
      throw txErr;
    }

    if (!finalized.ok) {
      return NextResponse.json(
        { error: "Order was already finalized or lock was superseded" },
        { status: 409 }
      );
    }

    await writeAuditLog({
      actorUid: admin.uid,
      action: "order.trigger-refund",
      targetPath: `orders/${orderId}`,
      beforeState,
      afterState: { status: "refunded", refundId, providerStatus: "processed" },
    });

    await resolveOrderAlertLocksBestEffort(
      db,
      orderId,
      admin.uid,
      ["ready_unclaimed", "rider_offline", "handoff_stuck"],
      "Order refunded"
    );

    // Module 18: Refund initiated notification (only after confirmed Firestore finalization)
    if (userId) {
      createNotification({
        userId,
        type: "refund.initiated",
        title: "Refund Initiated",
        body: `Your refund for order #${orderId.slice(-8).toUpperCase()} has been initiated. It may take 3-5 business days to reflect.`,
        link: `/order/${orderId}`,
        metadata: { orderId, refundId },
      });
    }

    return NextResponse.json({
      success: true,
      orderId,
      refundId,
      providerStatus: "processed",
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
    return NextResponse.json({ error: message }, { status });
  }
}
