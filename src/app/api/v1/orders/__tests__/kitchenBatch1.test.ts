import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockCreateNotification = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockGetUser = vi.fn();
const mockSetCustomUserClaims = vi.fn();
const mockRevokeRefreshTokens = vi.fn();

type MockDocData = Record<string, unknown>;
let mockDocs: Record<string, MockDocData | undefined> = {};
let autoDocSeq = 0;

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function makeDocRef(fullPath: string) {
  const parts = fullPath.split("/");
  const id = parts[parts.length - 1];
  return {
    __path: fullPath,
    id,
    collection: (subCol: string) => makeCollectionRef(`${fullPath}/${subCol}`),
    get: async () => {
      const data = mockDocs[fullPath];
      return {
        exists: Boolean(data),
        id,
        data: () => (data ? cloneDeep(data) : undefined),
      };
    },
    set: async (payload: Record<string, unknown>, opts?: { merge?: boolean }) => {
      if (opts?.merge && mockDocs[fullPath]) {
        mockDocs[fullPath] = { ...mockDocs[fullPath], ...cloneDeep(payload) };
      } else {
        mockDocs[fullPath] = cloneDeep(payload);
      }
    },
    update: async (payload: Record<string, unknown>) => {
      mockDocs[fullPath] = { ...(mockDocs[fullPath] ?? {}), ...cloneDeep(payload) };
    },
  };
}

function makeQueryRef(colPath: string, filters: Array<[string, unknown]>) {
  return {
    __colPath: colPath,
    filters,
    where: (field: string, _op: string, value: unknown) =>
      makeQueryRef(colPath, [...filters, [field, value]]),
    limit: () => makeQueryRef(colPath, filters),
    get: async () => {
      const prefix = `${colPath}/`;
      const matched = Object.entries(mockDocs)
        .filter(([p, data]) => {
          if (!data || !p.startsWith(prefix)) return false;
          const rest = p.slice(prefix.length);
          if (rest.includes("/")) return false;
          return filters.every(([f, v]) => data[f] === v);
        })
        .map(([p, data]) => ({
          id: p.slice(prefix.length),
          data: () => cloneDeep(data!),
        }));
      return { empty: matched.length === 0, docs: matched };
    },
  };
}

function makeCollectionRef(colPath: string) {
  return {
    doc: (docId?: string) => makeDocRef(`${colPath}/${docId ?? `auto_${++autoDocSeq}`}`),
    where: (field: string, _op: string, value: unknown) =>
      makeQueryRef(colPath, [[field, value]]),
  };
}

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

vi.mock("@/lib/security/rateLimiter", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/auth", () => ({
  getAuth: () => ({
    getUser: (...args: unknown[]) => mockGetUser(...args),
    setCustomUserClaims: (...args: unknown[]) => mockSetCustomUserClaims(...args),
    revokeRefreshTokens: (...args: unknown[]) => mockRevokeRefreshTokens(...args),
  }),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TS__",
  },
  Timestamp: {
    now: () => ({
      _seconds: 1_700_000_000,
      _nanoseconds: 0,
      toMillis: () => 1_700_000_000_000,
    }),
    fromMillis: (ms: number) => ({
      _seconds: Math.floor(ms / 1000),
      _nanoseconds: 0,
      toMillis: () => ms,
    }),
  },
  getFirestore: () => ({
    collection: (colPath: string) => makeCollectionRef(colPath),
    doc: (fullPath: string) => makeDocRef(fullPath),
    runTransaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (target: { __path?: string; get: () => Promise<unknown> }) => target.get(),
        create: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockDocs[ref.__path] = cloneDeep(payload);
          });
        },
        set: (
          ref: { __path: string },
          payload: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) => {
          staged.push(() => {
            if (opts?.merge && mockDocs[ref.__path]) {
              mockDocs[ref.__path] = { ...mockDocs[ref.__path], ...cloneDeep(payload) };
            } else {
              mockDocs[ref.__path] = cloneDeep(payload);
            }
          });
        },
        update: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockDocs[ref.__path] = { ...(mockDocs[ref.__path] ?? {}), ...cloneDeep(payload) };
          });
        },
      };
      const result = await cb(tx);
      for (const apply of staged) apply();
      return result;
    },
  }),
}));

