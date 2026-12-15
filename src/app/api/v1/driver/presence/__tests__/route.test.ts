import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();

type MockDocData = Record<string, unknown>;
let mockCollections: Record<string, Record<string, MockDocData | undefined>> = {};
let mockOrdersList: Array<{ id: string; data: MockDocData }> = [];
let mockTxSet = vi.fn();
let mockOrderUpdateSpy = vi.fn();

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

function buildQuery(colName: string, filters: Array<{ field: string; op: string; val: unknown }>) {
  const obj = {
    where: (field: string, op: string, val: unknown) =>
      buildQuery(colName, [...filters, { field, op, val }]),
    limit: () => obj,
    get: async () => {
      if (colName === "orders") {
        const matched = mockOrdersList.filter((entry) =>
          filters.every((f) => f.op === "==" && entry.data[f.field] === f.val)
        );
        return {
          empty: matched.length === 0,
          docs: matched.map((m) => ({ id: m.id, data: () => m.data })),
        };
      }
      const docsMap = mockCollections[colName] ?? {};
      const matched = Object.entries(docsMap)
        .filter(([, data]) => data && filters.every((f) => f.op === "==" && data[f.field] === f.val))
        .map(([id, data]) => ({ id, data: () => data! }));
      return {
        empty: matched.length === 0,
        docs: matched,
      };
    },
  };
  return obj;
}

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
        update: (...args: unknown[]) => {
          if (colName === "orders") mockOrderUpdateSpy(docId, ...args);
        },
      }),
      where: (field: string, op: string, val: unknown) =>
        buildQuery(colName, [{ field, op, val }]),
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
        set: (
          ref: { __col: string; id: string },
          payload: Record<string, unknown>,
          options?: { merge?: boolean }
        ) => {
          mockTxSet(ref.__col, ref.id, payload, options);
          mockCollections[ref.__col] ??= {};
          const prev = options?.merge ? mockCollections[ref.__col][ref.id] ?? {} : {};
          mockCollections[ref.__col][ref.id] = { ...prev, ...payload };
        },
      };
      return callback(tx);
    },
  }),
}));

import { GET, POST } from "../route";

function makeGetRequest(queryString = "") {
  return new NextRequest(
    `http://localhost:3000/api/v1/driver/presence${queryString}`,
    {
      method: "GET",
      headers: { Authorization: "Bearer test-token" },
    }
  );
}

function makePostRequest(body: Record<string, unknown>) {
  return new NextRequest("http://localhost:3000/api/v1/driver/presence", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    },
    body: JSON.stringify(body),
  });
}

