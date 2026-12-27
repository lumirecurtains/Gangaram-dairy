import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import * as crypto from "crypto";

const mockVerifyAuth = vi.fn();
const mockRequireSuperAdmin = vi.fn();
const mockCreateNotification = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockClaimIdempotencyKey = vi.fn();
const mockStoreIdempotencyResult = vi.fn();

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
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
  createNotificationOrThrow: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/security/idempotencyGuard", () => ({
  claimIdempotencyKey: (...args: unknown[]) => mockClaimIdempotencyKey(...args),
  storeIdempotencyResult: (...args: unknown[]) => mockStoreIdempotencyResult(...args),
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

function makeQuery(colName: string, filters: Array<[string, unknown]>) {
  return {
    __col: colName,
    filters,
    where: (f: string, _op: string, v: unknown) => makeQuery(colName, [...filters, [f, v]]),
    limit: () => makeQuery(colName, filters),
    get: async () => {
      const map = mockCollections[colName] ?? {};
      const docs = Object.entries(map)
        .filter(([, d]) => d && filters.every(([f, v]) => getNestedValue(d, f) === v))
        .map(([id, d]) => ({ id, data: () => cloneDeep(d!) }));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  };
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
        update: async (payload: Record<string, unknown>) => {
          if (docId && mockCollections[colName]?.[docId]) {
            applyUpdatePayload(mockCollections[colName][docId]!, payload);
          }
        },
        delete: async () => {
          if (docId && mockCollections[colName]) delete mockCollections[colName][docId];
        },
      }),
      where: (f: string, _op: string, v: unknown) => makeQuery(colName, [[f, v]]),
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
          const docs = Object.entries(map)
            .filter(
              ([, d]) => d && (target.filters ?? []).every(([f, v]) => getNestedValue(d, f) === v)
            )
            .map(([id, d]) => ({ id, data: () => cloneDeep(d!) }));
          return { empty: docs.length === 0, size: docs.length, docs };
        },
        update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockCollections[ref.__col] ??= {};
            const existing = mockCollections[ref.__col][ref.id];
            if (existing) applyUpdatePayload(existing, payload);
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

import { POST as assignPOST } from "../assign/route";
import { POST as unassignPOST } from "../unassign/route";
import { POST as reassignPOST } from "../reassign/route";
import { POST as handoffConfirmPOST } from "../handoff/confirm/route";
import { POST as handoffCancelPOST } from "../handoff/cancel/route";
import { POST as selfClaimPOST } from "../../orders/[id]/delivery/route";
import { POST as completeDeliveryPOST } from "../../orders/[id]/delivery/complete/route";
import { POST as statusPOST } from "../../orders/[id]/status/route";
import { POST as forceCancelPOST } from "../../admin/orders/force-cancel/route";
import { POST as overrideStatusPOST } from "../../admin/orders/override-status/route";
import { POST as triggerRefundPOST } from "../../admin/orders/trigger-refund/route";
import { POST as presencePOST } from "../../driver/presence/route";

function hashPin(pin: string): string {
  const salt = "0123456789abcdef";
  return `${salt}:${crypto.scryptSync(pin, salt, 64).toString("hex")}`;
}

function makeReq(path: string, body: Record<string, unknown>, idemKey = "idem-life-1") {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer token",
      "Idempotency-Key": idemKey,
    },
    body: JSON.stringify(body),
  });
}

function seedAlertLock(
  prefix: "ready_unclaimed" | "rider_offline" | "handoff_stuck",
  orderId: string
) {
  const key = `${prefix}:${orderId}`;
  const incId = `inc_${prefix}_${orderId}`;
  mockCollections.incidents[incId] = {
    status: "open",
    orderId,
    dedupKey: key,
  };
  mockCollections.activeAlertLocks[key] = {
    dedupKey: key,
    status: "active",
    incidentId: incId,
    orderId,
  };
  return { key, incId };
}

