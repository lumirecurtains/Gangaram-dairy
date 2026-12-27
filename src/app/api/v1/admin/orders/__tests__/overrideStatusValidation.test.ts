import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSuperAdmin = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockCreateNotification = vi.fn();

type MockDocData = Record<string, unknown>;
let mockDocs: Record<string, MockDocData | undefined> = {};

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function applyDotUpdate(target: Record<string, unknown>, payload: Record<string, unknown>) {
  const next = cloneDeep(target);
  for (const [key, val] of Object.entries(payload)) {
    if (key.includes(".")) {
      const parts = key.split(".");
      let cursor: Record<string, unknown> = next;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!cursor[part] || typeof cursor[part] !== "object") {
          cursor[part] = {};
        }
        cursor = cursor[part] as Record<string, unknown>;
      }
      cursor[parts[parts.length - 1]] = cloneDeep(val);
    } else {
      next[key] = cloneDeep(val);
    }
  }
  return next;
}

function makeDocRef(fullPath: string) {
  const parts = fullPath.split("/");
  const id = parts[parts.length - 1];
  return {
    __path: fullPath,
    id,
    get: async () => {
      const data = mockDocs[fullPath];
      return {
        exists: Boolean(data),
        id,
        data: () => (data ? cloneDeep(data) : undefined),
      };
    },
    update: async (payload: Record<string, unknown>) => {
      if (mockDocs[fullPath]) {
        mockDocs[fullPath] = applyDotUpdate(mockDocs[fullPath]!, payload);
      }
    },
  };
}

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
  createNotificationOrThrow: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/lib/dispatch/alerts", () => ({
  resolveOrderAlertLocksBestEffort: vi.fn().mockResolvedValue(undefined),
  resolveAlertLock: vi.fn().mockResolvedValue(false),
  upsertAlertLockAndIncidentTx: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TS__",
    increment: (n: number) => ({ __inc: n }),
  },
  Timestamp: {
    now: () => ({ _seconds: 1_700_000_000, _nanoseconds: 0, toMillis: () => 1_700_000_000_000 }),
    fromMillis: (ms: number) => ({ _seconds: Math.floor(ms / 1000), _nanoseconds: 0, toMillis: () => ms }),
  },
  getFirestore: () => ({
    collection: (colPath: string) => ({
      doc: (docId?: string) => makeDocRef(`${colPath}/${docId ?? "auto_1"}`),
    }),
    runTransaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (target: { get: () => Promise<unknown> }) => target.get(),
        update: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockDocs[ref.__path] = applyDotUpdate(mockDocs[ref.__path] ?? {}, payload);
          });
        },
        set: (ref: { __path: string }, payload: Record<string, unknown>, opts?: { merge?: boolean }) => {
          staged.push(() => {
            if (opts?.merge && mockDocs[ref.__path]) {
              mockDocs[ref.__path] = applyDotUpdate(mockDocs[ref.__path]!, payload);
            } else {
              mockDocs[ref.__path] = cloneDeep(payload);
            }
          });
        },
      };
      const result = await cb(tx);
      for (const apply of staged) apply();
      return result;
    },
  }),
}));

import {
  getAllowedAdminOverrideTargets,
  getAuthoritativeCapturedPayment,
  hasVerifiedFullProviderRefund,
} from "@/lib/orders/statusTransitions";
import { POST as overrideStatusPOST } from "../override-status/route";
import { POST as triggerRefundPOST } from "../trigger-refund/route";

