import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSuperAdmin = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockCreateNotification = vi.fn();

type MockDocData = Record<string, unknown>;
let mockDocs: Record<string, MockDocData | undefined> = {};
let failNextTxCommit = false;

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
}));

vi.mock("@/lib/dispatch/outbox", () => ({
  writeDispatchEventTx: () => "evt-1",
  enqueueNotificationOutboxTx: () => "out-1",
  enqueueAlertLockResolutionOutboxTx: () => "out-alert-1",
  processOutboxJobWithLease: vi.fn().mockResolvedValue({ kind: "sent" }),
  flushOutboxNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TS__",
  },
  Timestamp: {
    now: () => ({ _seconds: 1_700_000_000, _nanoseconds: 0 }),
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
        set: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockDocs[ref.__path] = cloneDeep(payload);
          });
        },
      };
      const result = await cb(tx);
      if (failNextTxCommit) {
        failNextTxCommit = false;
        throw new Error("Simulated atomic transaction commit failure");
      }
      for (const apply of staged) apply();
      return result;
    },
  }),
}));

import { POST as forceCancelPOST } from "../force-cancel/route";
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

describe("Coupon Redemption Rollback — Financial Correctness Gate", () => {
  beforeEach(() => {
    mockDocs = {};
    failNextTxCommit = false;
    vi.clearAllMocks();
    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockCreateNotification.mockResolvedValue(undefined);
    process.env.RAZORPAY_KEY_ID = "rzp_test_dummy";
    process.env.RAZORPAY_KEY_SECRET = "dummy_secret";
  });

  it("rolls back coupon usesCount & redeemedCount atomically on force-cancel and prevents double rollback on subsequent refund", async () => {
    mockDocs["orders/ord-c1"] = {
      userId: "cust-1",
      merchantId: "demo-merchant-1",
      status: "paid",
      paymentId: "pay_123",
      grandTotal: 250,
      capturedAmountPaise: 25000,
      capturedCurrency: "INR",
      paidAt: { _seconds: 1_700_000_000, _nanoseconds: 0 },
      couponCode: "SAVE20",
      fulfillmentEffects: { paymentId: "pay_123", coupon: "completed" },
    };
    mockDocs["coupons/SAVE20"] = { usesCount: 5, maxUsesTotal: 100 };
    mockDocs["couponRedemptions/cust-1_SAVE20"] = { redeemedCount: 1 };

    // 1. Force-cancel decrements atomically once and marks rolled_back
    const cancelRes = await forceCancelPOST(
      makeReq("http://localhost/api/v1/admin/orders/force-cancel", {
        orderId: "ord-c1",
        reason: "Out of stock",
      })
    );
    expect(cancelRes.status).toBe(200);
    expect(mockDocs["orders/ord-c1"]?.status).toBe("cancelled");
    expect((mockDocs["orders/ord-c1"]?.fulfillmentEffects as Record<string, unknown>)?.coupon).toBe(
      "rolled_back"
    );
    expect(mockDocs["coupons/SAVE20"]?.usesCount).toBe(4);
    expect(mockDocs["couponRedemptions/cust-1_SAVE20"]?.redeemedCount).toBe(0);

    // 2. Subsequent trigger-refund on the already-cancelled order MUST NOT roll back twice
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "rfnd_1",
          payment_id: "pay_123",
          status: "processed",
          amount: 25000,
          currency: "INR",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const refundRes = await triggerRefundPOST(
      makeReq("http://localhost/api/v1/admin/orders/trigger-refund", { orderId: "ord-c1" })
    );
    fetchSpy.mockRestore();

    expect(refundRes.status).toBe(200);
    expect(mockDocs["orders/ord-c1"]?.status).toBe("refunded");
    expect(mockDocs["coupons/SAVE20"]?.usesCount).toBe(4); // Still 4, NOT 3!
    expect(mockDocs["couponRedemptions/cust-1_SAVE20"]?.redeemedCount).toBe(0); // Still 0, NOT -1!
  });

  it("rolls back atomically on direct trigger-refund and clamps counters at zero", async () => {
    mockDocs["orders/ord-r1"] = {
      userId: "cust-2",
      merchantId: "demo-merchant-1",
      status: "paid",
      paymentId: "pay_456",
      grandTotal: 180,
      capturedAmountPaise: 18000,
      capturedCurrency: "INR",
      couponCode: "WELCOME10",
      fulfillmentEffects: { paymentId: "pay_456", coupon: "completed" },
    };
    mockDocs["coupons/WELCOME10"] = { usesCount: 0, maxUsesTotal: 50 };
    mockDocs["couponRedemptions/cust-2_WELCOME10"] = { redeemedCount: 1 };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "rfnd_2",
          payment_id: "pay_456",
          status: "processed",
          amount: 18000,
          currency: "INR",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const res = await triggerRefundPOST(
      makeReq("http://localhost/api/v1/admin/orders/trigger-refund", { orderId: "ord-r1" })
    );
    fetchSpy.mockRestore();

    expect(res.status).toBe(200);
    expect(mockDocs["coupons/WELCOME10"]?.usesCount).toBe(0); // Clamped >= 0
    expect(mockDocs["couponRedemptions/cust-2_WELCOME10"]?.redeemedCount).toBe(0);
    expect((mockDocs["orders/ord-r1"]?.fulfillmentEffects as Record<string, unknown>)?.coupon).toBe(
      "rolled_back"
    );
  });

  it("does not decrement counters for unpaid/failed-payment orders where coupon was never redeemed", async () => {
    mockDocs["orders/ord-unpaid"] = {
      userId: "cust-3",
      merchantId: "demo-merchant-1",
      status: "payment_failed",
      couponCode: "SAVE20",
    };
    mockDocs["coupons/SAVE20"] = { usesCount: 3, maxUsesTotal: 100 };
    mockDocs["couponRedemptions/cust-3_SAVE20"] = { redeemedCount: 1 };

    const res = await forceCancelPOST(
      makeReq("http://localhost/api/v1/admin/orders/force-cancel", { orderId: "ord-unpaid" })
    );
    expect(res.status).toBe(200);
    expect(mockDocs["coupons/SAVE20"]?.usesCount).toBe(3);
    expect(mockDocs["couponRedemptions/cust-3_SAVE20"]?.redeemedCount).toBe(1);
  });

  it("rolls back on override-status to cancelled and preserves atomicity if transaction fails", async () => {
    mockDocs["orders/ord-ov"] = {
      userId: "cust-4",
      merchantId: "demo-merchant-1",
      status: "preparing",
      couponCode: "FLAT50",
      fulfillmentEffects: { paymentId: "pay_789", coupon: "completed" },
    };
    mockDocs["coupons/FLAT50"] = { usesCount: 2, maxUsesTotal: 10 };
    mockDocs["couponRedemptions/cust-4_FLAT50"] = { redeemedCount: 1 };

    // Failed transaction leaves BOTH order and coupon unchanged
    failNextTxCommit = true;
    const failedRes = await overrideStatusPOST(
      makeReq("http://localhost/api/v1/admin/orders/override-status", {
        orderId: "ord-ov",
        newStatus: "cancelled",
      })
    );
    expect(failedRes.status).toBe(500);
    expect(mockDocs["orders/ord-ov"]?.status).toBe("preparing");
    expect(mockDocs["coupons/FLAT50"]?.usesCount).toBe(2);
    expect(mockDocs["couponRedemptions/cust-4_FLAT50"]?.redeemedCount).toBe(1);

    // Retry succeeds atomically once
    const okRes = await overrideStatusPOST(
      makeReq("http://localhost/api/v1/admin/orders/override-status", {
        orderId: "ord-ov",
        newStatus: "cancelled",
      })
    );
    expect(okRes.status).toBe(200);
    expect(mockDocs["orders/ord-ov"]?.status).toBe("cancelled");
    expect(mockDocs["coupons/FLAT50"]?.usesCount).toBe(1);
    expect(mockDocs["couponRedemptions/cust-4_FLAT50"]?.redeemedCount).toBe(0);
  });
});
