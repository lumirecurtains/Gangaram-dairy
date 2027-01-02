import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockDocs: Record<string, Record<string, unknown>> = {};
const mockLimitCalls: number[] = [];
const mockMenuQueryCalls: string[] = [];
let mockFirestoreError: Error | null = null;

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", () => {
  const getFirestore = () => ({
    collection: (colPath: string) => ({
      doc: (id: string) => {
        const fullPath = `${colPath}/${id}`;
        return {
          get: async () => {
            if (mockFirestoreError) throw mockFirestoreError;
            return {
              exists: Boolean(mockDocs[fullPath]),
              data: () => (mockDocs[fullPath] ? { ...mockDocs[fullPath] } : undefined),
            };
          },
        };
      },
      limit: (n: number) => {
        mockLimitCalls.push(n);
        return {
          get: async () => {
            mockMenuQueryCalls.push(colPath);
            if (mockFirestoreError) throw mockFirestoreError;
            const docs = Object.entries(mockDocs)
              .filter(([k]) => k.startsWith(`${colPath}/`))
              .slice(0, n)
              .map(([k, v]) => ({
                id: k.slice(colPath.length + 1),
                data: () => ({ ...v }),
              }));
            return { docs };
          },
        };
      },
    }),
  });

  return { getFirestore };
});

import { GET, PUBLIC_MENU_QUERY_LIMIT } from "../route";

function makeReq(merchantId: string) {
  return new NextRequest(
    `http://localhost/api/v1/storefronts/${encodeURIComponent(merchantId)}/menu`,
    { method: "GET" }
  );
}

function seedLiveBranch(merchantId: string) {
  mockDocs[`storefronts/${merchantId}`] = {
    merchantId,
    name: "Gangaram Dairy Flagship",
    slug: "gangaram-flagship",
    onboardingStatus: "LIVE",
    isOnline: true,
  };
  mockDocs[`merchants/${merchantId}`] = {
    ownerUid: "owner-1",
    onboardingStatus: "LIVE",
    isFrozen: false,
    deletedAt: null,
  };
}