describe("Batch 5 Auto-Resolution Lifecycle Coverage Across Order & Presence Routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    autoIdCounter = 0;
    mockClaimIdempotencyKey.mockResolvedValue({
      isDuplicate: false,
      existingResult: null,
      isProcessing: false,
    });
    mockStoreIdempotencyResult.mockResolvedValue(undefined);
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
        "m-1": { dispatchGroupId: "z-1" },
      },
      riderStates: {
        "rider-a": {
          primaryMerchantId: "m-1",
          dispatchGroupId: "z-1",
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: { _seconds: nowSec - 5 },
          activeOrderIds: ["ord-transit"],
          activeOrderCount: 1,
        },
        "rider-b": {
          primaryMerchantId: "m-1",
          dispatchGroupId: "z-1",
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: { _seconds: nowSec - 5 },
          activeOrderIds: [],
          activeOrderCount: 0,
        },
      },
      orders: {
        "ord-ready": {
          userId: "u-1",
          merchantId: "m-1",
          status: "ready",
          riderId: null,
        },
        "ord-transit": {
          userId: "u-1",
          merchantId: "m-1",
          status: "out_for_delivery",
          riderId: "rider-a",
          custodyState: "ASSIGNED_AT_SHOP",
          deliveryPinHash: hashPin("4807"),
          failedPinAttempts: 0,
          paymentId: "pay_123",
        },
      },
      activeAlertLocks: {},
      incidents: {},
      idempotencyKeys: {},
      dispatchEvents: {},
      dispatchOutbox: {},
    };
  });

  it("unassign resolves rider_offline & handoff_stuck ONLY and never clears ready_unclaimed; failed unassign resolves nothing", async () => {
    mockVerifyAuth.mockResolvedValue({ uid: "hotel-1", isHotelAdmin: true, merchantId: "m-1" });
    const lReady = seedAlertLock("ready_unclaimed", "ord-transit");
    const lOff = seedAlertLock("rider_offline", "ord-transit");
    const lHandoff = seedAlertLock("handoff_stuck", "ord-transit");

    // Picked-up order fails unassign (409) -> nothing resolved!
    mockCollections.orders["ord-transit"]!.custodyState = "PICKED_UP_IN_TRANSIT";
    const failed = await unassignPOST(
      makeReq("/api/v1/dispatch/unassign", { orderId: "ord-transit", reason: "Cannot unassign picked" }, "u-fail")
    );
    expect(failed.status).toBe(409);
    expect(mockCollections.activeAlertLocks[lOff.key]?.status).toBe("active");

    // Pre-pickup unassign succeeds -> resolves rider_offline & handoff_stuck, preserves ready_unclaimed
    mockCollections.orders["ord-transit"]!.custodyState = "ASSIGNED_AT_SHOP";
    const ok = await unassignPOST(
      makeReq("/api/v1/dispatch/unassign", { orderId: "ord-transit", reason: "Rider stepped out at shop" }, "u-ok")
    );
    expect(ok.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lOff.key]?.status).toBe("resolved");
    expect(mockCollections.incidents[lOff.incId]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lHandoff.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lReady.key]?.status).toBe("active");
  });

  it("reassign resolves rider_offline ONLY (not handoff_stuck or ready_unclaimed)", async () => {
    mockVerifyAuth.mockResolvedValue({ uid: "hotel-1", isHotelAdmin: true, merchantId: "m-1" });
    const lReady = seedAlertLock("ready_unclaimed", "ord-transit");
    const lOff = seedAlertLock("rider_offline", "ord-transit");
    const lHandoff = seedAlertLock("handoff_stuck", "ord-transit");

    const ok = await reassignPOST(
      makeReq(
        "/api/v1/dispatch/reassign",
        { orderId: "ord-transit", toRiderUid: "rider-b", reason: "Old rider offline" },
        "re-1"
      )
    );
    expect(ok.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lOff.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lReady.key]?.status).toBe("active");
    expect(mockCollections.activeAlertLocks[lHandoff.key]?.status).toBe("active");
  });

  it("force-cancel and trigger-refund (processed only) resolve all order alert locks; pending refund does NOT resolve", async () => {
    mockRequireSuperAdmin.mockResolvedValue({ uid: "admin-1", isSuperAdmin: true });
    const lReady = seedAlertLock("ready_unclaimed", "ord-transit");
    const lOff = seedAlertLock("rider_offline", "ord-transit");
    const lHandoff = seedAlertLock("handoff_stuck", "ord-transit");

    const cancelRes = await forceCancelPOST(
      makeReq("/api/v1/admin/orders/force-cancel", { orderId: "ord-transit", reason: "Customer cancel" }, "fc-1")
    );
    expect(cancelRes.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lReady.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lOff.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lHandoff.key]?.status).toBe("resolved");

    // Refund test: pending does not resolve, processed resolves
    mockCollections.orders["ord-ref"] = {
      userId: "u-1",
      merchantId: "m-1",
      status: "out_for_delivery",
      riderId: "rider-a",
      paymentId: "pay_ref_1",
      grandTotal: 100,
      capturedAmountPaise: 10000,
      capturedCurrency: "INR",
    };
    const rOff = seedAlertLock("rider_offline", "ord-ref");
    process.env.RAZORPAY_KEY_ID = "rzp_test";
    process.env.RAZORPAY_KEY_SECRET = "rzp_secret";
    const origFetch = global.fetch;

    try {
      global.fetch = vi.fn(async () => ({
        status: 200,
        text: async () =>
          JSON.stringify({
            id: "rfnd_1",
            payment_id: "pay_ref_1",
            status: "pending",
            amount: 10000,
            currency: "INR",
          }),
      })) as unknown as typeof fetch;

      const pendRes = await triggerRefundPOST(
        makeReq("/api/v1/admin/orders/trigger-refund", { orderId: "ord-ref" }, "ref-p")
      );
      expect(pendRes.status).toBe(202);
      expect(mockCollections.activeAlertLocks[rOff.key]?.status).toBe("active");

      global.fetch = vi.fn(async () => ({
        status: 200,
        text: async () =>
          JSON.stringify({
            id: "rfnd_1",
            payment_id: "pay_ref_1",
            status: "processed",
            amount: 10000,
            currency: "INR",
          }),
      })) as unknown as typeof fetch;

      const procRes = await triggerRefundPOST(
        makeReq("/api/v1/admin/orders/trigger-refund", { orderId: "ord-ref" }, "ref-ok")
      );
      expect(procRes.status).toBe(200);
      expect(mockCollections.activeAlertLocks[rOff.key]?.status).toBe("resolved");
    } finally {
      global.fetch = origFetch;
    }
  });

  it("override-status resolves transition-specific alerts only (ready preserves ready_unclaimed; out_for_delivery preserves rider_offline)", async () => {
    mockRequireSuperAdmin.mockResolvedValue({ uid: "admin-1", isSuperAdmin: true });
    const lReady = seedAlertLock("ready_unclaimed", "ord-transit");
    const lOff = seedAlertLock("rider_offline", "ord-transit");
    const lHandoff = seedAlertLock("handoff_stuck", "ord-transit");

    // Override out_for_delivery -> ready: clears rider_offline & handoff_stuck, keeps ready_unclaimed, and clears riderId
    const toReady = await overrideStatusPOST(
      makeReq("/api/v1/admin/orders/override-status", { orderId: "ord-transit", newStatus: "ready" }, "ov-1")
    );
    expect(toReady.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lOff.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lHandoff.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lReady.key]?.status).toBe("active");
    expect(mockCollections.orders["ord-transit"]?.riderId).toBeNull();

    // F-003 policy intentionally rejects riderless ready -> out_for_delivery (keeps alert locks untouched)
    const lOff2 = seedAlertLock("rider_offline", "ord-transit");
    const riderlessTransit = await overrideStatusPOST(
      makeReq("/api/v1/admin/orders/override-status", { orderId: "ord-transit", newStatus: "out_for_delivery" }, "ov-2a")
    );
    expect(riderlessTransit.status).toBe(400);
    expect((await riderlessTransit.json()).code).toBe("INVALID_STATUS_TRANSITION");
    expect(mockCollections.activeAlertLocks[lReady.key]?.status).toBe("active");
    expect(mockCollections.activeAlertLocks[lOff2.key]?.status).toBe("active");

    // Once a rider is assigned on the ready order, ready -> out_for_delivery clears ready_unclaimed ONLY
    mockCollections.orders["ord-transit"]!.riderId = "rider-a";
    const toTransit = await overrideStatusPOST(
      makeReq("/api/v1/admin/orders/override-status", { orderId: "ord-transit", newStatus: "out_for_delivery" }, "ov-2")
    );
    expect(toTransit.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lReady.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lOff2.key]?.status).toBe("active");
  });

  it("assign, self-claim, delivery complete (valid vs invalid PIN), handoff expired/cancel, status, and presence ONLINE behave accurately", async () => {
    // 1) Assign resolves ready_unclaimed only
    mockVerifyAuth.mockResolvedValue({ uid: "hotel-1", isHotelAdmin: true, merchantId: "m-1" });
    const lReady = seedAlertLock("ready_unclaimed", "ord-ready");
    const assignRes = await assignPOST(
      makeReq("/api/v1/dispatch/assign", { orderId: "ord-ready", riderUid: "rider-b" }, "as-1")
    );
    expect(assignRes.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lReady.key]?.status).toBe("resolved");

    // 2) Self-claim resolves ready_unclaimed
    mockCollections.orders["ord-ready-2"] = {
      userId: "u-1",
      merchantId: "m-1",
      status: "ready",
      riderId: null,
    };
    const lReady2 = seedAlertLock("ready_unclaimed", "ord-ready-2");
    mockVerifyAuth.mockResolvedValue({ uid: "rider-b", isRider: true, merchantId: "m-1" });
    const claimRes = await selfClaimPOST(
      makeReq("/api/v1/orders/ord-ready-2/delivery", { action: "ACCEPT_JOB" }, "cl-1"),
      { params: Promise.resolve({ id: "ord-ready-2" }) }
    );
    expect(claimRes.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lReady2.key]?.status).toBe("resolved");

    // 3) Invalid PIN does NOT resolve rider_offline; valid PIN DOES
    mockVerifyAuth.mockResolvedValue({ uid: "rider-a", isRider: true, merchantId: "m-1" });
    const lOffComplete = seedAlertLock("rider_offline", "ord-transit");
    const badPin = await completeDeliveryPOST(
      makeReq("/api/v1/orders/ord-transit/delivery/complete", { deliveryPin: "0000" }, "pin-bad"),
      { params: Promise.resolve({ id: "ord-transit" }) }
    );
    expect(badPin.status).toBe(400);
    expect(mockCollections.activeAlertLocks[lOffComplete.key]?.status).toBe("active");

    const okPin = await completeDeliveryPOST(
      makeReq("/api/v1/orders/ord-transit/delivery/complete", { deliveryPin: "4807" }, "pin-ok"),
      { params: Promise.resolve({ id: "ord-transit" }) }
    );
    expect(okPin.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lOffComplete.key]?.status).toBe("resolved");

    // 4) Handoff expired resolves handoff_stuck ONLY (preserves rider_offline)
    mockCollections.orders["ord-h"] = {
      userId: "u-1",
      merchantId: "m-1",
      status: "out_for_delivery",
      riderId: "rider-a",
      custodyState: "HANDOFF_PENDING",
      handoff: {
        status: "PENDING",
        fromRiderId: "rider-a",
        toRiderId: "rider-b",
        expiresAt: { _seconds: Math.floor(Date.now() / 1000) - 60 },
      },
    };
    const lHStuck = seedAlertLock("handoff_stuck", "ord-h");
    const lHOff = seedAlertLock("rider_offline", "ord-h");
    mockVerifyAuth.mockResolvedValue({ uid: "rider-b", isRider: true, merchantId: "m-1" });
    const expRes = await handoffConfirmPOST(
      makeReq("/api/v1/dispatch/handoff/confirm", { orderId: "ord-h", handoffCode: "1234" }, "he-1")
    );
    expect(expRes.status).toBe(409);
    expect(mockCollections.activeAlertLocks[lHStuck.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lHOff.key]?.status).toBe("active");

    // 5) Handoff cancel resolves handoff_stuck ONLY (preserves rider_offline)
    mockCollections.orders["ord-h"]!.custodyState = "HANDOFF_PENDING";
    (mockCollections.orders["ord-h"]!.handoff as Record<string, unknown>).status = "PENDING";
    const lHStuck2 = seedAlertLock("handoff_stuck", "ord-h");
    mockVerifyAuth.mockResolvedValue({ uid: "hotel-1", isHotelAdmin: true, merchantId: "m-1" });
    const canRes = await handoffCancelPOST(
      makeReq("/api/v1/dispatch/handoff/cancel", { orderId: "ord-h", reason: "Cancel test" }, "hc-1")
    );
    expect(canRes.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lHStuck2.key]?.status).toBe("resolved");
    expect(mockCollections.activeAlertLocks[lHOff.key]?.status).toBe("active");

    // 6) Driver presence ONLINE resolves rider_offline on active orders; OFFLINE does NOT
    mockCollections.riderStates["rider-a"]!.activeOrderIds = ["ord-h"];
    mockCollections.riderStates["rider-a"]!.activeOrderCount = 1;
    mockVerifyAuth.mockResolvedValue({ uid: "rider-a", isRider: true, merchantId: "m-1" });
    await presencePOST(makeReq("/api/v1/driver/presence", { status: "OFFLINE" }, "p-off"));
    expect(mockCollections.activeAlertLocks[lHOff.key]?.status).toBe("active");

    await presencePOST(makeReq("/api/v1/driver/presence", { status: "ONLINE" }, "p-on"));
    expect(mockCollections.activeAlertLocks[lHOff.key]?.status).toBe("resolved");

    // 7) Kitchen status preparing -> ready does NOT falsely resolve ready_unclaimed
    mockCollections.orders["ord-prep"] = {
      userId: "u-1",
      merchantId: "m-1",
      status: "preparing",
      riderId: null,
    };
    const lPrep = seedAlertLock("ready_unclaimed", "ord-prep");
    mockVerifyAuth.mockResolvedValue({ uid: "staff-1", isMerchantStaff: true, merchantId: "m-1" });
    const stRes = await statusPOST(
      makeReq("/api/v1/orders/ord-prep/status", { newStatus: "ready" }, "st-1"),
      { params: Promise.resolve({ id: "ord-prep" }) }
    );
    expect(stRes.status).toBe(200);
    expect(mockCollections.activeAlertLocks[lPrep.key]?.status).toBe("active");
  });
});
