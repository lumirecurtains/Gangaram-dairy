import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import * as crypto from "crypto";

const mockVerifyAuth = vi.fn();
const mockRequireSuperAdmin = vi.fn();
const mockClaimIdempotencyKey = vi.fn();
const mockStoreIdempotencyResult = vi.fn();
const mockCreateNotification = vi.fn();
const mockWriteAuditLog = vi.fn();

type MockDocData = Record<string, unknown>;
let mockCollections: Record<string, Record<string, MockDocData | undefined>> = {};
let simulateRetryOnNextTx = false;

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/security/idempotencyGuard", () => ({
  claimIdempotencyKey: (...args: unknown[]) => mockClaimIdempotencyKey(...args),
  storeIdempotencyResult: (...args: unknown[]) => mockStoreIdempotencyResult(...args),
}));

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
  createNotificationOrThrow: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object") {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

let releaseAutoId = 0;

function makeQuery(colName: string, filters: Array<[string, unknown]>) {
  return {
    __col: colName,
    filters,
    where: (f: string, _op: string, v: unknown) => makeQuery(colName, [...filters, [f, v]]),
  };
}

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
    increment: (n: number) => ({ __inc: n }),
  },
  Timestamp: {
    now: () => ({ _seconds: 1_700_000_000, _nanoseconds: 0 }),
    fromMillis: (ms: number) => ({ _seconds: Math.floor(ms / 1000), _nanoseconds: 0 }),
  },
  getFirestore: () => ({
    collection: (colName: string) => ({
      doc: (docId?: string) => ({
        __col: colName,
        id: docId ?? `auto_${++releaseAutoId}`,
        get: async () => {
          const d = docId ? mockCollections[colName]?.[docId] : undefined;
          return {
            exists: Boolean(d),
            id: docId ?? "",
            data: () => (d ? cloneDeep(d) : undefined),
          };
        },
        update: async (payload: Record<string, unknown>) => {
          if (docId && mockCollections[colName]?.[docId]) {
            mockCollections[colName][docId] = {
              ...mockCollections[colName][docId],
              ...payload,
            };
          }
        },
        delete: async () => {
          if (docId && mockCollections[colName]) delete mockCollections[colName][docId];
        },
      }),
      where: (f1: string, _op1: string, v1: unknown) => makeQuery(colName, [[f1, v1]]),
    }),
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      const attemptLimit = simulateRetryOnNextTx ? 2 : 1;
      simulateRetryOnNextTx = false;
      let result: unknown;

      for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
        const staged: Array<() => void> = [];
        const tx = {
          get: async (target: {
            __col: string;
            id?: string;
            filters?: Array<[string, unknown]>;
          }) => {
            if (target.id) {
              const d = mockCollections[target.__col]?.[target.id];
              return {
                exists: Boolean(d),
                id: target.id,
                data: () => (d ? cloneDeep(d) : undefined),
              };
            }
            const docsMap = mockCollections[target.__col] ?? {};
            const matched = Object.entries(docsMap)
              .filter(
                ([, data]) =>
                  data && (target.filters ?? []).every(([f, v]) => getNestedValue(data, f) === v)
              )
              .map(([id, data]) => ({ id, data: () => cloneDeep(data!) }));
            return { empty: matched.length === 0, docs: matched };
          },
          update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
            staged.push(() => {
              mockCollections[ref.__col] ??= {};
              const cur = mockCollections[ref.__col][ref.id] ?? {};
              const next: Record<string, unknown> = { ...cur };
              for (const [k, v] of Object.entries(payload)) {
                if (v && typeof v === "object" && "__inc" in v) {
                  next[k] = Number(cur[k] ?? 0) + Number((v as { __inc: number }).__inc);
                } else {
                  next[k] = v;
                }
              }
              mockCollections[ref.__col][ref.id] = next;
            });
          },
          set: (
            ref: { __col: string; id: string },
            payload: Record<string, unknown>,
            options?: { merge?: boolean }
          ) => {
            staged.push(() => {
              mockCollections[ref.__col] ??= {};
              const prev = options?.merge ? mockCollections[ref.__col][ref.id] ?? {} : {};
              mockCollections[ref.__col][ref.id] = { ...prev, ...payload };
            });
          },
        };

        result = await callback(tx);
        if (attempt < attemptLimit) continue;
        for (const fn of staged) fn();
      }
      return result;
    },
  }),
}));

import { POST as completeDeliveryPOST } from "../[id]/delivery/complete/route";
import { POST as statusPOST } from "../[id]/status/route";
import { POST as forceCancelPOST } from "../../admin/orders/force-cancel/route";
import { POST as overrideStatusPOST } from "../../admin/orders/override-status/route";
import { POST as triggerRefundPOST } from "../../admin/orders/trigger-refund/route";