describe("GET /api/v1/storefronts/[merchantId]/menu — SPG-1 Public Menu API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(mockDocs)) delete mockDocs[k];
    mockLimitCalls.length = 0;
    mockMenuQueryCalls.length = 0;
    mockFirestoreError = null;
  });

  it("returns 200 with sorted PublicMenuItemDTO[] and Cache-Control: no-store for a LIVE branch, stripping all private fields", async () => {
    seedLiveBranch("m-live");

    mockDocs["merchants/m-live/menus/dish-2"] = {
      name: "Kesar Rasmalai",
      description: "Saffron milk sweets",
      ourPrice: 140,
      aggregatorPrice: 180,
      category: "Sweets",
      imageUrl: "https://images.unsplash.com/rasmalai.jpg",
      veg: true,
      isAvailable: true,
      sortOrder: 5,
      measureUnit: "250g",
      packingZone: "mithai_box",
      tasteProfile: { sweetSpicy: 12, lightFeast: 30 },
      purityNote: "Fresh buffalo milk",
      freshBatchAt: { toMillis: () => 1710000000000 },
      // Private & internal fields that must never leak
      baseCost: 65,
      hotelProfit: 75,
      margin: 53.5,
      costPrice: 65,
      freshBatchToggledAt: { seconds: 1710000000 },
      secretSupplierNote: "INTERNAL-ONLY-COST-CODE",
      updatedAt: { seconds: 1710000001 },
    };

    mockDocs["merchants/m-live/menus/dish-1"] = {
      name: "Butter Naan",
      description: "Tandoor flatbread",
      ourPrice: 45,
      aggregatorPrice: null,
      category: "Breads",
      imageUrl: "",
      veg: true,
      isAvailable: false,
      sortOrder: 1,
      baseCost: 15,
      hotelProfit: 30,
    };

    const res = await GET(makeReq("m-live"), {
      params: Promise.resolve({ merchantId: "m-live" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockLimitCalls).toEqual([PUBLIC_MENU_QUERY_LIMIT]);
    expect(PUBLIC_MENU_QUERY_LIMIT).toBeLessThanOrEqual(500);

    const json = await res.json();
    expect(json.merchantId).toBe("m-live");
    expect(json.items).toHaveLength(2);
    expect(json.items.map((i: { id: string }) => i.id)).toEqual(["dish-1", "dish-2"]);

    const allowedKeys = [
      "aggregatorPrice",
      "category",
      "description",
      "freshBatchAtMs",
      "id",
      "imageUrl",
      "isAvailable",
      "measureUnit",
      "name",
      "ourPrice",
      "packingZone",
      "purityNote",
      "sortOrder",
      "tasteProfile",
      "veg",
    ];
    for (const item of json.items) {
      expect(Object.keys(item).sort()).toEqual(allowedKeys);
    }

    const serialized = JSON.stringify(json);
    expect(serialized).not.toContain("baseCost");
    expect(serialized).not.toContain("hotelProfit");
    expect(serialized).not.toContain("margin");
    expect(serialized).not.toContain("costPrice");
    expect(serialized).not.toContain("freshBatchToggledAt");
    expect(serialized).not.toContain("secretSupplierNote");
    expect(serialized).not.toContain("INTERNAL-ONLY-COST-CODE");
  });

  it("returns 200 with empty items array when a LIVE branch has no menu items", async () => {
    seedLiveBranch("m-empty");

    const res = await GET(makeReq("m-empty"), {
      params: Promise.resolve({ merchantId: "m-empty" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ merchantId: "m-empty", items: [] });
  });

  it.each([
    [
      "storefront not LIVE",
      {
        storefront: { onboardingStatus: "SUSPENDED" },
        merchant: { onboardingStatus: "LIVE", isFrozen: false, deletedAt: null },
      },
    ],
    [
      "merchant not LIVE",
      {
        storefront: { onboardingStatus: "LIVE" },
        merchant: { onboardingStatus: "PENDING_VERIFICATION", isFrozen: false, deletedAt: null },
      },
    ],
    [
      "merchant isFrozen",
      {
        storefront: { onboardingStatus: "LIVE" },
        merchant: { onboardingStatus: "LIVE", isFrozen: true, deletedAt: null },
      },
    ],
    [
      "merchant deletedAt set",
      {
        storefront: { onboardingStatus: "LIVE" },
        merchant: { onboardingStatus: "LIVE", isFrozen: false, deletedAt: { seconds: 1700000000 } },
      },
    ],
    [
      "storefront missing",
      {
        storefront: null,
        merchant: { onboardingStatus: "LIVE", isFrozen: false, deletedAt: null },
      },
    ],
    [
      "merchant missing",
      {
        storefront: { onboardingStatus: "LIVE" },
        merchant: null,
      },
    ],
    [
      "cross-tenant storefront merchantId mismatch",
      {
        storefront: { merchantId: "other-branch", onboardingStatus: "LIVE" },
        merchant: { onboardingStatus: "LIVE", isFrozen: false, deletedAt: null },
      },
    ],
  ])("returns 404 with no-store and skips menu query when %s", async (_label, fixture) => {
    const id = "m-blocked";
    if (fixture.storefront) mockDocs[`storefronts/${id}`] = fixture.storefront;
    if (fixture.merchant) mockDocs[`merchants/${id}`] = fixture.merchant;
    mockDocs[`merchants/${id}/menus/secret-dish`] = {
      name: "Secret",
      ourPrice: 100,
      baseCost: 50,
      hotelProfit: 50,
      isAvailable: true,
    };

    const res = await GET(makeReq(id), {
      params: Promise.resolve({ merchantId: id }),
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockMenuQueryCalls).toEqual([]);
    expect(await res.json()).toEqual({
      error: "Storefront menu not available",
      code: "STOREFRONT_UNAVAILABLE",
    });
  });

  it.each([
    "",
    "   ",
    " m-1 ",
    ".",
    "..",
    "m-1/menus",
    "m-1\\menus",
    "a".repeat(129),
  ])("returns 400 with no-store for invalid merchantId %j", async (badId) => {
    const res = await GET(makeReq(badId), {
      params: Promise.resolve({ merchantId: badId }),
    });

    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockMenuQueryCalls).toEqual([]);
    expect(await res.json()).toEqual({
      error: "Invalid merchantId",
      code: "INVALID_MERCHANT_ID",
    });
  });

  it("returns generic 500 with no-store without leaking internal Firebase errors", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFirestoreError = new Error(
      "PERMISSION_DENIED: internal-project-123 credentials mismatch"
    );

    const res = await GET(makeReq("m-live"), {
      params: Promise.resolve({ merchantId: "m-live" }),
    });

    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = await res.json();
    expect(json).toEqual({
      error: "Unable to load menu right now",
      code: "INTERNAL_ERROR",
    });
    const serialized = JSON.stringify(json);
    expect(serialized).not.toContain("PERMISSION_DENIED");
    expect(serialized).not.toContain("internal-project-123");
    consoleSpy.mockRestore();
  });
});
