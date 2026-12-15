import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();

type MockDocData = Record<string, unknown>;
let mockCollections: Record<string, Record<string, MockDocData | undefined>> = {};
let mockOrdersList: Array<{ id: string; data: MockDocData }> = [];
let mockTxUpdate = vi.fn();

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
  },
  getFirestore: () => ({
    collection: (colName: string) => ({
      doc: (docId: string) => ({
        __col: colName,
        id: docId,
        get: async () => {
          const data = mockCollections[colName]?.[docId];
          return {
            exists: Boolean(data),
            id: docId,
            data: () => data,
          };
        },
      }),
      where: (field: string, op: string, val: unknown) => {
        const filters = [{ field, op, val }];
        const queryObj = {
          where: (f2: string, op2: string, val2: unknown) => {
            filters.push({ field: f2, op: op2, val: val2 });
            return queryObj;
          },
          limit: () => queryObj,
          get: async () => {
            const matched = mockOrdersList.filter((entry) =>
              filters.every((f) => f.op === "==" && entry.data[f.field] === f.val)
            );
            return {
              empty: matched.length === 0,
              docs: matched.map((m) => ({ id: m.id, data: () => m.data })),
            };
          },
        };
        return queryObj;
      },
    }),
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        get: async (ref: { __col: string; id: string }) => {
          const data = mockCollections[ref.__col]?.[ref.id];
          return {
            exists: Boolean(data),
            id: ref.id,
            data: () => data,
          };
        },
        update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
          mockTxUpdate(ref.__col, ref.id, payload);
          if (mockCollections[ref.__col]?.[ref.id]) {
            mockCollections[ref.__col][ref.id] = {
              ...mockCollections[ref.__col][ref.id],
              ...payload,
            };
          }
        },
      };
      return callback(tx);
    },
  }),
}));

import { POST } from "../route";

function makeHeartbeatRequest(body?: Record<string, unknown>) {
  return new NextRequest("http://localhost:3000/api/v1/driver/heartbeat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe("POST /api/v1/driver/heartbeat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
    mockCollections = {
      dispatchConfig: {
        global: {
          heartbeatIntervalSeconds: 60,
          offlineThresholdSeconds: 150,
          staleThresholdSeconds: 30,
        },
      },
      merchants: {
        "demo-merchant-1": { dispatchGroupId: null },
      },
      riderStates: {},
    };
    mockOrdersList = [];
    mockTxUpdate = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes lastHeartbeatAt with server timestamp for an ONLINE rider and ignores client timestamps", async () => {
    const nowMs = Date.now();
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.riderStates["rider-1"] = {
      riderUid: "rider-1",
      primaryMerchantId: "demo-merchant-1",
      dispatchGroupId: null,
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: new Date(nowMs - 60_000).toISOString(),
    };

    const res = await POST(
      makeHeartbeatRequest({ lastHeartbeatAt: "1999-01-01T00:00:00.000Z" })
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.deduplicated).toBe(false);
    expect(json.presence.presenceState).toBe("ONLINE");
    expect(json.presence.lastHeartbeatAt).toBe("2026-12-15T12:00:00.000Z");
    expect(mockTxUpdate).toHaveBeenCalledTimes(1);
    expect(mockTxUpdate).toHaveBeenCalledWith("riderStates", "rider-1", {
      lastHeartbeatAt: "__SERVER_TIMESTAMP__",
      updatedAt: "__SERVER_TIMESTAMP__",
      updatedBy: "rider-1",
    });
  });

  it("returns successful connectivity confirmation without Firestore writes on rapid duplicate/tab-switch heartbeats", async () => {
    const nowMs = Date.now();
    const recentIso = new Date(nowMs - 10_000).toISOString();
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.riderStates["rider-1"] = {
      riderUid: "rider-1",
      primaryMerchantId: "demo-merchant-1",
      dispatchGroupId: null,
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: recentIso,
    };

    for (let i = 0; i < 3; i += 1) {
      const res = await POST(makeHeartbeatRequest({}));
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.deduplicated).toBe(true);
      expect(json.presence.presenceState).toBe("ONLINE");
      expect(json.presence.lastHeartbeatAt).toBe(recentIso);
    }

    expect(mockTxUpdate).not.toHaveBeenCalled();
  });

  it("ignores client-supplied recovering: true and prevents forced writes within deduplication window", async () => {
    const nowMs = Date.now();
    const recentIso = new Date(nowMs - 5_000).toISOString();
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.riderStates["rider-1"] = {
      riderUid: "rider-1",
      primaryMerchantId: "demo-merchant-1",
      dispatchGroupId: null,
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: recentIso,
    };

    const res1 = await POST(makeHeartbeatRequest({ recovering: true }));
    const res2 = await POST(makeHeartbeatRequest({ recovering: true }));
    const json1 = await res1.json();
    const json2 = await res2.json();

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(json1.deduplicated).toBe(true);
    expect(json2.deduplicated).toBe(true);
    expect(json1.presence.presenceState).toBe("ONLINE");
    expect(mockTxUpdate).not.toHaveBeenCalled();
  });

  it("updates state correctly on legitimate overdue/stale reconnect without needing a client bypass flag", async () => {
    const nowMs = Date.now();
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    // 115 seconds old => STALE (> 90s)
    mockCollections.riderStates["rider-1"] = {
      riderUid: "rider-1",
      primaryMerchantId: "demo-merchant-1",
      dispatchGroupId: null,
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: new Date(nowMs - 115_000).toISOString(),
    };

    const res = await POST(makeHeartbeatRequest({}));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.deduplicated).toBe(false);
    expect(json.presence.presenceState).toBe("ONLINE");
    expect(json.presence.lastHeartbeatAt).toBe("2026-12-15T12:00:00.000Z");
    expect(mockTxUpdate).toHaveBeenCalledTimes(1);
  });

  it("rejects heartbeats when rider is OFFLINE even if recovering: true is supplied", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockCollections.riderStates["rider-1"] = {
      riderUid: "rider-1",
      primaryMerchantId: "demo-merchant-1",
      dispatchGroupId: null,
      availabilityStatus: "OFFLINE",
      lastHeartbeatAt: null,
    };

    const res = await POST(makeHeartbeatRequest({ recovering: true }));
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("RIDER_OFFLINE");
    expect(mockTxUpdate).not.toHaveBeenCalled();
  });

  it("rejects invalid auth, non-riders, and cross-rider heartbeats", async () => {
    const { AuthError } = await import("@/lib/api/verifyAuth");
    mockVerifyAuth.mockRejectedValueOnce(new AuthError("Missing Authorization header", 401));
    expect((await POST(makeHeartbeatRequest())).status).toBe(401);

    mockVerifyAuth.mockResolvedValueOnce({
      uid: "customer-1",
      isRider: false,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    expect((await POST(makeHeartbeatRequest())).status).toBe(403);

    mockVerifyAuth.mockResolvedValueOnce({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    expect((await POST(makeHeartbeatRequest({ riderUid: "rider-other" }))).status).toBe(403);
    expect(mockTxUpdate).not.toHaveBeenCalled();
  });
});
