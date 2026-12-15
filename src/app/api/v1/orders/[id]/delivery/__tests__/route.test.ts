import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockCreateNotification = vi.fn();

type MockDocData = Record<string, unknown>;
let mockCollections: Record<string, Record<string, MockDocData | undefined>> = {};
let mockTransactionUpdate = vi.fn();
let mockTransactionSet = vi.fn();
let mockRunTransactionCalls = 0;
let simulateRetryOnNextTx = false;
let serializeLock: Promise<void> = Promise.resolve();

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

function cloneDeep<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object") {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

let autoIdCounter = 0;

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
  },
  Timestamp: {
    now: () => ({ _seconds: 1_700_000_000, _nanoseconds: 0 }),
    fromMillis: (ms: number) => ({ _seconds: Math.floor(ms / 1000), _nanoseconds: 0 }),
  },
  getFirestore: () => ({
    collection: (colName: string) => ({
      doc: (docId?: string) => ({
        __col: colName,
        id: docId ?? `auto_${++autoIdCounter}`,
      }),
      where: (f1: string, _op1: string, v1: unknown) => makeQuery(colName, [[f1, v1]]),
    }),
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      // Serialize concurrent mocked transactions to mirror Firestore optimistic lock retry on shared riderStates doc
      const prevLock = serializeLock;
      let release!: () => void;
      serializeLock = new Promise<void>((res) => {
        release = res;
      });
      await prevLock;

      try {
        mockRunTransactionCalls += 1;
        const attemptLimit = simulateRetryOnNextTx ? 2 : 1;
        simulateRetryOnNextTx = false;

        let finalResult: unknown;
        for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
          const stagedWrites: Array<() => void> = [];
          const tx = {
            get: async (target: {
              __col: string;
              id?: string;
              filters?: Array<[string, unknown]>;
            }) => {
              // Intentional small await allows concurrent callers to interleave up to tx serialization
              await Promise.resolve();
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
              stagedWrites.push(() => {
                mockTransactionUpdate(ref.__col, ref.id, payload);
                mockCollections[ref.__col] ??= {};
                if (mockCollections[ref.__col][ref.id]) {
                  mockCollections[ref.__col][ref.id] = {
                    ...mockCollections[ref.__col][ref.id],
                    ...payload,
                  };
                }
              });
            },
            set: (
              ref: { __col: string; id: string },
              payload: Record<string, unknown>,
              options?: { merge?: boolean }
            ) => {
              stagedWrites.push(() => {
                mockTransactionSet(ref.__col, ref.id, payload, options);
                mockCollections[ref.__col] ??= {};
                const prev = options?.merge ? mockCollections[ref.__col][ref.id] ?? {} : {};
                mockCollections[ref.__col][ref.id] = { ...prev, ...payload };
              });
            },
          };

          finalResult = await callback(tx);
          if (attempt < attemptLimit) {
            // Simulate Firestore optimistic contention retry before commit
            continue;
          }
          for (const commitWrite of stagedWrites) {
            commitWrite();
          }
        }
        return finalResult;
      } finally {
        release();
      }
    },
  }),
}));

import { POST } from "../route";

