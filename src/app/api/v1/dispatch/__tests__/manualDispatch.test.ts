import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockCreateNotification = vi.fn();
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

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

function cloneDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object") {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

function applyUpdatePayload(target: Record<string, unknown>, payload: Record<string, unknown>) {
  for (const [key, value] of Object.entries(payload)) {
    const parts = key.split(".");
    let cursor: Record<string, unknown> = target;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i];
      if (!cursor[part] || typeof cursor[part] !== "object") {
        cursor[part] = {};
      }
      cursor = cursor[part] as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1];
    if (value && typeof value === "object" && "__inc" in (value as Record<string, unknown>)) {
      const inc = Number((value as { __inc: number }).__inc ?? 0);
      cursor[leaf] = Number(cursor[leaf] ?? 0) + inc;
    } else {
      cursor[leaf] = cloneDeep(value);
    }
  }
}

function makeQuery(
  colName: string,
  filters: Array<[string, unknown]>,
  limitCount?: number
) {
  const queryObj = {
    __col: colName,
    filters,
    limitCount,
    where: (f: string, _op: string, v: unknown) =>
      makeQuery(colName, [...filters, [f, v]], limitCount),
    orderBy: () => makeQuery(colName, filters, limitCount),
    limit: (n: number) => makeQuery(colName, filters, n),
    get: async () => {
      const map = mockCollections[colName] ?? {};
      let matched = Object.entries(map)
        .filter(([, d]) => d && filters.every(([f, v]) => getNestedValue(d, f) === v))
        .map(([id, d]) => ({
          id,
          ref: { __col: colName, id },
          data: () => cloneDeep(d!),
        }));
      if (typeof limitCount === "number") {
        matched = matched.slice(0, limitCount);
      }
      return { empty: matched.length === 0, docs: matched };
    },
  };
  return queryObj;
}

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
    increment: (n: number) => ({ __inc: n }),
  },
  Timestamp: {
    now: () => {
      const ms = Date.now();
      return { _seconds: Math.floor(ms / 1000), _nanoseconds: 0, toMillis: () => ms };
    },
    fromMillis: (ms: number) => ({
      _seconds: Math.floor(ms / 1000),
      _nanoseconds: 0,
      toMillis: () => ms,
    }),
  },
  getFirestore: () => ({
    collection: (colName: string) => ({
      doc: (docId?: string) => ({
        __col: colName,
        id: docId ?? `auto_${++autoIdCounter}`,
        get: async () => {
          if (!docId) return { exists: false, id: "", data: () => undefined };
          const d = mockCollections[colName]?.[docId];
          return { exists: Boolean(d), id: docId, data: () => (d ? cloneDeep(d) : undefined) };
        },
      }),
      where: (f: string, _op: string, v: unknown) => makeQuery(colName, [[f, v]]),
      limit: (n: number) => makeQuery(colName, [], n),
    }),
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) => {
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
          const map = mockCollections[target.__col] ?? {};
          const matched = Object.entries(map)
            .filter(
              ([, d]) => d && (target.filters ?? []).every(([f, v]) => getNestedValue(d, f) === v)
            )
            .map(([id, d]) => ({ id, data: () => cloneDeep(d!) }));
          return { empty: matched.length === 0, docs: matched };
        },
        update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockCollections[ref.__col] ??= {};
            const existing = mockCollections[ref.__col][ref.id];
            if (existing) {
              applyUpdatePayload(existing, payload);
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
            const next = { ...cloneDeep(prev) };
            applyUpdatePayload(next, payload);
            mockCollections[ref.__col][ref.id] = next;
          });
        },
      };
      const result = await callback(tx);
      for (const fn of staged) fn();
      return result;
    },
  }),
}));

