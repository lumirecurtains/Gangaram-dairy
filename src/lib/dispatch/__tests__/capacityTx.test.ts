import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  DispatchClaimError,
  assertRiderEligibleForClaim,
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
  writeReservedRiderSlotTx,
} from "../capacityTx";

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
  },
}));

describe("capacityTx helpers — seeding, presence, and capacity enforcement", () => {
  let mockDocs: Record<string, Record<string, Record<string, unknown> | undefined>>;
  let mockActiveOrders: Array<{ id: string; data: Record<string, unknown> }>;
  let txSetSpy: ReturnType<
    typeof vi.fn<
      (
        col: string,
        id: string,
        payload: Record<string, unknown>,
        options?: { merge?: boolean }
      ) => void
    >
  >;

  function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
    return path.split(".").reduce<unknown>((acc, key) => {
      if (acc && typeof acc === "object") {
        return (acc as Record<string, unknown>)[key];
      }
      return undefined;
    }, obj);
  }

  function makeQuery(col: string, filters: Array<[string, unknown]>) {
    return {
      __col: col,
      filters,
      where: (field: string, _op: string, value: unknown) =>
        makeQuery(col, [...filters, [field, value]]),
    };
  }

  function makeDb() {
    let autoSeq = 0;
    return {
      collection: (col: string) => ({
        doc: (id?: string) => ({ __col: col, id: id ?? `auto_${++autoSeq}` }),
        where: (f1: string, _op1: string, v1: unknown) => makeQuery(col, [[f1, v1]]),
      }),
    };
  }

  function makeTx() {
    return {
      get: async (target: { __col: string; id?: string; filters?: Array<[string, unknown]> }) => {
        if (target.id) {
          const d = mockDocs[target.__col]?.[target.id];
          return { exists: Boolean(d), id: target.id, data: () => d };
        }
        const matched = mockActiveOrders.filter((o) =>
          (target.filters ?? []).every(([f, v]) => getNestedValue(o.data, f) === v)
        );
        return {
          empty: matched.length === 0,
          docs: matched.map((m) => ({ id: m.id, data: () => m.data })),
        };
      },
      set: (
        ref: { __col: string; id: string },
        payload: Record<string, unknown>,
        options?: { merge?: boolean }
      ) => {
        txSetSpy(ref.__col, ref.id, payload, options);
        mockDocs[ref.__col] ??= {};
        const prev = options?.merge ? mockDocs[ref.__col][ref.id] ?? {} : {};
        mockDocs[ref.__col][ref.id] = { ...prev, ...payload };
      },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    txSetSpy = vi.fn();
    mockDocs = {
      dispatchConfig: {
        global: {
          heartbeatIntervalSeconds: 60,
          offlineThresholdSeconds: 150,
          staleThresholdSeconds: 30,
          maxActiveOrders: 3,
        },
      },
      riderStates: {},
    };
    mockActiveOrders = [];
  });

  it("seeds pre-existing active out_for_delivery orders when riderStates lacks activeOrderIds", async () => {
    mockDocs.riderStates["rider-1"] = {
      riderUid: "rider-1",
      primaryMerchantId: "m1",
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: new Date("2026-12-15T12:00:00.000Z").toISOString(),
    };
    mockActiveOrders = [
      { id: "legacy-1", data: { riderId: "rider-1", status: "out_for_delivery" } },
      { id: "legacy-2", data: { riderId: "rider-1", status: "out_for_delivery" } },
      { id: "done-1", data: { riderId: "rider-1", status: "delivered" } },
    ];

    const db = makeDb() as unknown as Parameters<typeof readRiderCapacitySnapshotTx>[1];
    const tx = makeTx() as unknown as Parameters<typeof readRiderCapacitySnapshotTx>[0];
    const snap = await readRiderCapacitySnapshotTx(tx, db, "rider-1", "m1");

    expect(snap.wasSeeded).toBe(true);
    expect(snap.currentOrderIds).toEqual(["legacy-1", "legacy-2"]);
    expect(snap.effectiveMaxActiveOrders).toBe(3);

    const reserved = writeReservedRiderSlotTx(tx, db, {
      riderUid: "rider-1",
      currentOrderIds: snap.currentOrderIds,
      orderId: "order-3",
      wasSeeded: snap.wasSeeded,
      actorUid: "rider-1",
    });

    expect(reserved).toEqual({
      activeOrderIds: ["legacy-1", "legacy-2", "order-3"],
      activeOrderCount: 3,
    });
    expect(mockDocs.riderStates["rider-1"]?.capacitySeededAt).toBe("__SERVER_TIMESTAMP__");
  });

  it("blocks claims when lowered cap puts active orders over limit without disturbing existing load", () => {
    const nowMs = Date.parse("2026-12-15T12:00:30.000Z");

    expect(() =>
      assertRiderEligibleForClaim({
        snapshot: {
          riderExists: true,
          riderData: {
            availabilityStatus: "ONLINE",
            lastHeartbeatAt: new Date(nowMs - 10_000).toISOString(),
            maxActiveOrdersOverride: 2,
          },
          presenceConfig: {
            heartbeatIntervalSeconds: 60,
            offlineThresholdSeconds: 150,
            staleThresholdSeconds: 30,
          },
          effectiveMaxActiveOrders: 2,
          currentOrderIds: ["o1", "o2", "o3"],
          wasSeeded: false,
        },
        orderId: "o4",
        nowMs,
      })
    ).toThrow(DispatchClaimError);
  });

  it("releases a completed order idempotently and never drops count negative", () => {
    const db = makeDb() as unknown as Parameters<typeof writeReleasedRiderSlotTx>[1];
    const tx = makeTx() as unknown as Parameters<typeof writeReleasedRiderSlotTx>[0];

    const res = writeReleasedRiderSlotTx(tx, db, {
      riderUid: "rider-1",
      riderExists: true,
      currentOrderIds: ["o1", "o2"],
      orderId: "o1",
      wasSeeded: false,
      actorUid: "rider-1",
    });

    expect(res).toEqual({ activeOrderIds: ["o2"], activeOrderCount: 1 });
    expect(mockDocs.riderStates["rider-1"]?.activeOrderCount).toBe(1);

    const noopMissing = writeReleasedRiderSlotTx(tx, db, {
      riderUid: "missing",
      riderExists: false,
      currentOrderIds: [],
      orderId: "o1",
      wasSeeded: false,
      actorUid: "admin-1",
    });
    expect(noopMissing).toBeNull();
  });
});
