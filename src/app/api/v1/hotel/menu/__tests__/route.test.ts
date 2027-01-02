import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockDocs: Record<string, Record<string, unknown>> = {};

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
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", () => {
  const getFirestore = () => ({
    collection: (colPath: string) => ({
      get: async () => ({
        docs: Object.entries(mockDocs)
          .filter(([k]) => k.startsWith(`${colPath}/`))
          .map(([k, v]) => ({ id: k.slice(colPath.length + 1), data: () => ({ ...v }) })),
      }),
      doc: (id: string) => {
        const fullPath = `${colPath}/${id}`;
        return {
          get: async () => ({
            exists: Boolean(mockDocs[fullPath]),
            data: () => (mockDocs[fullPath] ? { ...mockDocs[fullPath] } : undefined),
          }),
          set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
            mockDocs[fullPath] = opts?.merge
              ? { ...(mockDocs[fullPath] || {}), ...data }
              : { ...data };
          },
          delete: async () => {
            delete mockDocs[fullPath];
          },
        };
      },
      where: (field: string, _op: string, value: unknown) => ({
        get: async () => {
          const docs = Object.entries(mockDocs)
            .filter(([k, v]) => k.startsWith(`${colPath}/`) && v[field] === value)
            .map(([k, v]) => ({
              id: k.slice(colPath.length + 1),
              ref: { __path: k },
              data: () => ({ ...v }),
            }));
          return { empty: docs.length === 0, docs };
        },
      }),
    }),
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        update: (ref: { __path: string }, data: Record<string, unknown>) => {
          ops.push(() => {
            mockDocs[ref.__path] = { ...(mockDocs[ref.__path] || {}), ...data };
          });
        },
        delete: (ref: { __path: string }) => {
          ops.push(() => {
            delete mockDocs[ref.__path];
          });
        },
        commit: async () => {
          ops.forEach((op) => op());
        },
      };
    },
  });

  return {
    getFirestore,
    Timestamp: {
      now: () => ({ seconds: 1700000000, nanoseconds: 0 }),
    },
  };
});

import { AuthError } from "@/lib/api/verifyAuth";
import {
  generateSafeMenuItemSlug,
  validateCreateMenuItem,
  validateMenuImageUrl,
  validateMenuMeasureUnit,
  validateUpdateMenuItem,
} from "@/lib/hotel/menuValidation";
import { GET, POST } from "../route";

function makePostReq(rawBody: string) {
  return new NextRequest("http://localhost/api/v1/hotel/menu", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    },
    body: rawBody,
  });
}

function makeGetReq(merchantId = "m-1") {
  return new NextRequest(`http://localhost/api/v1/hotel/menu?merchantId=${merchantId}`, {
    method: "GET",
    headers: { Authorization: "Bearer test-token" },
  });
}