function makeRequest(
  body: Record<string, unknown>,
  options: { orderId?: string; idempotencyKey?: string | null } = {}
) {
  const orderId = options.orderId ?? "order-1";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: "Bearer test-token",
  };
  if (options.idempotencyKey !== null) {
    headers["Idempotency-Key"] = options.idempotencyKey ?? "idem-claim-key-123456";
  }

  return new NextRequest(`http://localhost:3000/api/v1/orders/${orderId}/delivery`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function makeParams(id = "order-1") {
  return { params: Promise.resolve({ id }) };
}

describe("POST /api/v1/orders/[id]/delivery — Batch 2 Server-Side Claim Cutover", () => {
  const nowMs = Date.parse("2026-12-15T12:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
    mockRunTransactionCalls = 0;
    simulateRetryOnNextTx = false;
    serializeLock = Promise.resolve();
    mockCollections = {
      dispatchConfig: {
        global: {
          heartbeatIntervalSeconds: 60,
          offlineThresholdSeconds: 150,
          staleThresholdSeconds: 30,
          maxActiveOrders: 3,
        },
      },
      riderStates: {
        "rider-1": {
          riderUid: "rider-1",
          primaryMerchantId: "demo-merchant-1",
          dispatchGroupId: null,
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: new Date(nowMs - 15_000).toISOString(),
          activeOrderIds: [],
          activeOrderCount: 0,
        },
      },
      orders: {},
      idempotencyKeys: {},
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows ONLINE fresh same-merchant rider under capacity to claim ready order and notifies once post-commit", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.orders["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
      userId: "customer-1",
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({
      status: "updated",
      orderId: "order-1",
      action: "ACCEPT_JOB",
      riderId: "rider-1",
      currentStatus: "out_for_delivery",
      activeOrderCount: 1,
      effectiveMaxActiveOrders: 3,
    });
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["order-1"]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(1);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("does not duplicate notifications when Firestore retries the claim transaction", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.orders["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
      userId: "customer-1",
    };
    simulateRetryOnNextTx = true;

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(200);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("enforces capacity atomically across concurrent claims (2/3 active + 2 parallel claims => 1 succeeds, 1 hits 409)", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.riderStates["rider-1"] = {
      ...mockCollections.riderStates["rider-1"],
      activeOrderIds: ["o1", "o2"],
      activeOrderCount: 2,
    };
    mockCollections.orders = {
      "order-3": { merchantId: "demo-merchant-1", status: "ready", riderId: null, userId: "c3" },
      "order-4": { merchantId: "demo-merchant-1", status: "ready", riderId: null, userId: "c4" },
    };

    const [resA, resB] = await Promise.all([
      POST(
        makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-3", idempotencyKey: "idem-key-a" }),
        makeParams("order-3")
      ),
      POST(
        makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-4", idempotencyKey: "idem-key-b" }),
        makeParams("order-4")
      ),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(3);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual(["o1", "o2", "order-3"]);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("seeds pre-existing active out_for_delivery orders before checking maxActiveOrders", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    // Batch 1 riderStates document without activeOrderIds field yet
    mockCollections.riderStates["rider-1"] = {
      riderUid: "rider-1",
      primaryMerchantId: "demo-merchant-1",
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: new Date(nowMs - 10_000).toISOString(),
    };
    mockCollections.orders = {
      "legacy-1": { merchantId: "demo-merchant-1", status: "out_for_delivery", riderId: "rider-1" },
      "legacy-2": { merchantId: "demo-merchant-1", status: "out_for_delivery", riderId: "rider-1" },
      "legacy-3": { merchantId: "demo-merchant-1", status: "out_for_delivery", riderId: "rider-1" },
      "order-4": { merchantId: "demo-merchant-1", status: "ready", riderId: null },
    };

    const res = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-4", idempotencyKey: "idem-seed-check" }),
      makeParams("order-4")
    );
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("CAPACITY_REACHED");
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("rejects OFFLINE, OFFLINE_WITH_ACTIVE_ORDERS, and STALE riders with HTTP 409", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.orders["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    };

    // Offline
    mockCollections.riderStates["rider-1"]!.availabilityStatus = "OFFLINE";
    const offlineRes = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { idempotencyKey: "idem-offline-1" }),
      makeParams("order-1")
    );
    expect(offlineRes.status).toBe(409);
    expect((await offlineRes.json()).code).toBe("RIDER_OFFLINE");

    // Offline with active orders
    mockCollections.riderStates["rider-1"]!.activeOrderIds = ["o-prev"];
    mockCollections.riderStates["rider-1"]!.activeOrderCount = 1;
    const offlineActiveRes = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { idempotencyKey: "idem-offline-2" }),
      makeParams("order-1")
    );
    expect(offlineActiveRes.status).toBe(409);
    expect((await offlineActiveRes.json()).code).toBe("RIDER_OFFLINE");

    // Stale (> 90s <= 150s)
    mockCollections.riderStates["rider-1"]!.availabilityStatus = "ONLINE";
    mockCollections.riderStates["rider-1"]!.lastHeartbeatAt = new Date(nowMs - 105_000).toISOString();
    const staleRes = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { idempotencyKey: "idem-stale-1" }),
      makeParams("order-1")
    );
    expect(staleRes.status).toBe(409);
    expect((await staleRes.json()).code).toBe("RIDER_STALE");

    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("handles same Idempotency-Key replay idempotently and rejects conflicting order reuse with 409", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.orders["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
      userId: "c1",
    };
    mockCollections.orders["order-2"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
      userId: "c2",
    };

    const res1 = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-1", idempotencyKey: "idem-replay-key" }),
      makeParams("order-1")
    );
    expect(res1.status).toBe(200);

    // Same key, same order => exact cached result, no extra write or notification
    const res2 = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-1", idempotencyKey: "idem-replay-key" }),
      makeParams("order-1")
    );
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({
      status: "updated",
      orderId: "order-1",
      action: "ACCEPT_JOB",
      riderId: "rider-1",
      currentStatus: "out_for_delivery",
      activeOrderCount: 1,
      effectiveMaxActiveOrders: 3,
    });
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);

    // Same key on different order => 409 conflict
    const resConflict = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-2", idempotencyKey: "idem-replay-key" }),
      makeParams("order-2")
    );
    expect(resConflict.status).toBe(409);
  });

  it("denies cross-merchant, missing/empty merchant, and requires Idempotency-Key", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.orders["order-1"] = {
      merchantId: "other-merchant-2",
      status: "ready",
      riderId: null,
    };

    expect(
      (await POST(makeRequest({ action: "ACCEPT_JOB" }, { idempotencyKey: null }), makeParams("order-1")))
        .status
    ).toBe(400);

    expect(
      (await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"))).status
    ).toBe(403);

    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "   ",
    });
    mockCollections.orders["order-1"].merchantId = "demo-merchant-1";
    expect(
      (await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"))).status
    ).toBe(403);
  });

  it("returns HTTP 200 noop without double-reserving on same-rider retry with a new Idempotency-Key", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.riderStates["rider-1"]!.activeOrderIds = ["order-1"];
    mockCollections.riderStates["rider-1"]!.activeOrderCount = 1;
    mockCollections.orders["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "out_for_delivery",
      riderId: "rider-1",
    };

    const res = await POST(
      makeRequest({ action: "ACCEPT_JOB" }, { idempotencyKey: "idem-different-key" }),
      makeParams("order-1")
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("noop");
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("rejects already-assigned order (409), non-ready order (400), deprecated MARK_DELIVERED (400), non-rider (403), and Super Admin without rider role (403)", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.orders["order-claimed"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: "rider-other",
    };
    mockCollections.orders["order-paid"] = {
      merchantId: "demo-merchant-1",
      status: "paid",
      riderId: null,
    };

    expect(
      (
        await POST(
          makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-claimed" }),
          makeParams("order-claimed")
        )
      ).status
    ).toBe(409);

    expect(
      (
        await POST(
          makeRequest({ action: "ACCEPT_JOB" }, { orderId: "order-paid" }),
          makeParams("order-paid")
        )
      ).status
    ).toBe(400);

    expect(
      (await POST(makeRequest({ action: "MARK_DELIVERED" }), makeParams("order-claimed"))).status
    ).toBe(400);

    // Locked Decisions 1 & 2: Super Admin cannot bypass rider claim flow without isRider
    mockVerifyAuth.mockResolvedValue({
      uid: "super-admin-1",
      isRider: false,
      isSuperAdmin: true,
      merchantId: undefined,
    });
    expect((await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"))).status).toBe(403);
    expect(mockRunTransactionCalls).toBe(2); // Only the 2 tests above reached runTransaction
  });
});