import { AuthError } from "@/lib/api/verifyAuth";
import { POST as statusPOST } from "../[id]/status/route";
import { POST as staffPOST } from "../../hotel/staff/route";
import { POST as createOrderPOST } from "../route";
import { GET as customerContactGET } from "../[id]/customer-contact/route";
import { POST as chefPOST } from "../[id]/chef/route";
import {
  computeChefWorkloads,
  sanitizeCustomerPhone,
} from "@/lib/kitchen/chefOwnership";
import { transitionOrderStatus } from "@/lib/api/kitchen";

function makeReq(
  url: string,
  method: "GET" | "POST",
  body?: unknown,
  headers?: Record<string, string>
) {
  return new NextRequest(url, {
    method,
    headers: {
      Authorization: "Bearer test-token",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(headers ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Kitchen Phase 1 — Batch 1 Regression Suite", () => {
  beforeEach(() => {
    mockDocs = {};
    autoDocSeq = 0;
    vi.clearAllMocks();
    mockCreateNotification.mockResolvedValue(undefined);
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockCheckRateLimit.mockResolvedValue({ allowed: true });
    mockSetCustomUserClaims.mockResolvedValue(undefined);
    mockRevokeRefreshTokens.mockResolvedValue(undefined);
  });

  // =========================================================================
  // A. STATUS AUTHORIZATION & INTEGRITY (KIT-001, KIT-002, KIT-003)
  // =========================================================================
  describe("A. Status Authorization & Transition Integrity", () => {
    beforeEach(() => {
      mockDocs["orders/ord-1"] = {
        merchantId: "m-1",
        status: "paid",
        userId: "cust-1",
      };
      mockDocs["orders/ord-unpaid"] = {
        merchantId: "m-1",
        status: "pending_payment",
        userId: "cust-1",
      };
      mockDocs["orders/ord-delivered"] = {
        merchantId: "m-1",
        status: "delivered",
        userId: "cust-1",
      };
    });

    it("allows same-merchant merchant_staff, hotel_admin, and super_admin for permitted transitions", async () => {
      // 1. merchant_staff: paid -> preparing
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "staff-1",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-1",
      });
      const r1 = await statusPOST(
        makeReq(
          "http://localhost/api/v1/orders/ord-1/status",
          "POST",
          { newStatus: "preparing", expectedCurrentStatus: "paid" },
          { "Idempotency-Key": "idem-status-1" }
        ),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(r1.status).toBe(200);
      expect(mockDocs["orders/ord-1"]?.status).toBe("preparing");
      expect(mockCreateNotification).toHaveBeenCalledTimes(1);
      expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);

      // 2. hotel_admin (KIT-003 fix): preparing -> ready
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "hotel-admin-1",
        isMerchantStaff: false,
        isHotelAdmin: true,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-1",
      });
      const r2 = await statusPOST(
        makeReq(
          "http://localhost/api/v1/orders/ord-1/status",
          "POST",
          { newStatus: "ready", expectedCurrentStatus: "preparing" },
          { "Idempotency-Key": "idem-status-2" }
        ),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(r2.status).toBe(200);
      expect(mockDocs["orders/ord-1"]?.status).toBe("ready");
      expect(mockCreateNotification).toHaveBeenCalledTimes(2);

      // 3. super_admin cross-merchant platform admin access
      mockDocs["orders/ord-m2"] = { merchantId: "m-2", status: "paid", userId: "cust-2" };
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "super-1",
        isMerchantStaff: false,
        isHotelAdmin: false,
        isSuperAdmin: true,
        isRider: false,
      });
      const r3 = await statusPOST(
        makeReq("http://localhost/api/v1/orders/ord-m2/status", "POST", { newStatus: "preparing" }),
        { params: Promise.resolve({ id: "ord-m2" }) }
      );
      expect(r3.status).toBe(200);
      expect(mockDocs["orders/ord-m2"]?.status).toBe("preparing");
    });

    it("rejects unauthorized roles and cross-merchant status updates with 403", async () => {
      // Customer
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "cust-1",
        isMerchantStaff: false,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
      });
      const rCust = await statusPOST(
        makeReq("http://localhost/api/v1/orders/ord-1/status", "POST", { newStatus: "preparing" }),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(rCust.status).toBe(403);

      // Cross-merchant hotel_admin
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "hotel-admin-m2",
        isMerchantStaff: false,
        isHotelAdmin: true,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-2",
      });
      const rCross = await statusPOST(
        makeReq("http://localhost/api/v1/orders/ord-1/status", "POST", { newStatus: "preparing" }),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(rCross.status).toBe(403);
      expect(mockDocs["orders/ord-1"]?.status).toBe("paid");
    });

    it("rejects illegal transitions, concurrent conflicts, and replays duplicates without duplicate side effects", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "staff-1",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-1",
      });

      // Unpaid -> preparing rejected
      const rUnpaid = await statusPOST(
        makeReq("http://localhost/api/v1/orders/ord-unpaid/status", "POST", { newStatus: "preparing" }),
        { params: Promise.resolve({ id: "ord-unpaid" }) }
      );
      expect(rUnpaid.status).toBe(400);

      // Delivered -> preparing rejected
      const rDelivered = await statusPOST(
        makeReq("http://localhost/api/v1/orders/ord-delivered/status", "POST", { newStatus: "preparing" }),
        { params: Promise.resolve({ id: "ord-delivered" }) }
      );
      expect(rDelivered.status).toBe(400);

      // Skip preparing (paid -> ready) rejected
      const rSkip = await statusPOST(
        makeReq("http://localhost/api/v1/orders/ord-1/status", "POST", { newStatus: "ready" }),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(rSkip.status).toBe(400);

      // Valid transition with Idempotency-Key
      const rOk = await statusPOST(
        makeReq(
          "http://localhost/api/v1/orders/ord-1/status",
          "POST",
          { newStatus: "preparing", expectedCurrentStatus: "paid" },
          { "Idempotency-Key": "dup-key-1" }
        ),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(rOk.status).toBe(200);
      expect(mockCreateNotification).toHaveBeenCalledTimes(1);

      // Replay with same Idempotency-Key produces zero duplicate notifications/audits
      const rDup = await statusPOST(
        makeReq(
          "http://localhost/api/v1/orders/ord-1/status",
          "POST",
          { newStatus: "preparing", expectedCurrentStatus: "paid" },
          { "Idempotency-Key": "dup-key-1" }
        ),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(rDup.status).toBe(200);
      expect(mockCreateNotification).toHaveBeenCalledTimes(1);
      expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);

      // Concurrent stale expectation (expects "paid", but now "preparing" while requesting "ready") -> 409
      const rConflict = await statusPOST(
        makeReq("http://localhost/api/v1/orders/ord-1/status", "POST", {
          newStatus: "ready",
          expectedCurrentStatus: "paid",
        }),
        { params: Promise.resolve({ id: "ord-1" }) }
      );
      expect(rConflict.status).toBe(409);
    });

    it("client helper transitionOrderStatus calls POST /api/v1/orders/[id]/status", async () => {
      const fakeFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ status: "updated", orderId: "ord-1", currentStatus: "preparing" }),
      });

      const res = await transitionOrderStatus({
        orderId: "ord-1",
        expectedCurrentStatus: "paid",
        newStatus: "preparing",
        idToken: "tok-123",
        idempotencyKey: "idem-k-1",
        fetchImpl: fakeFetch as unknown as typeof fetch,
      });

      expect(res.currentStatus).toBe("preparing");
      expect(fakeFetch).toHaveBeenCalledWith(
        "/api/v1/orders/ord-1/status",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            Authorization: "Bearer tok-123",
            "Idempotency-Key": "idem-k-1",
          }),
        })
      );
    });
  });

  // =========================================================================
  // B. STAFF ASSIGNMENT SECURITY (KIT-021)
  // =========================================================================
  describe("B. Staff Assignment Security (KIT-021)", () => {
    it("allows same-merchant assign_staff by authorized hotel_admin", async () => {
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "hotel-admin-a",
        isHotelAdmin: true,
        isSuperAdmin: false,
        merchantId: "merchant-a",
      });
      mockGetUser.mockResolvedValueOnce({ uid: "new-staff-1", customClaims: {} });

      const res = await staffPOST(
        makeReq("http://localhost/api/v1/hotel/staff", "POST", {
          targetUid: "new-staff-1",
          action: "assign_staff",
          merchantId: "merchant-a",
        })
      );
      expect(res.status).toBe(200);
      expect(mockSetCustomUserClaims).toHaveBeenCalledWith("new-staff-1", {
        merchant_staff: true,
        merchantId: "merchant-a",
      });
      expect(mockDocs["roleAssignments/new-staff-1"]?.merchantId).toBe("merchant-a");
      expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
    });

    it("rejects cross-merchant staff assignment when target already belongs to Merchant A", async () => {
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "hotel-admin-b",
        isHotelAdmin: true,
        isSuperAdmin: false,
        merchantId: "merchant-b",
      });
      mockGetUser.mockResolvedValueOnce({
        uid: "staff-of-a",
        customClaims: { merchant_staff: true, merchantId: "merchant-a" },
      });
      mockDocs["roleAssignments/staff-of-a"] = {
        merchant_staff: true,
        merchantId: "merchant-a",
      };

      const res = await staffPOST(
        makeReq("http://localhost/api/v1/hotel/staff", "POST", {
          targetUid: "staff-of-a",
          action: "assign_staff",
          merchantId: "merchant-b",
        })
      );
      expect(res.status).toBe(403);
      expect(mockSetCustomUserClaims).not.toHaveBeenCalled();
    });

    it("rejects unauthorized callers, cross-branch merchantId, and invalid target identity", async () => {
      // Unauthorized merchant_staff caller
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "staff-1",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        merchantId: "merchant-a",
      });
      const rUnauth = await staffPOST(
        makeReq("http://localhost/api/v1/hotel/staff", "POST", {
          targetUid: "u-2",
          action: "assign_staff",
          merchantId: "merchant-a",
        })
      );
      expect(rUnauth.status).toBe(403);

      // Hotel admin A trying to mutate merchant B
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "hotel-admin-a",
        isHotelAdmin: true,
        isSuperAdmin: false,
        merchantId: "merchant-a",
      });
      const rCrossBranch = await staffPOST(
        makeReq("http://localhost/api/v1/hotel/staff", "POST", {
          targetUid: "u-2",
          action: "assign_staff",
          merchantId: "merchant-b",
        })
      );
      expect(rCrossBranch.status).toBe(403);

      // Invalid/non-existent targetUid -> 404
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "hotel-admin-a",
        isHotelAdmin: true,
        isSuperAdmin: false,
        merchantId: "merchant-a",
      });
      mockGetUser.mockRejectedValueOnce({ code: "auth/user-not-found" });
      const rNotFound = await staffPOST(
        makeReq("http://localhost/api/v1/hotel/staff", "POST", {
          targetUid: "ghost-uid",
          action: "assign_staff",
          merchantId: "merchant-a",
        })
      );
      expect(rNotFound.status).toBe(404);
      expect(mockSetCustomUserClaims).not.toHaveBeenCalled();
    });

    it("revokes refresh tokens on revoke_staff and preserves merchantId if target still holds hotel_admin", async () => {
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "hotel-admin-a",
        isHotelAdmin: true,
        isSuperAdmin: false,
        merchantId: "merchant-a",
      });
      mockGetUser.mockResolvedValueOnce({
        uid: "dual-role-u",
        customClaims: { merchant_staff: true, hotel_admin: true, merchantId: "merchant-a" },
      });
      mockDocs["roleAssignments/dual-role-u"] = {
        merchant_staff: true,
        hotel_admin: true,
        merchantId: "merchant-a",
      };

      const res = await staffPOST(
        makeReq("http://localhost/api/v1/hotel/staff", "POST", {
          targetUid: "dual-role-u",
          action: "revoke_staff",
          merchantId: "merchant-a",
        })
      );
      expect(res.status).toBe(200);
      expect(mockSetCustomUserClaims).toHaveBeenCalledWith("dual-role-u", {
        merchant_staff: false,
        hotel_admin: true,
        merchantId: "merchant-a",
      });
      expect(mockRevokeRefreshTokens).toHaveBeenCalledWith("dual-role-u");
    });
  });

  // =========================================================================
  // C. CUSTOMER INFORMATION & COOKING NOTES (KIT-005, KIT-006, KIT-012)
  // =========================================================================
  describe("C. Customer Information, Contact Scoping & Cooking Notes", () => {
    beforeEach(() => {
      mockDocs["merchants/m-1"] = { onboardingStatus: "LIVE", isFrozen: false };
      mockDocs["storefronts/m-1"] = { onboardingStatus: "LIVE", isOnline: true };
      mockDocs["deliveryZones/m-1-default"] = {
        zoneId: "m-1-default",
        merchantId: "m-1",
        name: "M1 Default Zone",
        city: "Begusarai",
        isActive: true,
        priority: 100,
        geoFence: null,
        serviceablePincodes: ["851101", "800001"],
        configurationStatus: "CONFIGURED",
        source: "admin",
      };
      mockDocs["merchants/m-1/menus/item-1"] = {
        name: "Paneer Tikka",
        ourPrice: 200,
        baseCost: 100,
        hotelProfit: 100,
        isAvailable: true,
        category: "Starters",
      };
      mockDocs["users/cust-1"] = {
        name: "Rohan Sharma",
        phone: "+919123456789",
      };
    });

    it("snapshots verified customer info from Auth/profile, ignores untrusted client identity, and saves cooking notes", async () => {
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "cust-1",
        phoneNumber: "+919800112233",
        isSuperAdmin: false,
        isHotelAdmin: false,
        isMerchantStaff: false,
        isRider: false,
      });

      const res = await createOrderPOST(
        makeReq(
          "http://localhost/api/v1/orders",
          "POST",
          {
            merchantId: "m-1",
            items: [{ itemId: "item-1", qty: 2, cookingNotes: "Extra charred, no onion" }],
            orderNotes: "Pack green chutney separately",
            customerName: "SPOOFED NAME",
            customerPhone: "9876543210",
            deliveryAddress: {
              flat: "12A",
              street: "Station Road",
              city: "Begusarai",
              pincode: "851101",
            },
          },
          { "Idempotency-Key": "order-create-key-0001" }
        )
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      const createdOrder = mockDocs[`orders/${json.orderId}`];
      const privateContact = mockDocs[`orders/${json.orderId}/private/customerContact`];

      expect(createdOrder?.customerName).toBe("Rohan Sharma");
      expect(createdOrder?.customerPhone).toBeUndefined(); // Not leaked on broad order doc
      expect(createdOrder?.hasCustomerPhone).toBe(true);
      expect(createdOrder?.orderNotes).toBe("Pack green chutney separately");
      expect((createdOrder?.items as Array<{ cookingNotes?: string }>)[0]?.cookingNotes).toBe(
        "Extra charred, no onion"
      );

      expect(privateContact?.customerName).toBe("Rohan Sharma");
      expect(privateContact?.customerPhone).toBe("+919800112233");
    });

    it("falls back to verified Auth displayName when Firestore user name is absent and still ignores spoofed client name", async () => {
      mockDocs["users/cust-auth-only"] = { phone: "+919111222333" };
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "cust-auth-only",
        phoneNumber: "+919111222333",
        displayName: "  Priya   Verma  ",
        isSuperAdmin: false,
        isHotelAdmin: false,
        isMerchantStaff: false,
        isRider: false,
      });

      const res = await createOrderPOST(
        makeReq(
          "http://localhost/api/v1/orders",
          "POST",
          {
            merchantId: "m-1",
            items: [{ itemId: "item-1", qty: 1 }],
            customerName: "SPOOFED ATTACKER",
            deliveryAddress: {
              flat: "4B",
              street: "College Road",
              city: "Begusarai",
              pincode: "851101",
            },
          },
          { "Idempotency-Key": "order-create-key-displayname-1" }
        )
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(mockDocs[`orders/${json.orderId}`]?.customerName).toBe("Priya Verma");
      expect(mockDocs[`orders/${json.orderId}/private/customerContact`]?.customerName).toBe(
        "Priya Verma"
      );
    });

    it("returns 403 (not 401) when a banned user attempts to create an order", async () => {
      mockVerifyAuth.mockRejectedValueOnce(new AuthError("Forbidden: User is banned", 403));

      const res = await createOrderPOST(
        makeReq(
          "http://localhost/api/v1/orders",
          "POST",
          {
            merchantId: "m-1",
            items: [{ itemId: "item-1", qty: 1 }],
            deliveryAddress: {
              flat: "4B",
              street: "College Road",
              city: "Begusarai",
              pincode: "851101",
            },
          },
          { "Idempotency-Key": "order-create-key-banned-1" }
        )
      );

      expect(res.status).toBe(403);
    });

    it("eliminates dummy fallback phone 9876543210 and represents missing phone as null", async () => {
      expect(sanitizeCustomerPhone("9876543210")).toBeNull();
      expect(sanitizeCustomerPhone("+919876543210")).toBe("+919876543210");

      mockDocs["users/cust-no-phone"] = { name: "Ananya" };
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "cust-no-phone",
        phoneNumber: undefined,
      });

      const res = await createOrderPOST(
        makeReq(
          "http://localhost/api/v1/orders",
          "POST",
          {
            merchantId: "m-1",
            items: [{ itemId: "item-1", qty: 1 }],
            deliveryAddress: {
              flat: "1",
              street: "Main St",
              city: "Patna",
              pincode: "800001",
            },
          },
          { "Idempotency-Key": "order-create-key-0002" }
        )
      );

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(mockDocs[`orders/${json.orderId}`]?.hasCustomerPhone).toBe(false);
      expect(mockDocs[`orders/${json.orderId}/private/customerContact`]?.customerPhone).toBeNull();
    });

    it("rejects over-length orderNotes and items[].cookingNotes with 400", async () => {
      mockVerifyAuth.mockResolvedValue({ uid: "cust-1", phoneNumber: "+919800112233" });

      const rLongOrder = await createOrderPOST(
        makeReq(
          "http://localhost/api/v1/orders",
          "POST",
          {
            merchantId: "m-1",
            items: [{ itemId: "item-1", qty: 1 }],
            orderNotes: "x".repeat(301),
            deliveryAddress: { flat: "1", street: "St", city: "City", pincode: "851101" },
          },
          { "Idempotency-Key": "order-create-key-0003" }
        )
      );
      expect(rLongOrder.status).toBe(400);

      const rLongItem = await createOrderPOST(
        makeReq(
          "http://localhost/api/v1/orders",
          "POST",
          {
            merchantId: "m-1",
            items: [{ itemId: "item-1", qty: 1, cookingNotes: "y".repeat(151) }],
            deliveryAddress: { flat: "1", street: "St", city: "City", pincode: "851101" },
          },
          { "Idempotency-Key": "order-create-key-0004" }
        )
      );
      expect(rLongItem.status).toBe(400);
    });

    it("enforces strict authorization on GET /api/v1/orders/[id]/customer-contact", async () => {
      mockDocs["orders/ord-ready"] = {
        merchantId: "m-1",
        status: "ready",
        riderId: null,
        customerName: "Rohan Sharma",
      };
      mockDocs["orders/ord-ready/private/customerContact"] = {
        customerName: "Rohan Sharma",
        customerPhone: "+919800112233",
      };
      mockDocs["orders/ord-active"] = {
        merchantId: "m-1",
        status: "out_for_delivery",
        riderId: "rider-assigned",
        customerName: "Rohan Sharma",
      };
      mockDocs["orders/ord-active/private/customerContact"] = {
        customerName: "Rohan Sharma",
        customerPhone: "+919800112233",
      };

      // 1. Same-merchant staff -> ALLOWED
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "staff-m1",
        isMerchantStaff: true,
        merchantId: "m-1",
      });
      const rStaff = await customerContactGET(
        makeReq("http://localhost/api/v1/orders/ord-ready/customer-contact", "GET"),
        { params: Promise.resolve({ id: "ord-ready" }) }
      );
      expect(rStaff.status).toBe(200);
      expect(await rStaff.json()).toEqual({
        orderId: "ord-ready",
        customerName: "Rohan Sharma",
        customerPhone: "+919800112233",
      });

      // 2. Assigned active rider -> ALLOWED
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "rider-assigned",
        isRider: true,
        merchantId: "m-1",
      });
      const rAssignedRider = await customerContactGET(
        makeReq("http://localhost/api/v1/orders/ord-active/customer-contact", "GET"),
        { params: Promise.resolve({ id: "ord-active" }) }
      );
      expect(rAssignedRider.status).toBe(200);
      expect((await rAssignedRider.json()).customerPhone).toBe("+919800112233");

      // 3. Unassigned rider on ready order -> DENIED (403)
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "rider-unassigned",
        isRider: true,
        merchantId: "m-1",
      });
      const rUnassignedRider = await customerContactGET(
        makeReq("http://localhost/api/v1/orders/ord-ready/customer-contact", "GET"),
        { params: Promise.resolve({ id: "ord-ready" }) }
      );
      expect(rUnassignedRider.status).toBe(403);

      // 4. Other rider on active order -> DENIED (403)
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "rider-other",
        isRider: true,
        merchantId: "m-1",
      });
      const rOtherRider = await customerContactGET(
        makeReq("http://localhost/api/v1/orders/ord-active/customer-contact", "GET"),
        { params: Promise.resolve({ id: "ord-active" }) }
      );
      expect(rOtherRider.status).toBe(403);

      // 5. Cross-merchant staff -> DENIED (403)
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "staff-m2",
        isMerchantStaff: true,
        merchantId: "m-2",
      });
      const rCrossMerchant = await customerContactGET(
        makeReq("http://localhost/api/v1/orders/ord-ready/customer-contact", "GET"),
        { params: Promise.resolve({ id: "ord-ready" }) }
      );
      expect(rCrossMerchant.status).toBe(403);
    });
  });

  // =========================================================================
  // D. CHEF OWNERSHIP & ZERO-COST WORKLOAD (KIT-008)
  // =========================================================================
  describe("D. Chef Ownership & Zero-Cost Workload", () => {
    beforeEach(() => {
      mockDocs["orders/ord-k1"] = {
        merchantId: "m-1",
        status: "paid",
        userId: "cust-1",
      };
      mockDocs["orders/ord-done"] = {
        merchantId: "m-1",
        status: "delivered",
        userId: "cust-1",
      };
      mockDocs["orders/ord-cancelled"] = {
        merchantId: "m-1",
        status: "cancelled",
        userId: "cust-1",
      };
      mockDocs["users/chef-1"] = { name: "Chef Ravi" };
      mockDocs["users/chef-2"] = { name: "Chef Priya" };
      mockDocs["users/mgr-1"] = { name: "Manager Amit" };
      mockDocs["roleAssignments/chef-2"] = { merchant_staff: true, merchantId: "m-1" };
      mockDocs["roleAssignments/chef-other-shop"] = { merchant_staff: true, merchantId: "m-2" };
    });

    it("allows first valid claim, blocks concurrent second claim, and enforces release/takeover rules", async () => {
      // 1. Chef 1 claims unassigned order -> 200
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-1",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        merchantId: "m-1",
      });
      const rClaim1 = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", { action: "CLAIM" }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rClaim1.status).toBe(200);
      expect(mockDocs["orders/ord-k1"]?.assignedChefId).toBe("chef-1");
      expect(mockDocs["orders/ord-k1"]?.assignedChefName).toBe("Chef Ravi");

      // 2. Chef 2 tries concurrent claim -> 409 ALREADY_CLAIMED
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-2",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        merchantId: "m-1",
      });
      const rClaim2 = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", { action: "CLAIM" }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rClaim2.status).toBe(409);

      // 3. Unauthorized release by Chef 2 -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-2",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        merchantId: "m-1",
      });
      const rUnauthRelease = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", { action: "RELEASE" }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rUnauthRelease.status).toBe(403);

      // 4. Unauthorized takeover by Chef 2 (non-manager) -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-2",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        merchantId: "m-1",
      });
      const rUnauthTakeover = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", { action: "TAKEOVER" }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rUnauthTakeover.status).toBe(403);

      // 5. Manager takeover reassigning to cross-merchant chef -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "mgr-1",
        isMerchantStaff: false,
        isHotelAdmin: true,
        isSuperAdmin: false,
        merchantId: "m-1",
      });
      const rCrossTarget = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", {
          action: "TAKEOVER",
          targetChefId: "chef-other-shop",
        }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rCrossTarget.status).toBe(403);

      // 6. Manager takeover reassigning to same-merchant Chef 2 -> 200 + audit preserves previous owner
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "mgr-1",
        isMerchantStaff: false,
        isHotelAdmin: true,
        isSuperAdmin: false,
        merchantId: "m-1",
      });
      const rMgrTakeover = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", {
          action: "TAKEOVER",
          targetChefId: "chef-2",
          reason: "Shift handover",
        }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rMgrTakeover.status).toBe(200);
      expect(mockDocs["orders/ord-k1"]?.assignedChefId).toBe("chef-2");
      expect(mockDocs["orders/ord-k1"]?.assignedChefName).toBe("Chef Priya");
      expect(mockWriteAuditLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: "kitchen.chef.takeover",
          beforeState: { assignedChefId: "chef-1", assignedChefName: "Chef Ravi" },
          afterState: expect.objectContaining({
            assignedChefId: "chef-2",
            assignedChefName: "Chef Priya",
            reason: "Shift handover",
          }),
        })
      );

      // 7. Chef 2 releases own claim -> 200
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-2",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        merchantId: "m-1",
      });
      const rReleaseOwn = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", { action: "RELEASE" }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rReleaseOwn.status).toBe(200);
      expect(mockDocs["orders/ord-k1"]?.assignedChefId).toBeNull();
    });

    it("rejects cross-merchant ownership changes and claims on delivered/cancelled orders", async () => {
      // Cross-merchant claim -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-m2",
        isMerchantStaff: true,
        merchantId: "m-2",
      });
      const rCross = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-k1/chef", "POST", { action: "CLAIM" }),
        { params: Promise.resolve({ id: "ord-k1" }) }
      );
      expect(rCross.status).toBe(403);

      // Delivered order -> 400
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-1",
        isMerchantStaff: true,
        merchantId: "m-1",
      });
      const rDone = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-done/chef", "POST", { action: "CLAIM" }),
        { params: Promise.resolve({ id: "ord-done" }) }
      );
      expect(rDone.status).toBe(400);

      // Cancelled order -> 400
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "chef-1",
        isMerchantStaff: true,
        merchantId: "m-1",
      });
      const rCancelled = await chefPOST(
        makeReq("http://localhost/api/v1/orders/ord-cancelled/chef", "POST", { action: "CLAIM" }),
        { params: Promise.resolve({ id: "ord-cancelled" }) }
      );
      expect(rCancelled.status).toBe(400);
    });

    it("computes derived chef workload strictly from active paid/preparing orders only", () => {
      const workloads = computeChefWorkloads([
        { id: "o1", status: "paid", assignedChefId: "c1", assignedChefName: "Ravi" },
        { id: "o2", status: "preparing", assignedChefId: "c1", assignedChefName: "Ravi" },
        { id: "o3", status: "ready", assignedChefId: "c1", assignedChefName: "Ravi" },
        { id: "o4", status: "out_for_delivery", assignedChefId: "c1", assignedChefName: "Ravi" },
        { id: "o5", status: "delivered", assignedChefId: "c2", assignedChefName: "Priya" },
        { id: "o6", status: "cancelled", assignedChefId: "c2", assignedChefName: "Priya" },
        { id: "o7", status: "preparing", assignedChefId: "c2", assignedChefName: "Priya" },
        { id: "o8", status: "paid", assignedChefId: null, assignedChefName: null },
      ]);

      expect(workloads).toEqual([
        { chefId: "c1", chefName: "Ravi", activeCount: 2, orderIds: ["o1", "o2"] },
        { chefId: "c2", chefName: "Priya", activeCount: 1, orderIds: ["o7"] },
      ]);
    });
  });
});
