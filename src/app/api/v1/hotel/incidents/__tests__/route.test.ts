import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockGetQueryDocs = vi.fn();
const mockUpdateDoc = vi.fn();
let mockIncidentDocs: Record<string, Record<string, unknown> | undefined> = {};

vi.mock("@/lib/api/verifyAuth", () => ({
  verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  Timestamp: {
    now: () => ({ _seconds: 1700000000, _nanoseconds: 0 }),
  },
  getFirestore: () => ({
    collection: () => ({
      where: () => ({
        orderBy: () => ({
          limit: () => ({
            get: () => mockGetQueryDocs(),
          }),
        }),
      }),
      doc: (id: string) => ({
        get: async () => ({
          exists: Boolean(mockIncidentDocs[id]),
          data: () => mockIncidentDocs[id],
        }),
        update: (payload: Record<string, unknown>) => mockUpdateDoc(id, payload),
      }),
    }),
  }),
}));

import { GET, PATCH } from "../route";

function makeGetRequest(merchantId = "demo-merchant-1") {
  return new NextRequest(
    `http://localhost:3000/api/v1/hotel/incidents?merchantId=${merchantId}`,
    {
      method: "GET",
      headers: { Authorization: "Bearer test-token" },
    }
  );
}

function makePatchRequest(body: Record<string, unknown>) {
  return new NextRequest("http://localhost:3000/api/v1/hotel/incidents", {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    },
    body: JSON.stringify(body),
  });
}

describe("SEC-001: /api/v1/hotel/incidents fail-closed merchant authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIncidentDocs = {
      "inc-1": { merchantId: "demo-merchant-1", status: "open" },
    };
    mockGetQueryDocs.mockResolvedValue({
      docs: [{ id: "inc-1", data: () => ({ merchantId: "demo-merchant-1", status: "open" }) }],
    });
    mockUpdateDoc.mockResolvedValue(undefined);
  });

  describe("GET", () => {
    it("returns 403 when non-Super-Admin has missing merchantId", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "hotel-no-merchant",
        isHotelAdmin: true,
        isMerchantStaff: false,
        isSuperAdmin: false,
        merchantId: undefined,
      });

      const res = await GET(makeGetRequest("demo-merchant-1"));
      expect(res.status).toBe(403);
      expect(mockGetQueryDocs).not.toHaveBeenCalled();
    });

    it("returns 403 when non-Super-Admin merchantId mismatches requested merchantId", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "hotel-other",
        isHotelAdmin: true,
        isMerchantStaff: false,
        isSuperAdmin: false,
        merchantId: "other-merchant-2",
      });

      const res = await GET(makeGetRequest("demo-merchant-1"));
      expect(res.status).toBe(403);
      expect(mockGetQueryDocs).not.toHaveBeenCalled();
    });

    it("returns 200 when hotel_admin merchantId matches requested merchantId", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "hotel-1",
        isHotelAdmin: true,
        isMerchantStaff: false,
        isSuperAdmin: false,
        merchantId: "demo-merchant-1",
      });

      const res = await GET(makeGetRequest("demo-merchant-1"));
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.incidents).toHaveLength(1);
    });

    it("preserves Super Admin access without merchantId", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "super-1",
        isHotelAdmin: false,
        isMerchantStaff: false,
        isSuperAdmin: true,
        merchantId: undefined,
      });

      const res = await GET(makeGetRequest("demo-merchant-1"));
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
    });
  });

  describe("PATCH", () => {
    it("returns 403 when non-Super-Admin has missing merchantId", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "staff-no-merchant",
        isHotelAdmin: false,
        isMerchantStaff: true,
        isSuperAdmin: false,
        merchantId: undefined,
      });

      const res = await PATCH(makePatchRequest({ incidentId: "inc-1", status: "acknowledged" }));
      expect(res.status).toBe(403);
      expect(mockUpdateDoc).not.toHaveBeenCalled();
    });

    it("returns 403 when non-Super-Admin merchantId mismatches incident merchantId", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "hotel-other",
        isHotelAdmin: true,
        isMerchantStaff: false,
        isSuperAdmin: false,
        merchantId: "other-merchant-2",
      });

      const res = await PATCH(makePatchRequest({ incidentId: "inc-1", status: "acknowledged" }));
      expect(res.status).toBe(403);
      expect(mockUpdateDoc).not.toHaveBeenCalled();
    });

    it("returns 200 and updates incident when hotel_admin merchantId matches", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "hotel-1",
        isHotelAdmin: true,
        isMerchantStaff: false,
        isSuperAdmin: false,
        merchantId: "demo-merchant-1",
      });

      const res = await PATCH(makePatchRequest({ incidentId: "inc-1", status: "acknowledged" }));
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    });

    it("preserves Super Admin PATCH access without merchantId", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "super-1",
        isHotelAdmin: false,
        isMerchantStaff: false,
        isSuperAdmin: true,
        merchantId: undefined,
      });

      const res = await PATCH(makePatchRequest({ incidentId: "inc-1", status: "resolved" }));
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    });
  });
});