function makeReq(url: string, body: unknown) {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      Authorization: "Bearer super-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("F-003 — Status Transition Policy, AUD-01 Captured Payment & Full-Refund Enforcement", () => {
  beforeEach(() => {
    mockDocs = {};
    vi.clearAllMocks();
    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockCreateNotification.mockResolvedValue(undefined);
    process.env.RAZORPAY_KEY_ID = "rzp_test_dummy";
    process.env.RAZORPAY_KEY_SECRET = "dummy_secret";
  });

  it("rejects invalid statuses ('placed', 'confirmed'), simulated payments, and riderless ready -> out_for_delivery", async () => {
    mockDocs["orders/ord-1"] = {
      status: "pending_payment",
      grandTotal: 100,
      paymentId: null,
    };

    for (const invalid of ["placed", "confirmed", "bogus"]) {
      const res = await overrideStatusPOST(
        makeReq("http://localhost/api/v1/admin/orders/override-status", {
          orderId: "ord-1",
          newStatus: invalid,
        })
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect((await res.json()).code).toBe("INVALID_ORDER_STATUS");
    }

    // Simulated payment or failure rejected
    for (const simTarget of ["paid", "payment_failed", "preparing"]) {
      const res = await overrideStatusPOST(
        makeReq("http://localhost/api/v1/admin/orders/override-status", {
          orderId: "ord-1",
          newStatus: simTarget,
        })
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("INVALID_STATUS_TRANSITION");
    }

    // Riderless ready -> out_for_delivery rejected
    mockDocs["orders/ord-ready"] = {
      status: "ready",
      riderId: null,
      grandTotal: 200,
    };
    const riderlessRes = await overrideStatusPOST(
      makeReq("http://localhost/api/v1/admin/orders/override-status", {
        orderId: "ord-ready",
        newStatus: "out_for_delivery",
      })
    );
    expect(riderlessRes.status).toBe(400);
    expect((await riderlessRes.json()).code).toBe("INVALID_STATUS_TRANSITION");
    expect(getAllowedAdminOverrideTargets(mockDocs["orders/ord-ready"])).not.toContain(
      "out_for_delivery"
    );

    // Ready WITH riderId allows out_for_delivery
    mockDocs["orders/ord-ready"]!.riderId = "rider-1";
    expect(getAllowedAdminOverrideTargets(mockDocs["orders/ord-ready"])).toContain(
      "out_for_delivery"
    );
  });

  it("AUD-01: rejects grandTotal <= 0 and missing capturedAmountPaise with ZERO fallback to grandTotal", () => {
    expect(
      getAuthoritativeCapturedPayment({
        grandTotal: 0,
        paymentId: "pay_1",
        capturedAmountPaise: 0,
        capturedCurrency: "INR",
      })
    ).toMatchObject({ ok: false, code: "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT" });

    expect(
      getAuthoritativeCapturedPayment({
        grandTotal: -50,
        paymentId: "pay_1",
        capturedAmountPaise: 5000,
        capturedCurrency: "INR",
      })
    ).toMatchObject({ ok: false, code: "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT" });

    expect(
      getAuthoritativeCapturedPayment({
        grandTotal: 200,
        paymentId: "pay_1",
        // Missing capturedAmountPaise — must NOT fall back to 20000
      })
    ).toMatchObject({ ok: false, code: "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT" });

    expect(
      getAuthoritativeCapturedPayment({
        grandTotal: 200,
        paymentId: "pay_1",
        capturedAmountPaise: 20000,
        capturedCurrency: "USD",
      })
    ).toMatchObject({ ok: false, code: "REFUND_CURRENCY_MISMATCH" });
  });

  it("rejects override-status to refunded on unpaid, missing-refund, partial, currency/amount/payment mismatch", async () => {
    mockDocs["orders/ord-unpaid"] = { status: "pending_payment", grandTotal: 100, paymentId: null };
    const rUnpaid = await overrideStatusPOST(
      makeReq("http://localhost/api/v1/admin/orders/override-status", {
        orderId: "ord-unpaid",
        newStatus: "refunded",
      })
    );
    expect(rUnpaid.status).toBe(400);
    expect((await rUnpaid.json()).code).toBe("CANNOT_REFUND_UNPAID_ORDER");

    mockDocs["orders/ord-no-refund"] = {
      status: "paid",
      grandTotal: 100,
      paymentId: "pay_1",
      capturedAmountPaise: 10000,
      capturedCurrency: "INR",
    };
    const rNoRefund = await overrideStatusPOST(
      makeReq("http://localhost/api/v1/admin/orders/override-status", {
        orderId: "ord-no-refund",
        newStatus: "refunded",
      })
    );
    expect(rNoRefund.status).toBe(400);
    expect((await rNoRefund.json()).code).toBe("REFUND_REQUIRES_VERIFIED_PROVIDER_REFUND");

    mockDocs["orders/ord-partial"] = {
      status: "paid",
      grandTotal: 100,
      paymentId: "pay_1",
      capturedAmountPaise: 10000,
      capturedCurrency: "INR",
      refundAttempt: {
        paymentId: "pay_1",
        providerStatus: "processed",
        razorpayRefundId: "rfnd_part",
        providerAmountPaise: 5000,
        providerCurrency: "INR",
        providerCoverage: "partial",
      },
    };
    const rPartial = await overrideStatusPOST(
      makeReq("http://localhost/api/v1/admin/orders/override-status", {
        orderId: "ord-partial",
        newStatus: "refunded",
      })
    );
    expect(rPartial.status).toBe(400);
    expect((await rPartial.json()).code).toBe("PARTIAL_REFUND_CANNOT_MARK_ORDER_REFUNDED");

    expect(
      hasVerifiedFullProviderRefund({
        status: "paid",
        grandTotal: 100,
        paymentId: "pay_1",
        capturedAmountPaise: 10000,
        capturedCurrency: "INR",
        refundAttempt: {
          paymentId: "pay_other",
          providerStatus: "processed",
          razorpayRefundId: "rfnd_1",
          providerAmountPaise: 10000,
          providerCurrency: "INR",
          providerCoverage: "full",
        },
      })
    ).toMatchObject({ ok: false, code: "REFUND_PAYMENT_MISMATCH" });
  });

  it("RT-NEW-01: allows cancelled -> refunded ONLY when late-capture evidence + verified full provider refund exist, finalizing atomically with deterministic records & 2 outbox jobs", async () => {
    mockDocs["orders/ord-late"] = {
      userId: "cust-late",
      merchantId: "m-1",
      status: "cancelled",
      grandTotal: 120,
      paymentId: "pay_late",
      capturedAmountPaise: 12000,
      capturedCurrency: "INR",
      capturedEvidenceSource: "payment_captured_webhook",
      lateCaptureOnTerminalStatusAt: { _seconds: 1_700_000_000 },
      lateCaptureReconciliationRequired: true,
      refundAttempt: {
        idempotencyKey: "idem-late",
        paymentId: "pay_late",
        providerStatus: "processed",
        razorpayRefundId: "rfnd_late",
        providerAmountPaise: 12000,
        providerCurrency: "INR",
        providerCoverage: "full",
      },
    };

    expect(getAllowedAdminOverrideTargets(mockDocs["orders/ord-late"])).toEqual(["refunded"]);

    const res = await overrideStatusPOST(
      makeReq("http://localhost/api/v1/admin/orders/override-status", {
        orderId: "ord-late",
        newStatus: "refunded",
      })
    );
    expect(res.status).toBe(200);
    expect(mockDocs["orders/ord-late"]?.status).toBe("refunded");
    expect(mockDocs["orders/ord-late"]?.lateCaptureReconciliationRequired).toBe(false);
    expect(mockDocs["dispatchEvents/refund_finalized:ord-late:rfnd_late"]).toBeDefined();
    expect(mockDocs["auditLogs/refund_finalized_ord-late_rfnd_late"]).toBeDefined();
    expect(mockDocs["dispatchOutbox/refund_notify_ord-late_rfnd_late"]).toBeDefined();
    expect(mockDocs["dispatchOutbox/refund_alerts_ord-late_rfnd_late"]).toBeDefined();
  });

  it("trigger-refund: performs verified legacy GET /v1/payments/{id} lookup, rejects bad lookup / partial refund (409), and returns alreadyFinalized on repeat", async () => {
    // 1. Legacy order missing capturedAmountPaise — lookup fails check (amount mismatch) -> 409
    mockDocs["orders/ord-leg-bad"] = {
      userId: "u-1",
      merchantId: "m-1",
      status: "paid",
      grandTotal: 100,
      paymentId: "pay_leg_bad",
      razorpayOrderId: "order_rp_bad",
    };
    const badLookupSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "pay_leg_bad",
          order_id: "order_rp_bad",
          status: "captured",
          amount: 9000, // mismatch!
          currency: "INR",
        }),
        { status: 200 }
      )
    );
    const rBadLeg = await triggerRefundPOST(
      makeReq("http://localhost/api/v1/admin/orders/trigger-refund", { orderId: "ord-leg-bad" })
    );
    badLookupSpy.mockRestore();
    expect(rBadLeg.status).toBe(409);
    expect(mockDocs["orders/ord-leg-bad"]?.capturedAmountPaise).toBeUndefined();

    // 2. Legacy order missing capturedAmountPaise — all 6 lookup checks pass -> persists provider_payment_lookup & refunds
    mockDocs["orders/ord-leg-ok"] = {
      userId: "u-1",
      merchantId: "m-1",
      status: "paid",
      grandTotal: 100,
      paymentId: "pay_leg_ok",
      razorpayOrderId: "order_rp_ok",
    };
    const okLegSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "pay_leg_ok",
            order_id: "order_rp_ok",
            status: "captured",
            amount: 10000,
            currency: "INR",
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "rfnd_leg_ok",
            payment_id: "pay_leg_ok",
            status: "processed",
            amount: 10000,
            currency: "INR",
          }),
          { status: 200 }
        )
      );
    const rOkLeg = await triggerRefundPOST(
      makeReq("http://localhost/api/v1/admin/orders/trigger-refund", { orderId: "ord-leg-ok" })
    );
    okLegSpy.mockRestore();
    expect(rOkLeg.status).toBe(200);
    expect(mockDocs["orders/ord-leg-ok"]?.capturedEvidenceSource).toBe("provider_payment_lookup");
    expect(mockDocs["orders/ord-leg-ok"]?.status).toBe("refunded");

    // Repeat call returns 200 { success: true, alreadyFinalized: true }
    const rRepeat = await triggerRefundPOST(
      makeReq("http://localhost/api/v1/admin/orders/trigger-refund", { orderId: "ord-leg-ok" })
    );
    expect(rRepeat.status).toBe(200);
    expect(await rRepeat.json()).toMatchObject({ success: true, alreadyFinalized: true });

    // 3. Partial refund response from Razorpay -> 409 + reconciliation_required, never refunded
    mockDocs["orders/ord-part-rp"] = {
      userId: "u-1",
      merchantId: "m-1",
      status: "paid",
      grandTotal: 200,
      paymentId: "pay_part",
      capturedAmountPaise: 20000,
      capturedCurrency: "INR",
    };
    const partialSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "rfnd_partial",
          payment_id: "pay_part",
          status: "processed",
          amount: 10000,
          currency: "INR",
        }),
        { status: 200 }
      )
    );
    const rPart = await triggerRefundPOST(
      makeReq("http://localhost/api/v1/admin/orders/trigger-refund", { orderId: "ord-part-rp" })
    );
    partialSpy.mockRestore();
    expect(rPart.status).toBe(409);
    const partJson = await rPart.json();
    expect(partJson.providerStatus).toBe("reconciliation_required");
    expect(partJson.code).toBe("PARTIAL_REFUND_CANNOT_MARK_ORDER_REFUNDED");
    expect(mockDocs["orders/ord-part-rp"]?.status).toBe("paid");
    expect(
      (mockDocs["orders/ord-part-rp"]?.refundAttempt as Record<string, unknown>)?.providerCoverage
    ).toBe("partial");
  });
});