describe("Hotel Menu Direct Validator Unit Tests", () => {
  it("rejects NaN, Infinity, -Infinity, negative prices, and invalid numeric types", () => {
    const base = { name: "Paneer Tikka", category: "Starters", ourPrice: 200, baseCost: 120 };

    expect(validateCreateMenuItem({ ...base, ourPrice: Number.NaN }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, ourPrice: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, ourPrice: Number.NEGATIVE_INFINITY }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, ourPrice: -1 }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, baseCost: -0.01 }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, baseCost: Number.NaN }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, ourPrice: "200" }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, sortOrder: Number.NaN }).ok).toBe(false);
    expect(validateCreateMenuItem({ ...base, sortOrder: Number.POSITIVE_INFINITY }).ok).toBe(false);
  });

  it("validates HTTPS-only imageUrl without embedded credentials and allows empty strings", () => {
    expect(validateMenuImageUrl("")).toEqual({ ok: true, data: "" });
    expect(validateMenuImageUrl("   ")).toEqual({ ok: true, data: "" });
    expect(validateMenuImageUrl("https://images.unsplash.com/photo-1.jpg").ok).toBe(true);
    expect(validateMenuImageUrl("http://example.com/a.jpg").ok).toBe(false);
    expect(validateMenuImageUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateMenuImageUrl("data:image/png;base64,abc").ok).toBe(false);
    expect(validateMenuImageUrl("blob:https://example.com/123").ok).toBe(false);
    expect(validateMenuImageUrl("https://user:pass@example.com/a.jpg").ok).toBe(false);
    expect(validateMenuImageUrl("not-a-url").ok).toBe(false);
  });

  it("trims ASCII slugs and generates safe item-<uuid> fallback for non-ASCII or symbol names", () => {
    expect(generateSafeMenuItemSlug("  Paneer Tikka!  ")).toBe("paneer-tikka");
    expect(generateSafeMenuItemSlug("पनीर टिक्का", "abcdef1234567890")).toBe("item-abcdef123456");
    expect(generateSafeMenuItemSlug("★★★---", "1122334455667788")).toBe("item-112233445566");
  });

  it("ignores client hotelProfit and recomputes only when both prices are provided", () => {
    const created = validateCreateMenuItem({
      name: "Dal Makhani",
      category: "Mains",
      ourPrice: 220,
      baseCost: 90,
      hotelProfit: 999999,
    });
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.data.hotelProfit).toBe(130);
    }

    const availOnly = validateUpdateMenuItem({ isAvailable: false, hotelProfit: 999999 });
    expect(availOnly).toEqual({ ok: true, data: { isAvailable: false } });
    if (availOnly.ok) {
      expect("hotelProfit" in availOnly.data).toBe(false);
    }

    const dualPrice = validateUpdateMenuItem({
      ourPrice: 250,
      baseCost: 100,
      hotelProfit: -500,
    });
    expect(dualPrice).toEqual({
      ok: true,
      data: { ourPrice: 250, baseCost: 100, hotelProfit: 150 },
    });
  });

  it("enforces explicit measureUnit create vs update property-presence semantics", () => {
    expect(validateMenuMeasureUnit(undefined)).toEqual({ ok: true, data: null });
    expect(validateMenuMeasureUnit("   ")).toEqual({ ok: true, data: null });
    expect(validateMenuMeasureUnit(" 250 gm ")).toEqual({ ok: true, data: "250g" });
    expect(validateMenuMeasureUnit("1 ltr")).toEqual({ ok: true, data: "1L" });
    expect(validateMenuMeasureUnit("2 pieces")).toEqual({ ok: true, data: "2 pcs" });
    expect(validateMenuMeasureUnit("0g").ok).toBe(false);
    expect(validateMenuMeasureUnit("handful").ok).toBe(false);
    expect(validateMenuMeasureUnit("1.5 pcs").ok).toBe(false);
    expect(validateMenuMeasureUnit("1234567890123456789012345").ok).toBe(false);

    // Create without measureUnit -> null; with valid measureUnit -> canonical value
    const createdLegacy = validateCreateMenuItem({
      name: "Plain Curry",
      category: "Mains",
      ourPrice: 180,
      baseCost: 80,
    });
    expect(createdLegacy.ok).toBe(true);
    if (createdLegacy.ok) {
      expect(createdLegacy.data.measureUnit).toBeNull();
    }

    // Update omitting measureUnit -> property NOT set on update payload
    const omittedUpdate = validateUpdateMenuItem({ isAvailable: true });
    expect(omittedUpdate.ok).toBe(true);
    if (omittedUpdate.ok) {
      expect("measureUnit" in omittedUpdate.data).toBe(false);
    }

    // Explicit null or blank clears to null
    expect(validateUpdateMenuItem({ measureUnit: null })).toEqual({
      ok: true,
      data: { measureUnit: null },
    });
    expect(validateUpdateMenuItem({ measureUnit: "   " })).toEqual({
      ok: true,
      data: { measureUnit: null },
    });

    // Valid update sets canonical string; invalid rejects
    expect(validateUpdateMenuItem({ measureUnit: "500 ml" })).toEqual({
      ok: true,
      data: { measureUnit: "500ml" },
    });
    expect(validateUpdateMenuItem({ measureUnit: "bad-unit" }).ok).toBe(false);
  });
});

