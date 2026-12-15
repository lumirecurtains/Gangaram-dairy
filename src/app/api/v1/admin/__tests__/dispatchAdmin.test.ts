import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSuperAdmin = vi.fn();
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
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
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

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object") {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

function makePaginatedQuery(
  colName: string,
  filters: Array<[string, unknown]>,
  limitCount?: number,
  cursorId?: string,
  orderField?: string
) {
  return {
    __col: colName,
    filters,
    where: (f: string, _op: string, v: unknown) =>
      makePaginatedQuery(colName, [...filters, [f, v]], limitCount, cursorId, orderField),
    orderBy: (f: string) => makePaginatedQuery(colName, filters, limitCount, cursorId, f),
    limit: (n: number) => makePaginatedQuery(colName, filters, n, cursorId, orderField),
    startAfter: (docSnap: { id: string }) =>
      makePaginatedQuery(colName, filters, limitCount, docSnap.id, orderField),
    get: async () => {
      const map = mockCollections[colName] ?? {};
      let entries = Object.entries(map).filter(
        ([, d]) => d && filters.every(([f, v]) => getNestedValue(d, f) === v)
      );
      if (orderField) {
        entries.sort((a, b) => Number(a[1]?.[orderField] ?? 0) - Number(b[1]?.[orderField] ?? 0));
      }
      if (cursorId) {
        const idx = entries.findIndex(([id]) => id === cursorId);
        entries = idx >= 0 ? entries.slice(idx + 1) : entries;
      }
      if (typeof limitCount === "number") {
        entries = entries.slice(0, limitCount);
      }
      const docs = entries.map(([id, d]) => ({
        id,
        ref: { __col: colName, id },
        data: () => cloneDeep(d!),
      }));
      return { empty: docs.length === 0, docs };
    },
  };
}

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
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
      where: (f: string, _op: string, v: unknown) => makePaginatedQuery(colName, [[f, v]]),
      limit: (n: number) => makePaginatedQuery(colName, [], n),
    }),
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
          ops.push(() => {
            mockCollections[ref.__col] ??= {};
            const existing = mockCollections[ref.__col][ref.id];
            if (existing) {
              mockCollections[ref.__col][ref.id] = { ...existing, ...cloneDeep(payload) };
            }
          });
        },
        commit: async () => {
          for (const op of ops) op();
        },
      };
    },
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
              mockCollections[ref.__col][ref.id] = { ...existing, ...cloneDeep(payload) };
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
            mockCollections[ref.__col][ref.id] = { ...cloneDeep(prev), ...cloneDeep(payload) };
          });
        },
      };
      const res = await callback(tx);
      for (const fn of staged) fn();
      return res;
    },
  }),
}));

import { POST as dispatchGroupPOST } from "../dispatch-groups/route";
import { POST as reconcilePOST } from "../dispatch/reconcile-capacity/route";

describe("Admin Dispatch Groups (>100 pagination) & Capacity Reconciliation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    autoIdCounter = 0;
    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    mockCollections = {
      merchants: {
        "merchant-a": { dispatchGroupId: "zone-old", onboardingStatus: "active" },
      },
      dispatchGroups: {
        "zone-old": { groupId: "zone-old", name: "Old Zone", merchantIds: ["merchant-a"] },
      },
      riderStates: {
        "rider-1": {
          primaryMerchantId: "merchant-a",
          dispatchGroupId: "zone-old",
          activeOrderIds: ["stale-ghost", "ord-live"],
          activeOrderCount: 2,
        },
      },
      orders: {
        "ord-live": {
          merchantId: "merchant-a",
          dispatchGroupId: "zone-old",
          status: "out_for_delivery",
          riderId: "rider-1",
          createdAt: 1,
        },
        "ord-handoff": {
          merchantId: "merchant-b",
          dispatchGroupId: "zone-new",
          status: "out_for_delivery",
          riderId: "rider-other",
          handoff: {
            status: "PENDING",
            fromRiderId: "rider-other",
            toRiderId: "rider-1",
          },
          createdAt: 2,
        },
      },
      dispatchEvents: {},
    };

    // Seed 135 unassigned ready orders (>100 pagination test)
    for (let i = 1; i <= 135; i += 1) {
      mockCollections.orders[`ready-${String(i).padStart(3, "0")}`] = {
        merchantId: "merchant-a",
        dispatchGroupId: "zone-old",
        status: "ready",
        riderId: null,
        createdAt: 100 + i,
      };
    }
  });

  it("paginates across all >100 ready orders without cap while preserving out_for_delivery assignments", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/admin/dispatch-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token" },
      body: JSON.stringify({
        merchantId: "merchant-a",
        dispatchGroupId: "zone-new",
        groupName: "West Zone",
      }),
    });

    const res = await dispatchGroupPOST(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.dispatchGroupId).toBe("zone-new");
    expect(json.ridersUpdated).toBe(1);
    expect(json.refreshedReadyOrders).toBe(135);
    expect(mockCollections.merchants["merchant-a"]?.dispatchGroupId).toBe("zone-new");
    expect(mockCollections.orders["ready-135"]?.dispatchGroupId).toBe("zone-new");
    // In-flight out_for_delivery order preserves original group snapshot and rider assignment
    expect(mockCollections.orders["ord-live"]?.dispatchGroupId).toBe("zone-old");
    expect(mockCollections.orders["ord-live"]?.riderId).toBe("rider-1");
  });

  it("reconcile-capacity repairs drift against direct out_for_delivery AND inbound HANDOFF_PENDING orders", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/admin/dispatch/reconcile-capacity", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token" },
      body: JSON.stringify({ riderUid: "rider-1" }),
    });

    const res = await reconcilePOST(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.repairedCount).toBe(1);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderIds).toEqual([
      "ord-live",
      "ord-handoff",
    ]);
    expect(mockCollections.riderStates["rider-1"]?.activeOrderCount).toBe(2);
    expect(Object.keys(mockCollections.dispatchEvents).length).toBe(1);
  });
});