import { GET as ridersGET } from "../riders/route";
import { POST as assignPOST } from "../assign/route";
import { POST as reassignPOST } from "../reassign/route";
import { POST as unassignPOST } from "../unassign/route";
import { POST as handoffInitiatePOST } from "../handoff/initiate/route";
import { POST as handoffConfirmPOST } from "../handoff/confirm/route";
import { POST as handoffCancelPOST } from "../handoff/cancel/route";
import { POST as pickupPOST } from "../../orders/[id]/pickup/route";
import { POST as selfClaimPOST } from "../../orders/[id]/delivery/route";
import { POST as deliveryCompletePOST } from "../../orders/[id]/delivery/complete/route";

function makeJsonReq(path: string, body?: Record<string, unknown>, idempotencyKey = "idem-1") {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer token",
      ...(body ? { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Batch 3 Manual Dispatch, Custody Pickup & Two-Step Physical Handoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    autoIdCounter = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    mockCollections = {
      dispatchConfig: {
        global: {
          heartbeatIntervalSeconds: 60,
          offlineThresholdSeconds: 150,
          staleThresholdSeconds: 30,
          defaultMaxActiveOrders: 3,
        },
      },
      merchants: {
        "merchant-a": { dispatchGroupId: "zone-west", name: "Shop A" },
        "merchant-b": { dispatchGroupId: "zone-west", name: "Shop B" },
        "merchant-other": { dispatchGroupId: "zone-east", name: "Shop C" },
      },
      riderStates: {
        "rider-a": {
          primaryMerchantId: "merchant-a",
          dispatchGroupId: "zone-west",
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: { _seconds: nowSec - 10, _nanoseconds: 0 },
          activeOrderIds: [],
          activeOrderCount: 0,
        },
        "rider-b": {
          primaryMerchantId: "merchant-b",
          dispatchGroupId: "zone-west",
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: { _seconds: nowSec - 10, _nanoseconds: 0 },
          activeOrderIds: [],
          activeOrderCount: 0,
        },
        "rider-east": {
          primaryMerchantId: "merchant-other",
          dispatchGroupId: "zone-east",
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: { _seconds: nowSec - 10, _nanoseconds: 0 },
          activeOrderIds: [],
          activeOrderCount: 0,
        },
      },
      orders: {
        "ord-ready": {
          userId: "cust-1",
          merchantId: "merchant-a",
          dispatchGroupId: "zone-west",
          status: "ready",
          riderId: null,
          custodyState: null,
          handoff: null,
        },
      },
      idempotencyKeys: {},
      dispatchEvents: {},
      dispatchOutbox: {},
    };
  });

  it("returns zero-PII sanitized dispatch riders for own shop + zone peers and denies cross-merchant access", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-b",
      isHotelAdmin: true,
      merchantId: "merchant-b",
    });

    const forbiddenRes = await ridersGET(
      makeJsonReq("/api/v1/dispatch/riders?merchantId=merchant-a")
    );
    expect(forbiddenRes.status).toBe(403);

    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-a",
      isHotelAdmin: true,
      merchantId: "merchant-a",
    });
    const okRes = await ridersGET(makeJsonReq("/api/v1/dispatch/riders?merchantId=merchant-a"));
    expect(okRes.status).toBe(200);
    const json = await okRes.json();

    expect(json.riders.map((r: { riderUid: string }) => r.riderUid).sort()).toEqual([
      "rider-a",
      "rider-b",
    ]);
    for (const rider of json.riders) {
      expect(rider.activeOrderIds).toBeUndefined();
      expect(rider.phoneNumber).toBeUndefined();
      expect(rider.primaryMerchantId).toBeUndefined();
      expect(rider.eligibleForShop).toBe(true);
    }
  });

  it("assigns manually, allows pre-pickup reassign & reason-required unassign, and blocks them once picked up", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-a",
      isHotelAdmin: true,
      merchantId: "merchant-a",
    });

    const assignRes = await assignPOST(
      makeJsonReq("/api/v1/dispatch/assign", { orderId: "ord-ready", riderUid: "rider-a" }, "k1")
    );
    expect(assignRes.status).toBe(200);
    expect(mockCollections.orders["ord-ready"]?.status).toBe("out_for_delivery");
    expect(mockCollections.orders["ord-ready"]?.custodyState).toBe("ASSIGNED_AT_SHOP");
    expect(mockCollections.riderStates["rider-a"]?.activeOrderIds).toEqual(["ord-ready"]);

    // Pre-pickup reassign succeeds
    const reassignRes = await reassignPOST(
      makeJsonReq(
        "/api/v1/dispatch/reassign",
        { orderId: "ord-ready", toRiderUid: "rider-b", reason: "Rider A tire puncture at shop" },
        "k2"
      )
    );
    expect(reassignRes.status).toBe(200);
    expect(mockCollections.orders["ord-ready"]?.riderId).toBe("rider-b");
    expect(mockCollections.riderStates["rider-a"]?.activeOrderIds).toEqual([]);
    expect(mockCollections.riderStates["rider-b"]?.activeOrderIds).toEqual(["ord-ready"]);

    // Pre-pickup unassign requires >= 5 char reason, then returns to ready
    const badUnassign = await unassignPOST(
      makeJsonReq("/api/v1/dispatch/unassign", { orderId: "ord-ready", reason: "no" }, "k3a")
    );
    expect(badUnassign.status).toBe(400);

    const okUnassign = await unassignPOST(
      makeJsonReq(
        "/api/v1/dispatch/unassign",
        { orderId: "ord-ready", reason: "Customer asked for counter pickup delay" },
        "k3b"
      )
    );
    expect(okUnassign.status).toBe(200);
    expect(mockCollections.orders["ord-ready"]?.status).toBe("ready");
    expect(mockCollections.orders["ord-ready"]?.riderId).toBeNull();
    expect(mockCollections.riderStates["rider-b"]?.activeOrderIds).toEqual([]);

    // Re-assign and confirm pickup by rider
    await assignPOST(
      makeJsonReq("/api/v1/dispatch/assign", { orderId: "ord-ready", riderUid: "rider-a" }, "k4")
    );
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-a",
      isRider: true,
      merchantId: "merchant-a",
    });
    const pickupRes = await pickupPOST(makeJsonReq("/api/v1/orders/ord-ready/pickup", {}), {
      params: Promise.resolve({ id: "ord-ready" }),
    });
    expect(pickupRes.status).toBe(200);
    expect(mockCollections.orders["ord-ready"]?.custodyState).toBe("PICKED_UP_IN_TRANSIT");

    // Post-pickup reassign & unassign must fail with 409 custody guards
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-a",
      isHotelAdmin: true,
      merchantId: "merchant-a",
    });
    const blockedReassign = await reassignPOST(
      makeJsonReq(
        "/api/v1/dispatch/reassign",
        { orderId: "ord-ready", toRiderUid: "rider-b", reason: "Late swap after pickup" },
        "k5"
      )
    );
    expect(blockedReassign.status).toBe(409);
    expect((await blockedReassign.json()).code).toBe("HANDOFF_REQUIRED");

    const blockedUnassign = await unassignPOST(
      makeJsonReq(
        "/api/v1/dispatch/unassign",
        { orderId: "ord-ready", reason: "Try unassign after pickup" },
        "k6"
      )
    );
    expect(blockedUnassign.status).toBe(409);
    expect((await blockedUnassign.json()).code).toBe("PICKED_UP_UNASSIGN_BLOCKED");
  });

  it("supports Super Admin crossZoneOverride with audit log while rejecting Hotel Admin cross-zone dispatch", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-a",
      isHotelAdmin: true,
      merchantId: "merchant-a",
    });
    const hotelCross = await assignPOST(
      makeJsonReq(
        "/api/v1/dispatch/assign",
        { orderId: "ord-ready", riderUid: "rider-east", crossZoneOverride: true },
        "z1"
      )
    );
    expect(hotelCross.status).toBe(403);

    mockVerifyAuth.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    const superCross = await assignPOST(
      makeJsonReq(
        "/api/v1/dispatch/assign",
        {
          orderId: "ord-ready",
          riderUid: "rider-east",
          crossZoneOverride: true,
          reason: "Zone-east emergency coverage",
        },
        "z2"
      )
    );
    expect(superCross.status).toBe(200);
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
    expect(Object.keys(mockCollections.dispatchEvents).length).toBeGreaterThan(0);
  });

  it("HANDOFF MANDATORY CASES: reserves B immediately blocking 4th slot, blocks completion while PENDING, and confirms idempotently", async () => {
    // Seed rider-a with ord-picked already in transit, rider-b already at 2/3 capacity
    mockCollections.orders["ord-picked"] = {
      userId: "cust-1",
      merchantId: "merchant-a",
      dispatchGroupId: "zone-west",
      status: "out_for_delivery",
      riderId: "rider-a",
      custodyState: "PICKED_UP_IN_TRANSIT",
      handoff: null,
      deliveryPinHash: "unused",
    };
    mockCollections.riderStates["rider-a"]!.activeOrderIds = ["ord-picked"];
    mockCollections.riderStates["rider-a"]!.activeOrderCount = 1;
    mockCollections.riderStates["rider-b"]!.activeOrderIds = ["x1", "x2"];
    mockCollections.riderStates["rider-b"]!.activeOrderCount = 2;

    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-a",
      isHotelAdmin: true,
      merchantId: "merchant-a",
    });

    // Initiate two-step physical handoff A -> B
    const initRes = await handoffInitiatePOST(
      makeJsonReq(
        "/api/v1/dispatch/handoff/initiate",
        { orderId: "ord-picked", toRiderUid: "rider-b", reason: "Rider A bike breakdown" },
        "h-init-1"
      )
    );
    expect(initRes.status).toBe(200);
    const initJson = await initRes.json();
    expect(initJson.handoffCode).toMatch(/^\d{4}$/);

    // B's capacity is now 3/3 (2 direct + 1 pending handoff), A keeps 1/3 until handshake confirm
    expect(mockCollections.riderStates["rider-b"]?.activeOrderCount).toBe(3);
    expect(mockCollections.riderStates["rider-a"]?.activeOrderCount).toBe(1);

    // Self-claim by Rider B on ord-ready must be blocked by 3/3 limit (Case 1)
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-b",
      isRider: true,
      merchantId: "merchant-b",
    });
    const blockedClaim = await selfClaimPOST(
      makeJsonReq("/api/v1/orders/ord-ready/delivery", { action: "ACCEPT_JOB" }, "claim-b"),
      { params: Promise.resolve({ id: "ord-ready" }) }
    );
    expect(blockedClaim.status).toBe(409);
    expect((await blockedClaim.json()).code).toBe("CAPACITY_REACHED");

    // Delivery completion by Rider A while HANDOFF_PENDING must fail with 409 HANDOFF_IN_PROGRESS
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-a",
      isRider: true,
      merchantId: "merchant-a",
    });
    const blockedComplete = await deliveryCompletePOST(
      makeJsonReq("/api/v1/orders/ord-picked/delivery/complete", { deliveryPin: "4807" }, "comp-a"),
      { params: Promise.resolve({ id: "ord-picked" }) }
    );
    expect(blockedComplete.status).toBe(409);
    expect((await blockedComplete.json()).code).toBe("HANDOFF_IN_PROGRESS");

    // Rider B confirms handoff with valid 4-digit code; retry is idempotent noop (Case 3)
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-b",
      isRider: true,
      merchantId: "merchant-b",
    });
    const confirmRes1 = await handoffConfirmPOST(
      makeJsonReq(
        "/api/v1/dispatch/handoff/confirm",
        { orderId: "ord-picked", handoffCode: initJson.handoffCode },
        "h-conf-1"
      )
    );
    expect(confirmRes1.status).toBe(200);
    expect(mockCollections.orders["ord-picked"]?.riderId).toBe("rider-b");
    expect(mockCollections.orders["ord-picked"]?.custodyState).toBe("PICKED_UP_IN_TRANSIT");
    expect(mockCollections.riderStates["rider-a"]?.activeOrderIds).toEqual([]);
    expect(mockCollections.riderStates["rider-b"]?.activeOrderIds).toEqual(["x1", "x2", "ord-picked"]);

    // Second confirm call with a new Idempotency-Key returns noop without double-releasing/reserving
    const confirmRes2 = await handoffConfirmPOST(
      makeJsonReq(
        "/api/v1/dispatch/handoff/confirm",
        { orderId: "ord-picked", handoffCode: initJson.handoffCode },
        "h-conf-2"
      )
    );
    expect(confirmRes2.status).toBe(200);
    expect((await confirmRes2.json()).status).toBe("noop");
    expect(mockCollections.riderStates["rider-b"]?.activeOrderIds).toEqual(["x1", "x2", "ord-picked"]);
  });

  it("HANDOFF MANDATORY CASE: expired or cancelled handoff releases Rider B once and restores Rider A custody", async () => {
    mockCollections.orders["ord-picked"] = {
      userId: "cust-1",
      merchantId: "merchant-a",
      status: "out_for_delivery",
      riderId: "rider-a",
      custodyState: "PICKED_UP_IN_TRANSIT",
      handoff: null,
    };
    mockCollections.riderStates["rider-a"]!.activeOrderIds = ["ord-picked"];
    mockCollections.riderStates["rider-a"]!.activeOrderCount = 1;

    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-a",
      isHotelAdmin: true,
      merchantId: "merchant-a",
    });

    // Initiate and cancel -> Rider B released once
    const init1 = await handoffInitiatePOST(
      makeJsonReq(
        "/api/v1/dispatch/handoff/initiate",
        { orderId: "ord-picked", toRiderUid: "rider-b", reason: "Testing cancel release" },
        "hc-1"
      )
    );
    expect(init1.status).toBe(200);
    expect(mockCollections.riderStates["rider-b"]?.activeOrderIds).toEqual(["ord-picked"]);

    const cancelRes = await handoffCancelPOST(
      makeJsonReq(
        "/api/v1/dispatch/handoff/cancel",
        { orderId: "ord-picked", reason: "Rider A recovered bike" },
        "hc-cancel-1"
      )
    );
    expect(cancelRes.status).toBe(200);
    expect(mockCollections.orders["ord-picked"]?.custodyState).toBe("PICKED_UP_IN_TRANSIT");
    expect(mockCollections.riderStates["rider-b"]?.activeOrderIds).toEqual([]);
    expect(mockCollections.riderStates["rider-a"]?.activeOrderIds).toEqual(["ord-picked"]);

    // Initiate again, force expiresAt into past, then confirm -> 409 HANDOFF_EXPIRED & release Rider B
    const init2 = await handoffInitiatePOST(
      makeJsonReq(
        "/api/v1/dispatch/handoff/initiate",
        { orderId: "ord-picked", toRiderUid: "rider-b", reason: "Testing expiry release" },
        "hc-2"
      )
    );
    expect(init2.status).toBe(200);
    const { handoffCode } = await init2.json();
    (mockCollections.orders["ord-picked"]!.handoff as Record<string, unknown>).expiresAt = {
      _seconds: Math.floor(Date.now() / 1000) - 60,
      _nanoseconds: 0,
    };

    mockVerifyAuth.mockResolvedValue({
      uid: "rider-b",
      isRider: true,
      merchantId: "merchant-b",
    });
    const expRes = await handoffConfirmPOST(
      makeJsonReq(
        "/api/v1/dispatch/handoff/confirm",
        { orderId: "ord-picked", handoffCode },
        "hc-exp-1"
      )
    );
    expect(expRes.status).toBe(409);
    expect((await expRes.json()).code).toBe("HANDOFF_EXPIRED");
    expect(mockCollections.orders["ord-picked"]?.custodyState).toBe("PICKED_UP_IN_TRANSIT");
    expect((mockCollections.orders["ord-picked"]?.handoff as Record<string, unknown>)?.status).toBe(
      "EXPIRED"
    );
    expect(mockCollections.riderStates["rider-b"]?.activeOrderIds).toEqual([]);
    expect(mockCollections.riderStates["rider-a"]?.activeOrderIds).toEqual(["ord-picked"]);
  });
});