describe("GET & POST /api/v1/driver/presence", () => {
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
        "other-merchant-2": { dispatchGroupId: null },
      },
      riderStates: {},
    };
    mockOrdersList = [];
    mockTxSet = vi.fn();
    mockOrderUpdateSpy = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("1. allows rider to go ONLINE with server timestamps and ignores client timestamps", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      isHotelAdmin: false,
      isMerchantStaff: false,
      isSupportAgent: false,
      merchantId: "demo-merchant-1",
    });

    const res = await POST(
      makePostRequest({
        status: "ONLINE",
        lastHeartbeatAt: "1999-01-01T00:00:00.000Z",
        updatedAt: 123,
      })
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.presence.availabilityStatus).toBe("ONLINE");
    expect(json.presence.presenceState).toBe("ONLINE");
    expect(json.presence.dispatchGroupId).toBeNull();
    expect(json.presence.lastHeartbeatAt).toBe("2026-12-15T12:00:00.000Z");
    expect(mockTxSet).toHaveBeenCalledTimes(1);
    const [, docId, written] = mockTxSet.mock.calls[0];
    expect(docId).toBe("rider-1");
    expect(written.lastHeartbeatAt).toBe("__SERVER_TIMESTAMP__");
    expect(written.lastOnlineAt).toBe("__SERVER_TIMESTAMP__");
    expect(written.updatedAt).toBe("__SERVER_TIMESTAMP__");
    expect(mockOrderUpdateSpy).not.toHaveBeenCalled();
  });

  it("2. allows rider to go OFFLINE cleanly", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      isHotelAdmin: false,
      isMerchantStaff: false,
      isSupportAgent: false,
      merchantId: "demo-merchant-1",
    });

    const res = await POST(makePostRequest({ status: "OFFLINE" }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.presence.availabilityStatus).toBe("OFFLINE");
    expect(json.presence.presenceState).toBe("OFFLINE");
    expect(json.presence.hasActiveDeliveries).toBe(false);
  });

  it("3. preserves active deliveries and returns OFFLINE_WITH_ACTIVE_ORDERS when going offline with active deliveries", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      isHotelAdmin: false,
      isMerchantStaff: false,
      isSupportAgent: false,
      merchantId: "demo-merchant-1",
    });
    mockOrdersList = [
      {
        id: "order-active-1",
        data: {
          riderId: "rider-1",
          status: "out_for_delivery",
          merchantId: "demo-merchant-1",
        },
      },
    ];

    const res = await POST(makePostRequest({ status: "OFFLINE" }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.presence.availabilityStatus).toBe("OFFLINE");
    expect(json.presence.hasActiveDeliveries).toBe(true);
    expect(json.presence.presenceState).toBe("OFFLINE_WITH_ACTIVE_ORDERS");
    expect(mockOrdersList[0].data.riderId).toBe("rider-1");
    expect(mockOrdersList[0].data.status).toBe("out_for_delivery");
    expect(mockOrderUpdateSpy).not.toHaveBeenCalled();
  });

  it("4. rejects invalid or missing authentication with HTTP 401", async () => {
    const { AuthError } = await import("@/lib/api/verifyAuth");
    mockVerifyAuth.mockRejectedValue(new AuthError("Missing or invalid Authorization header", 401));

    const getRes = await GET(makeGetRequest());
    const postRes = await POST(makePostRequest({ status: "ONLINE" }));

    expect(getRes.status).toBe(401);
    expect(postRes.status).toBe(401);
    expect(mockTxSet).not.toHaveBeenCalled();
  });

  it("5. denies rider trying to modify or read another rider's state", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      isHotelAdmin: false,
      isMerchantStaff: false,
      isSupportAgent: false,
      merchantId: "demo-merchant-1",
    });

    const postRes = await POST(
      makePostRequest({ status: "ONLINE", riderUid: "rider-2" })
    );
    const getRes = await GET(makeGetRequest("?riderUid=rider-2"));

    expect(postRes.status).toBe(403);
    expect(getRes.status).toBe(403);
    expect(mockTxSet).not.toHaveBeenCalled();
  });

  it("6. denies unauthorized cross-merchant presence reads and returns sanitized own-merchant DTOs", async () => {
    const nowMs = Date.now();
    mockCollections.riderStates = {
      "rider-stale": {
        riderUid: "rider-stale",
        primaryMerchantId: "demo-merchant-1",
        dispatchGroupId: null,
        availabilityStatus: "ONLINE",
        lastHeartbeatAt: new Date(nowMs - 100_000).toISOString(),
        phoneNumber: "+919000000002",
        activeOrderIds: ["secret-foreign-order"],
      },
      "rider-other-merchant": {
        riderUid: "rider-other-merchant",
        primaryMerchantId: "other-merchant-2",
        dispatchGroupId: null,
        availabilityStatus: "ONLINE",
        lastHeartbeatAt: new Date(nowMs - 5_000).toISOString(),
      },
    };

    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-1",
      isRider: false,
      isSuperAdmin: false,
      isHotelAdmin: true,
      isMerchantStaff: false,
      isSupportAgent: false,
      merchantId: "demo-merchant-1",
    });

    const deniedRes = await GET(makeGetRequest("?merchantId=other-merchant-2"));
    expect(deniedRes.status).toBe(403);

    const allowedRes = await GET(makeGetRequest("?merchantId=demo-merchant-1"));
    const json = await allowedRes.json();

    expect(allowedRes.status).toBe(200);
    expect(json.riders).toHaveLength(1);
    expect(json.riders[0]).toEqual({
      riderUid: "rider-stale",
      primaryMerchantId: "demo-merchant-1",
      dispatchGroupId: null,
      availabilityStatus: "ONLINE",
      presenceState: "STALE",
      lastHeartbeatAt: new Date(nowMs - 100_000).toISOString(),
      hasActiveDeliveries: false,
    });
    expect(json.riders[0].phoneNumber).toBeUndefined();
    expect(json.riders[0].activeOrderIds).toBeUndefined();
  });
});
