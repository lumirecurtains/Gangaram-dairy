import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockRequireSuperAdmin,
  mockGetCoupon,
  mockUpsertCoupon,
  mockDeleteCoupon,
  mockWriteAuditLog,
  couponStore,
  MockTimestamp,
} = vi.hoisted(() => {
  class HoistedMockTimestamp {
    private readonly ms: number;
    constructor(ms: number) {
      this.ms = ms;
    }
    toMillis() {
      return this.ms;
    }
    static now() {
      return new HoistedMockTimestamp(Date.now());
    }
    static fromMillis(ms: number) {
      return new HoistedMockTimestamp(ms);
    }
  }
  return {
    mockRequireSuperAdmin: vi.fn(),
    mockGetCoupon: vi.fn(),
    mockUpsertCoupon: vi.fn(),
    mockDeleteCoupon: vi.fn(),
    mockWriteAuditLog: vi.fn(),
    couponStore: new Map<string, Record<string, unknown>>(),
    MockTimestamp: HoistedMockTimestamp,
  };
});

let forceQueryError: Error | null = null;

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/promotions/CouponRepository", () => ({
  getCoupon: (...args: unknown[]) => mockGetCoupon(...args),
  upsertCoupon: (...args: unknown[]) => mockUpsertCoupon(...args),
  deleteCoupon: (...args: unknown[]) => mockDeleteCoupon(...args),
}));

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldPath: {
    documentId: () => "__name__",
  },
  Timestamp: MockTimestamp,
  getFirestore: () => ({
    collection: (name: string) => {
      if (name !== "coupons") {
        throw new Error(`Unexpected collection: ${name}`);
      }
      const makeQuery = (state: {
        startAfterId?: string;
        limitN?: number;
      }) => ({
        orderBy: () => makeQuery(state),
        startAfter: (cursorId: string) =>
          makeQuery({ ...state, startAfterId: cursorId }),
        limit: (n: number) => makeQuery({ ...state, limitN: n }),
        get: async () => {
          if (forceQueryError) throw forceQueryError;
          let keys = Array.from(couponStore.keys()).sort();
          if (state.startAfterId) {
            keys = keys.filter((k) => k > state.startAfterId!);
          }
          if (typeof state.limitN === "number") {
            keys = keys.slice(0, state.limitN);
          }
          return {
            docs: keys.map((id) => ({
              id,
              exists: true,
              data: () => ({ ...couponStore.get(id) }),
            })),
          };
        },
      });

      return {
        orderBy: () => makeQuery({}),
        doc: (id: string) => ({
          id,
          get: async () => ({
            id,
            exists: couponStore.has(id),
            data: () => (couponStore.has(id) ? { ...couponStore.get(id) } : undefined),
          }),
        }),
      };
    },
    runTransaction: async <T,>(
      fn: (tx: {
        get: (ref: { id: string }) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
        set: (ref: { id: string }, data: Record<string, unknown>) => void;
      }) => Promise<T>
    ) => {
      const tx = {
        get: async (ref: { id: string }) => ({
          exists: couponStore.has(ref.id),
          data: () => (couponStore.has(ref.id) ? { ...couponStore.get(ref.id) } : undefined),
        }),
        set: (ref: { id: string }, data: Record<string, unknown>) => {
          couponStore.set(ref.id, { ...data });
        },
      };
      return fn(tx);
    },
  }),
}));

import { AuthError } from "@/lib/api/verifyAuth";
import { GET, POST, COUPON_ADMIN_DTO_FIELDS } from "../route";