describe("GET & POST /api/v1/hotel/menu — HTTP Endpoint Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(mockDocs)) delete mockDocs[key];
  });

  it("returns 400 on malformed JSON or non-object JSON bodies", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "admin-1",
      isHotelAdmin: true,
      isSuperAdmin: false,
      merchantId: "m-1",
    });

    expect((await POST(makePostReq("{bad-json"))).status).toBe(400);
    expect((await POST(makePostReq("null"))).status).toBe(400);
    expect((await POST(makePostReq("[]"))).status).toBe(400);
  });

  it("creates item with server-recomputed hotelProfit, strips client hotelProfit, and handles non-ASCII slug fallback", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "admin-1",
      isHotelAdmin: true,
      isSuperAdmin: false,
      merchantId: "m-1",
    });

    const res = await POST(
      makePostReq(
        JSON.stringify({
          action: "create_item",
          merchantId: "m-1",
          item: {
            name: "पनीर टिक्का",
            category: "Starters",
            ourPrice: 240,
            baseCost: 110,
            hotelProfit: 9999,
            imageUrl: "https://cdn.example.com/paneer.jpg",
          },
        })
      )
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.itemId).toMatch(/^item-[a-zA-Z0-9]+$/);

    const saved = mockDocs[`merchants/m-1/menus/${json.itemId}`];
    expect(saved?.hotelProfit).toBe(130);
    expect(saved?.ourPrice).toBe(240);
    expect(saved?.baseCost).toBe(110);
    expect(saved?.imageUrl).toBe("https://cdn.example.com/paneer.jpg");
  });

  it("rejects negative/null/string prices, invalid booleans, invalid sortOrder, and non-HTTPS or credentialed imageUrl with 400", async () => {
    mockVerifyAuth.mockResolvedValue({
      uid: "admin-1",
      isHotelAdmin: true,
      isSuperAdmin: false,
      merchantId: "m-1",
    });

    const invalidItems = [
      { name: "A", category: "C", ourPrice: -10, baseCost: 5 },
      { name: "A", category: "C", ourPrice: null, baseCost: 5 },
      { name: "A", category: "C", ourPrice: "100", baseCost: 5 },
      { name: "A", category: "C", ourPrice: 100, baseCost: -5 },
      { name: "A", category: "C", ourPrice: 100, baseCost: 50, isAvailable: "true" },
      { name: "A", category: "C", ourPrice: 100, baseCost: 50, veg: 1 },
      { name: "A", category: "C", ourPrice: 100, baseCost: 50, sortOrder: "1" },
      { name: "A", category: "C", ourPrice: 100, baseCost: 50, imageUrl: "http://evil.com/x.jpg" },
      { name: "A", category: "C", ourPrice: 100, baseCost: 50, imageUrl: "javascript:alert(1)" },
      { name: "A", category: "C", ourPrice: 100, baseCost: 50, imageUrl: "data:image/svg+xml,abc" },
      { name: "A", category: "C", ourPrice: 100, baseCost: 50, imageUrl: "https://u:p@host.com/a.jpg" },
    ];

    for (const item of invalidItems) {
      const res = await POST(
        makePostReq(JSON.stringify({ action: "create_item", merchantId: "m-1", item }))
      );
      expect(res.status).toBe(400);
    }
  });

  it("preserves existing hotelProfit on availability-only update and recomputes on dual-price update", async () => {
    mockDocs["merchants/m-1/menus/butter-naan"] = {
      name: "Butter Naan",
      category: "Breads",
      ourPrice: 60,
      baseCost: 20,
      hotelProfit: 40,
      isAvailable: true,
      veg: true,
    };

    mockVerifyAuth.mockResolvedValue({
      uid: "admin-1",
      isHotelAdmin: true,
      isSuperAdmin: false,
      merchantId: "m-1",
    });

    // Availability-only partial update preserves existing hotelProfit
    const toggleRes = await POST(
      makePostReq(
        JSON.stringify({
          action: "update_item",
          merchantId: "m-1",
          itemId: "butter-naan",
          item: { isAvailable: false },
        })
      )
    );
    expect(toggleRes.status).toBe(200);
    expect(mockDocs["merchants/m-1/menus/butter-naan"]?.isAvailable).toBe(false);
    expect(mockDocs["merchants/m-1/menus/butter-naan"]?.hotelProfit).toBe(40);

    // Dual-price update ignores client hotelProfit and recomputes ourPrice - baseCost
    const priceRes = await POST(
      makePostReq(
        JSON.stringify({
          action: "update_item",
          merchantId: "m-1",
          itemId: "butter-naan",
          item: { ourPrice: 80, baseCost: 25, hotelProfit: 9999 },
        })
      )
    );
    expect(priceRes.status).toBe(200);
    expect(mockDocs["merchants/m-1/menus/butter-naan"]?.hotelProfit).toBe(55);
  });

  it("enforces 401 unauthorized, 403 banned/role denial, and 403 cross-branch tenant isolation", async () => {
    mockVerifyAuth.mockRejectedValueOnce(
      new AuthError("Missing or invalid Authorization header", 401)
    );
    expect((await GET(makeGetReq())).status).toBe(401);

    mockVerifyAuth.mockRejectedValueOnce(new AuthError("Forbidden: User is banned", 403));
    expect((await POST(makePostReq(JSON.stringify({ action: "delete_item", itemId: "x" })))).status).toBe(403);

    // Regular customer denied
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "cust-1",
      isHotelAdmin: false,
      isSuperAdmin: false,
    });
    expect((await GET(makeGetReq("m-1"))).status).toBe(403);

    // Cross-branch hotel admin denied
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "admin-2",
      isHotelAdmin: true,
      isSuperAdmin: false,
      merchantId: "m-2",
    });
    expect(
      (
        await POST(
          makePostReq(
            JSON.stringify({
              action: "update_item",
              merchantId: "m-1",
              itemId: "butter-naan",
              item: { isAvailable: false },
            })
          )
        )
      ).status
    ).toBe(403);
  });
});