function hashPin(pin: string): string {
  const salt = "0123456789abcdef";
  return `${salt}:${crypto.scryptSync(pin, salt, 64).toString("hex")}`;
}

describe("Batch 2 Capacity Release Across Completion, Status, Cancel, Override, and Refund", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    simulateRetryOnNextTx = false;
    mockClaimIdempotencyKey.mockResolvedValue({
      isDuplicate: false,
      existingResult: null,
      isProcessing: false,
    });
    mockStoreIdempotencyResult.mockResolvedValue(undefined);
    mockCollections = {
      dispatchConfig: { global: { maxActiveOrders: 3 } },
      riderStates: {
        "rider-1": {
          riderUid: "rider-1",
          primaryMerchantId: "demo-merchant-1",
          availabilityStatus: "ONLINE",
          activeOrderIds: ["order-1", "order-2"],
          activeOrderCount: 2,
        },
      },
      orders: {
        "order-1": {
          merchantId: "demo-merchant-1",
          riderId: "rider-1",
          status: "out_for_delivery",
          userId: "cust-1",
          deliveryPinHash: hashPin("4807"),
          failedPinAttempts: 0,
        },
      },
      idempotencyKeys: {},
    };
  });

  it("releases rider capacity on valid PIN completion and sends notification once even on Tx retry", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      merchantId: "demo-merchant-1",
    });
    simulateRetryOnNextTx = true;

    const req = new NextRequest("http://localhost:3000/api/v1/orders/order-1/delivery/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-complete-1",
      },
      body: JSON.stringify({ deliveryPin: "4807" }),
    });

    const res = await completeDeliveryPOST(req, { params: Promise.resolve({ id: "order-1" }) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.currentStatus).toBe("delivered");
    expect(json.activeOrderCount).toBe(1);
    expect(mockCollections.orders["order-1"]?.status).toBe("delivered");
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-2"]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(1);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("does NOT release rider capacity or mark delivered when PIN verification fails", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      merchantId: "demo-merchant-1",
    });

    const req = new NextRequest("http://localhost:3000/api/v1/orders/order-1/delivery/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-bad-pin-1",
      },
      body: JSON.stringify({ deliveryPin: "9999" }),
    });

    const res = await completeDeliveryPOST(req, { params: Promise.resolve({ id: "order-1" }) });
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toContain("Invalid PIN");
    expect(mockCollections.orders["order-1"]?.status).toBe("out_for_delivery");
    expect(mockCollections.orders["order-1"]?.failedPinAttempts).toBe(1);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-1", "order-2"]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(2);
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("blocks rider PIN-bypass transitions on /api/v1/orders/[id]/status while keeping staff transitions working", async () => {
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "rider-1",
      isRider: true,
      isMerchantStaff: false,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });

    const riderBypassReq = new NextRequest("http://localhost:3000/api/v1/orders/order-1/status", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
      body: JSON.stringify({ newStatus: "delivered" }),
    });
    const riderRes = await statusPOST(riderBypassReq, {
      params: Promise.resolve({ id: "order-1" }),
    });
    expect(riderRes.status).toBe(403);
    expect(mockCollections.orders["order-1"]?.status).toBe("out_for_delivery");
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(2);

    // Kitchen/merchant staff preparing -> ready continues to work transactionally
    mockCollections.orders["order-prep"] = {
      merchantId: "demo-merchant-1",
      status: "preparing",
      userId: "cust-2",
    };
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "staff-1",
      isRider: false,
      isMerchantStaff: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    const staffReq = new NextRequest("http://localhost:3000/api/v1/orders/order-prep/status", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
      body: JSON.stringify({ newStatus: "ready" }),
    });
    const staffRes = await statusPOST(staffReq, {
      params: Promise.resolve({ id: "order-prep" }),
    });
    expect(staffRes.status).toBe(200);
    expect(mockCollections.orders["order-prep"]?.status).toBe("ready");
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("releases rider capacity on admin force-cancel and ignores repeat cancel idempotently", async () => {
    mockRequireSuperAdmin.mockResolvedValue({ uid: "admin-1", isSuperAdmin: true });

    const req1 = new NextRequest("http://localhost:3000/api/v1/admin/orders/force-cancel", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
      body: JSON.stringify({ orderId: "order-1", reason: "Customer called support" }),
    });
    const res1 = await forceCancelPOST(req1);
    expect(res1.status).toBe(200);
    expect(mockCollections.orders["order-1"]?.status).toBe("cancelled");
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-2"]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(1);

    // Repeat cancel is a safe noop
    const req2 = new NextRequest("http://localhost:3000/api/v1/admin/orders/force-cancel", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
      body: JSON.stringify({ orderId: "order-1" }),
    });
    const res2 = await forceCancelPOST(req2);
    expect(res2.status).toBe(200);
    expect((await res2.json()).status).toBe("noop");
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(1);
  });

  it("releases rider capacity on admin override-status out of out_for_delivery", async () => {
    mockRequireSuperAdmin.mockResolvedValue({ uid: "admin-1", isSuperAdmin: true });

    const req = new NextRequest("http://localhost:3000/api/v1/admin/orders/override-status", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
      body: JSON.stringify({ orderId: "order-1", newStatus: "delivered" }),
    });
    const res = await overrideStatusPOST(req);
    expect(res.status).toBe(200);
    expect(mockCollections.orders["order-1"]?.status).toBe("delivered");
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-2"]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(1);
  });

  it("releases rider capacity atomically when trigger-refund finalizes a processed refund on an out_for_delivery order", async () => {
    mockRequireSuperAdmin.mockResolvedValue({ uid: "admin-1", isSuperAdmin: true });
    process.env.RAZORPAY_KEY_ID = "rzp_test_key";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";

    mockCollections.orders["order-1"]!.paymentId = "pay_123";
    mockCollections.orders["order-1"]!.grandTotal = 150;
    mockCollections.orders["order-1"]!.capturedAmountPaise = 15000;
    mockCollections.orders["order-1"]!.capturedCurrency = "INR";
    const originalFetch = global.fetch;
    global.fetch = vi.fn(async () => ({
      status: 200,
      text: async () =>
        JSON.stringify({
          id: "rfnd_123",
          payment_id: "pay_123",
          status: "processed",
          amount: 15000,
          currency: "INR",
        }),
    })) as unknown as typeof fetch;

    try {
      const req = new NextRequest("http://localhost:3000/api/v1/admin/orders/trigger-refund", {
        method: "POST",
        headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
        body: JSON.stringify({ orderId: "order-1" }),
      });
      const res = await triggerRefundPOST(req);
      expect(res.status).toBe(200);
      expect(mockCollections.orders["order-1"]?.status).toBe("refunded");
      expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-2"]);
      expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("blocks delivery completion with HTTP 409 HANDOFF_IN_PROGRESS when handoff is PENDING", async () => {
    mockVerifyAuth.mockResolvedValue({ uid: "rider-1", isRider: true, merchantId: "demo-merchant-1" });
    mockCollections.orders["order-1"]!.custodyState = "HANDOFF_PENDING";
    mockCollections.orders["order-1"]!.handoff = {
      status: "PENDING",
      fromRiderId: "rider-1",
      toRiderId: "rider-2",
    };

    const req = new NextRequest("http://localhost:3000/api/v1/orders/order-1/delivery/complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
      body: JSON.stringify({ deliveryPin: "4807" }),
    });
    const res = await completeDeliveryPOST(req, { params: Promise.resolve({ id: "order-1" }) });
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("HANDOFF_IN_PROGRESS");
    expect(mockCollections.orders["order-1"]?.status).toBe("out_for_delivery");
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-1", "order-2"]);
  });

  it("force-cancel on a HANDOFF_PENDING order atomically releases BOTH Rider A and Rider B slots", async () => {
    mockRequireSuperAdmin.mockResolvedValue({ uid: "admin-1", isSuperAdmin: true });
    mockCollections.orders["order-1"]!.custodyState = "HANDOFF_PENDING";
    mockCollections.orders["order-1"]!.handoff = {
      status: "PENDING",
      fromRiderId: "rider-1",
      toRiderId: "rider-2",
    };
    mockCollections.riderStates["rider-2"] = {
      activeOrderIds: ["order-1", "order-9"],
      activeOrderCount: 2,
    };

    const req = new NextRequest("http://localhost:3000/api/v1/admin/orders/force-cancel", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token",
        "Idempotency-Key": "idem-handoff-block",
      },
      body: JSON.stringify({ orderId: "order-1", reason: "Emergency operational cancellation" }),
    });
    const res = await forceCancelPOST(req);
    expect(res.status).toBe(200);
    expect(mockCollections.orders["order-1"]?.status).toBe("cancelled");
    expect(mockCollections.orders["order-1"]?.custodyState).toBeNull();
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-2"]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(1);
    expect(mockCollections.riderStates["rider-2"]?.activeOrderIds).toEqual(["order-9"]);
    expect(mockCollections.riderStates["rider-2"]?.activeOrderCount).toBe(1);
  });
});