describe("F-015 / AUD-16c / AUD-17b / RT-NEW-04: /api/v1/promotions/coupons", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    couponStore.clear();
    forceQueryError = null;
    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockUpsertCoupon.mockResolvedValue(undefined);
    mockDeleteCoupon.mockResolvedValue(undefined);
  });

  describe("GET /api/v1/promotions/coupons", () => {
    it("returns 401 for unauthenticated requests and 403 for non-Super-Admin with Cache-Control: private, no-store", async () => {
      mockRequireSuperAdmin.mockRejectedValueOnce(
        new AuthError("Missing or invalid Authorization header", 401)
      );
      const unauthRes = await GET(new NextRequest("http://localhost/api/v1/promotions/coupons"));
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");

      mockRequireSuperAdmin.mockRejectedValueOnce(
        new AuthError("Forbidden: super_admin access required", 403)
      );
      const forbiddenRes = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons", {
          headers: { Authorization: "Bearer non-admin" },
        })
      );
      expect(forbiddenRes.status).toBe(403);
      expect(forbiddenRes.headers.get("cache-control")).toBe("private, no-store");
    });

    it("masks internal 500 errors and preserves private, no-store", async () => {
      forceQueryError = new Error("SENSITIVE_DB_INTERNAL_DETAIL");
      const res = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons", {
          headers: { Authorization: "Bearer super" },
        })
      );
      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const json = await res.json();
      expect(json.error).toBe("Internal server error");
      expect(JSON.stringify(json)).not.toContain("SENSITIVE_DB_INTERNAL_DETAIL");
    });

    it("paginates via cursor with limit+1 lookahead, clamps invalid/excessive limits, and projects strict 12-field DTO", async () => {
      const futureMs = Date.now() + 86_400_000;
      const updatedMs = Date.now() - 1_000;

      for (const code of ["ALPHA10", "BETA20", "GAMMA30"]) {
        couponStore.set(code, {
          merchantId: code === "BETA20" ? "branch-1" : null,
          discountPercent: 20,
          maxUsesTotal: 100,
          maxUsesPerUser: 2,
          usesCount: 5,
          expiresAt: MockTimestamp.fromMillis(futureMs),
          isActive: true,
          scope: "global",
          timeWindowStart: "12:00",
          timeWindowEnd: "18:00",
          updatedAt: MockTimestamp.fromMillis(updatedMs),
          // Secret / internal fields that MUST be stripped by the 12-field allowlist
          internalMarginSecret: "DO_NOT_LEAK",
          adminPrivateNote: "TOP_SECRET",
          createdByIp: "10.0.0.1",
        });
      }

      // Page 1 with limit=2 -> hasMore=true, nextCursor="BETA20"
      const page1Res = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons?limit=2", {
          headers: { Authorization: "Bearer super" },
        })
      );
      expect(page1Res.status).toBe(200);
      expect(page1Res.headers.get("cache-control")).toBe("private, no-store");
      const page1 = await page1Res.json();

      expect(page1.pageSize).toBe(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).toBe("BETA20");
      expect(page1.coupons).toHaveLength(2);
      expect(page1.coupons.map((c: { couponCode: string }) => c.couponCode)).toEqual([
        "ALPHA10",
        "BETA20",
      ]);

      // Verify strict 12-field DTO allowlist (extra fields stripped)
      expect(COUPON_ADMIN_DTO_FIELDS).toHaveLength(12);
      for (const dto of page1.coupons) {
        expect(Object.keys(dto).sort()).toEqual([...COUPON_ADMIN_DTO_FIELDS].sort());
        expect(dto).not.toHaveProperty("internalMarginSecret");
        expect(dto).not.toHaveProperty("adminPrivateNote");
        expect(dto).not.toHaveProperty("createdByIp");
      }

      // Page 2 with cursor=BETA20 -> final page hasMore=false, nextCursor=null
      const page2Res = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons?limit=2&cursor=BETA20", {
          headers: { Authorization: "Bearer super" },
        })
      );
      expect(page2Res.status).toBe(200);
      expect(page2Res.headers.get("cache-control")).toBe("private, no-store");
      const page2 = await page2Res.json();
      expect(page2.hasMore).toBe(false);
      expect(page2.nextCursor).toBeNull();
      expect(page2.coupons.map((c: { couponCode: string }) => c.couponCode)).toEqual(["GAMMA30"]);

      // Clamped limit (>100 -> 100, <=0 -> 1, non-numeric -> default 25)
      const overMaxRes = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons?limit=500")
      );
      expect((await overMaxRes.json()).pageSize).toBe(100);

      const underMinRes = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons?limit=0")
      );
      expect((await underMinRes.json()).pageSize).toBe(1);

      const invalidLimitRes = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons?limit=abc")
      );
      expect((await invalidLimitRes.json()).pageSize).toBe(25);

      // Invalid cursor format rejected with 400 + private, no-store
      const badCursorRes = await GET(
        new NextRequest("http://localhost/api/v1/promotions/coupons?cursor=../evil")
      );
      expect(badCursorRes.status).toBe(400);
      expect(badCursorRes.headers.get("cache-control")).toBe("private, no-store");
    });

    it("derives missing scope as 'merchant' when merchantId is set and 'global' when null", async () => {
      const futureMs = Date.now() + 86_400_000;
      couponStore.set("BRANCH10", {
        merchantId: "branch-1",
        discountPercent: 10,
        maxUsesTotal: 50,
        maxUsesPerUser: 1,
        usesCount: 0,
        expiresAt: MockTimestamp.fromMillis(futureMs),
        isActive: true,
        // Intentionally omitting scope on legacy doc
      });
      couponStore.set("GLOBAL15", {
        merchantId: null,
        discountPercent: 15,
        maxUsesTotal: 100,
        maxUsesPerUser: 2,
        usesCount: 0,
        expiresAt: MockTimestamp.fromMillis(futureMs),
        isActive: true,
        // Intentionally omitting scope on legacy doc
      });

      const res = await GET(new NextRequest("http://localhost/api/v1/promotions/coupons"));
      expect(res.status).toBe(200);
      const json = await res.json();
      const byCode = new Map(
        json.coupons.map((c: { couponCode: string; scope: string }) => [c.couponCode, c.scope])
      );
      expect(byCode.get("BRANCH10")).toBe("merchant");
      expect(byCode.get("GLOBAL15")).toBe("global");
    });
  });

  describe("POST /api/v1/promotions/coupons", () => {
    const futureExpiry = () => Date.now() + 7 * 86_400_000;

    it("normalizes couponCode, initializes usesCount=0 server-side, strips unknown fields, and rejects duplicate create with 409", async () => {
      const req1 = new NextRequest("http://localhost/api/v1/promotions/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer super" },
        body: JSON.stringify({
          action: "create",
          couponCode: "  save_20  ",
          discountPercent: 20,
          maxUsesTotal: 50,
          maxUsesPerUser: 2,
          expiresAt: futureExpiry(),
          usesCount: 999, // Must be ignored!
          evilField: "inject", // Must be ignored!
        }),
      });

      const res1 = await POST(req1);
      expect(res1.status).toBe(201);
      expect(res1.headers.get("cache-control")).toBe("private, no-store");
      expect(await res1.json()).toEqual({
        success: true,
        action: "create",
        couponCode: "SAVE_20",
      });

      const stored = couponStore.get("SAVE_20");
      expect(stored).toBeDefined();
      expect(stored?.usesCount).toBe(0);
      expect(stored?.scope).toBe("global");
      expect(stored).not.toHaveProperty("evilField");

      // Merchant-scoped create persists scope: "merchant"
      const merchantReq = new NextRequest("http://localhost/api/v1/promotions/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer super" },
        body: JSON.stringify({
          action: "create",
          couponCode: "BRANCH_25",
          merchantId: "branch-1",
          discountPercent: 25,
          maxUsesTotal: 50,
          maxUsesPerUser: 1,
          expiresAt: futureExpiry(),
        }),
      });
      const merchantRes = await POST(merchantReq);
      expect(merchantRes.status).toBe(201);
      expect(couponStore.get("BRANCH_25")?.scope).toBe("merchant");

      // Duplicate create rejected atomically with 409 + private, no-store
      const req2 = new NextRequest("http://localhost/api/v1/promotions/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer super" },
        body: JSON.stringify({
          action: "create",
          couponCode: "save_20",
          discountPercent: 15,
          maxUsesTotal: 10,
          maxUsesPerUser: 1,
          expiresAt: futureExpiry(),
        }),
      });

      const res2 = await POST(req2);
      expect(res2.status).toBe(409);
      expect(res2.headers.get("cache-control")).toBe("private, no-store");
    });

    it("rejects invalid couponCode regex, discountPercent bounds, maxUsesPerUser > maxUsesTotal, and past expiresAt", async () => {
      const badPayloads = [
        // Invalid couponCode
        {
          action: "create",
          couponCode: "BAD CODE!!",
          discountPercent: 10,
          maxUsesTotal: 10,
          maxUsesPerUser: 1,
          expiresAt: futureExpiry(),
        },
        // Single-char code
        {
          action: "create",
          couponCode: "A",
          discountPercent: 10,
          maxUsesTotal: 10,
          maxUsesPerUser: 1,
          expiresAt: futureExpiry(),
        },
        // discountPercent out of bounds
        {
          action: "create",
          couponCode: "SAVE101",
          discountPercent: 101,
          maxUsesTotal: 10,
          maxUsesPerUser: 1,
          expiresAt: futureExpiry(),
        },
        {
          action: "create",
          couponCode: "SAVE0",
          discountPercent: 0,
          maxUsesTotal: 10,
          maxUsesPerUser: 1,
          expiresAt: futureExpiry(),
        },
        // maxUsesPerUser > maxUsesTotal
        {
          action: "create",
          couponCode: "BADLIMIT",
          discountPercent: 10,
          maxUsesTotal: 5,
          maxUsesPerUser: 6,
          expiresAt: futureExpiry(),
        },
        // Non-integer maxUsesTotal
        {
          action: "create",
          couponCode: "FLOATUSE",
          discountPercent: 10,
          maxUsesTotal: 5.5,
          maxUsesPerUser: 1,
          expiresAt: futureExpiry(),
        },
        // Past expiresAt
        {
          action: "create",
          couponCode: "EXPIRED1",
          discountPercent: 10,
          maxUsesTotal: 10,
          maxUsesPerUser: 1,
          expiresAt: Date.now() - 10_000,
        },
      ];

      for (const payload of badPayloads) {
        const res = await POST(
          new NextRequest("http://localhost/api/v1/promotions/coupons", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer super" },
            body: JSON.stringify(payload),
          })
        );
        expect(res.status).toBe(400);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
      }
    });

    it("returns 401/403 via getAuthErrorStatus on POST with Cache-Control: private, no-store", async () => {
      mockRequireSuperAdmin.mockRejectedValueOnce(new AuthError("Authorization failed", 401));
      const res = await POST(
        new NextRequest("http://localhost/api/v1/promotions/coupons", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "delete", couponCode: "SAVE20" }),
        })
      );
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    });
  });
});
