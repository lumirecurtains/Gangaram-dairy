import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockWriteAuditLog = vi.fn();

type MockDocData = Record<string, unknown>;
let mockCollections: Record<string, Record<string, MockDocData | undefined>> = {};
let autoIdCounter = 0;

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

function cloneDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
  },
  Timestamp: {
    now: () => ({ _seconds: Math.floor(Date.now() / 1000), _nanoseconds: 0 }),
    fromMillis: (ms: number) => ({ _seconds: Math.floor(ms / 1000), _nanoseconds: 0 }),
  },
  getFirestore: () => ({
    collection: (colName: string) => ({
      doc: (docId?: string) => ({
        __col: colName,
        id: docId ?? `auto_${++autoIdCounter}`,
      }),
    }),
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (target: { __col: string; id: string }) => {
          const d = mockCollections[target.__col]?.[target.id];
          return {
            exists: Boolean(d),
            id: target.id,
            data: () => (d ? cloneDeep(d) : undefined),
          };
        },
        update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockCollections[ref.__col] ??= {};
            if (mockCollections[ref.__col][ref.id]) {
              mockCollections[ref.__col][ref.id] = {
                ...mockCollections[ref.__col][ref.id],
                ...cloneDeep(payload),
              };
            }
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
            mockCollections[ref.__col][ref.id] = {
              ...cloneDeep(prev),
              ...cloneDeep(payload),
            };
          });
        },
      };
      const result = await callback(tx);
      for (const fn of staged) fn();
      return result;
    },
  }),
}));

import { POST } from "../priority/route";
import { writeReleasedRiderSlotTx } from "@/lib/dispatch/capacityTx";

function makeReq(body: Record<string, unknown>, idempotencyKey = "idem-prio-1") {
  return new NextRequest("http://localhost:3000/api/v1/dispatch/priority", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer token",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/dispatch/priority — Batch 4 Smart Priority & Deliver First", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    autoIdCounter = 0;
    mockCollections = {
      orders: {
        "ord-m1": {
          merchantId: "merchant-1",
          status: "out_for_delivery",
          riderId: "rider-1",
          priorityTier: "NORMAL",
        },
        "ord-m2": {
          merchantId: "merchant-2",
          status: "out_for_delivery",
          riderId: "rider-1",
          priorityTier: "NORMAL",
        },
        "ord-ready": {
          merchantId: "merchant-1",
          status: "ready",
          riderId: null,
          priorityTier: "NORMAL",
        },
      },
      riderStates: {
        "rider-1": {
          primaryMerchantId: "merchant-1",
          dispatchGroupId: "zone-west",
          activeOrderIds: ["ord-m1", "ord-m2"],
          activeOrderCount: 2,
          deliverFirstOrderId: "ord-m2",
        },
      },
      idempotencyKeys: {},
      dispatchEvents: {},
    };
  });

  it("enforces mandatory reason, cross-merchant isolation, and updates priorityTier without adding orders.deliverFirst", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-1",
      isHotelAdmin: true,
      merchantId: "merchant-1",
    });

    const badReason = await POST(
      makeReq({ orderId: "ord-ready", priorityTier: "HIGH", reason: "fast" }, "k1")
    );
    expect(badReason.status).toBe(400);

    // Cross-merchant hotel_admin rejected
    const crossRes = await POST(
      makeReq({ orderId: "ord-m2", priorityTier: "HIGH", reason: "VIP customer" }, "k2")
    );
    expect(crossRes.status).toBe(403);

    const okRes = await POST(
      makeReq({ orderId: "ord-ready", priorityTier: "URGENT", reason: "Delayed kitchen prep" }, "k3")
    );
    expect(okRes.status).toBe(200);
    expect(mockCollections.orders["ord-ready"]?.priorityTier).toBe("URGENT");
    expect(mockCollections.orders["ord-ready"]?.status).toBe("ready");
    expect((mockCollections.orders["ord-ready"] as Record<string, unknown>).deliverFirst).toBeUndefined();
    expect(Object.keys(mockCollections.dispatchEvents).length).toBe(1);

    // Idempotent replay with same key
    const replayRes = await POST(
      makeReq({ orderId: "ord-ready", priorityTier: "URGENT", reason: "Delayed kitchen prep" }, "k3")
    );
    expect(replayRes.status).toBe(200);
    expect(Object.keys(mockCollections.dispatchEvents).length).toBe(1);
  });

  it("enforces DELIVER_FIRST_OWNED_BY_OTHER_SHOP (409) for hotel_admin and allows super_admin override with audit", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-1",
      isHotelAdmin: true,
      merchantId: "merchant-1",
    });

    // rider-1's deliverFirstOrderId is ord-m2 (active on merchant-2)
    const blockedRes = await POST(
      makeReq({ orderId: "ord-m1", deliverFirst: true, reason: "Customer called urgently" }, "df1")
    );
    expect(blockedRes.status).toBe(409);
    expect((await blockedRes.json()).code).toBe("DELIVER_FIRST_OWNED_BY_OTHER_SHOP");
    expect(mockCollections.riderStates["rider-1"]?.deliverFirstOrderId).toBe("ord-m2");

    // Super admin can override with audit
    mockVerifyAuth.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    const superRes = await POST(
      makeReq({ orderId: "ord-m1", deliverFirst: true, reason: "Medical emergency escalation" }, "df2")
    );
    expect(superRes.status).toBe(200);
    expect(mockCollections.riderStates["rider-1"]?.deliverFirstOrderId).toBe("ord-m1");
    expect((mockCollections.orders["ord-m1"] as Record<string, unknown>).deliverFirst).toBeUndefined();
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
  });

  it("requires active out_for_delivery rider for Deliver First and clears deliverFirstOrderId when slot is released", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-1",
      isHotelAdmin: true,
      merchantId: "merchant-1",
    });

    const readyRes = await POST(
      makeReq({ orderId: "ord-ready", deliverFirst: true, reason: "Try deliver first on ready" }, "df3")
    );
    expect(readyRes.status).toBe(409);
    expect((await readyRes.json()).code).toBe("DELIVER_FIRST_REQUIRES_ACTIVE_RIDER");

    // Simulate slot release clearing canonical deliverFirstOrderId
    const txStub = {
      set: (
        ref: { __col: string; id: string },
        payload: Record<string, unknown>
      ) => {
        mockCollections[ref.__col][ref.id] = {
          ...mockCollections[ref.__col][ref.id],
          ...payload,
        };
      },
    } as unknown as Parameters<typeof writeReleasedRiderSlotTx>[0];
    const dbStub = {
      collection: (col: string) => ({ doc: (id: string) => ({ __col: col, id }) }),
    } as unknown as Parameters<typeof writeReleasedRiderSlotTx>[1];

    writeReleasedRiderSlotTx(txStub, dbStub, {
      riderUid: "rider-1",
      riderExists: true,
      currentOrderIds: ["ord-m1", "ord-m2"],
      orderId: "ord-m2",
      wasSeeded: false,
      actorUid: "rider-1",
      currentDeliverFirstOrderId: "ord-m2",
    });
    expect(mockCollections.riderStates["rider-1"]?.deliverFirstOrderId).toBeNull();
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["ord-m1"]);
  });
});
