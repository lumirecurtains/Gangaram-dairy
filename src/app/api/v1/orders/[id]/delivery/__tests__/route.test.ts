import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// --- Mocks ---
const mockVerifyAuth = vi.fn();
const mockCreateNotification = vi.fn();

type MockDocData = Record<string, unknown>;
let mockOrderDocs: Record<string, MockDocData | undefined> = {};
let mockTransactionUpdate = vi.fn<(docId: string, payload: Record<string, unknown>) => void>();
let mockRunTransaction = vi.fn<(callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>>();

vi.mock("@/lib/api/verifyAuth", () => ({
  verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
}));

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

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
      }),
    }),
    runTransaction: (callback: (tx: unknown) => Promise<unknown>) => mockRunTransaction(callback),
  }),
}));

import { POST } from "../route";

function makeRequest(body: Record<string, unknown>) {
  return new NextRequest("http://localhost:3000/api/v1/orders/order-1/delivery", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    },
    body: JSON.stringify(body),
  });
}

function makeParams(id = "order-1") {
  return { params: Promise.resolve({ id }) };
}

describe("POST /api/v1/orders/[id]/delivery — ACCEPT_JOB merchant scope & concurrency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOrderDocs = {};
    mockTransactionUpdate = vi.fn();
    mockRunTransaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        get: async (ref: { id: string }) => {
          const data = mockOrderDocs[ref.id];
          return {
            exists: Boolean(data),
            data: () => data,
          };
        },
        update: (ref: { id: string }, payload: Record<string, unknown>) => {
          mockTransactionUpdate(ref.id, payload);
          if (mockOrderDocs[ref.id]) {
            mockOrderDocs[ref.id] = { ...mockOrderDocs[ref.id], ...payload };
          }
        },
      };
      return callback(tx);
    });
  });

  it("allows same-merchant rider to accept an unclaimed ready order", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockOrderDocs["order-1"] = {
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
    });
    expect(mockTransactionUpdate).toHaveBeenCalledTimes(1);
    expect(mockTransactionUpdate).toHaveBeenCalledWith("order-1", {
      riderId: "rider-1",
      status: "out_for_delivery",
      updatedAt: "__SERVER_TIMESTAMP__",
    });
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
  });

  it("denies cross-merchant rider with HTTP 403 and performs no write", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockOrderDocs["order-1"] = {
      merchantId: "other-merchant-2",
      status: "ready",
      riderId: null,
      userId: "customer-1",
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toContain("Forbidden");
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("denies rider with missing merchantId claim with HTTP 403", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: undefined,
    });
    mockOrderDocs["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(403);
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("denies rider with empty/whitespace merchantId claim with HTTP 403", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "   ",
    });
    mockOrderDocs["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(403);
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("denies acceptance when order document is missing merchantId with HTTP 403", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockOrderDocs["order-1"] = {
      status: "ready",
      riderId: null,
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(403);
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("denies acceptance when order document has empty merchantId with HTTP 403", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockOrderDocs["order-1"] = {
      merchantId: "",
      status: "ready",
      riderId: null,
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(403);
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("returns HTTP 200 noop without updating when already assigned to the same rider", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockOrderDocs["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: "rider-1",
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({
      status: "noop",
      orderId: "order-1",
      currentStatus: "ready",
      riderId: "rider-1",
    });
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("rejects already-assigned order with HTTP 409 and preserves concurrency guard", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockOrderDocs["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: "rider-other",
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(409);
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("rejects non-ready order with HTTP 400", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "rider-1",
      isRider: true,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });
    mockOrderDocs["order-1"] = {
      merchantId: "demo-merchant-1",
      status: "paid",
      riderId: null,
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(400);
    expect(mockTransactionUpdate).not.toHaveBeenCalled();
  });

  it("rejects non-rider user with HTTP 403 before starting transaction", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "customer-1",
      isRider: false,
      isSuperAdmin: false,
      merchantId: "demo-merchant-1",
    });

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    expect(res.status).toBe(403);
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it("preserves existing Super Admin behavior for ACCEPT_JOB", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "super-admin-1",
      isRider: false,
      isSuperAdmin: true,
      merchantId: undefined,
    });
    mockOrderDocs["order-1"] = {
      merchantId: "other-merchant-2",
      status: "ready",
      riderId: null,
      userId: "customer-1",
    };

    const res = await POST(makeRequest({ action: "ACCEPT_JOB" }), makeParams("order-1"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.currentStatus).toBe("out_for_delivery");
    expect(json.riderId).toBe("super-admin-1");
    expect(mockTransactionUpdate).toHaveBeenCalledTimes(1);
  });
});
