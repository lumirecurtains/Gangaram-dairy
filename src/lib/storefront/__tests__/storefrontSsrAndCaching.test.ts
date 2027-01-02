import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const mockGetDocs = vi.fn();
const mockAdminGet = vi.fn();
const mockVerifyAuth = vi.fn();
const mockDbCollection = vi.fn();

vi.mock("@/lib/contexts", () => ({
  useAuth: () => ({ user: null, claims: null, claimsReady: true, loading: false, logout: vi.fn() }),
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useCart: () => ({
    items: [],
    addItem: vi.fn(),
    removeItem: vi.fn(),
    updateQty: vi.fn(),
  }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  getDocs: (...args: unknown[]) => mockGetDocs(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", () => ({
  getFirestore: () => ({
    collection: (...args: unknown[]) => mockDbCollection(...args),
  }),
}));

vi.mock("firebase-admin/auth", () => ({
  getAuth: () => ({}),
}));

vi.mock("@/lib/api/verifyAuth", () => ({
  verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
}));

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    fill,
    sizes,
    priority,
    className,
  }: {
    src: string;
    alt: string;
    fill?: boolean;
    sizes?: string;
    priority?: boolean;
    className?: string;
  }) =>
    React.createElement("img", {
      src,
      alt,
      "data-next-image": "true",
      "data-fill": fill ? "true" : undefined,
      "data-priority": priority ? "true" : undefined,
      sizes,
      className,
    }),
}));

import { toPublicMenuItemDTO } from "@/lib/storefront/serverStorefrontLoader";
import { CouponSlot } from "@/lib/components/storefront/CouponSlot";
import { MenuItemSkeleton } from "@/lib/components/common/Skeleton";
import { HeroBanner } from "@/lib/components/storefront/HeroBanner";
import { BranchMenuExperience } from "@/lib/components/storefront/BranchMenuExperience";

describe("Stage 5 Batch 1 — SSR Public Menu DTO, Read Reduction, Media/CLS & Health Cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbCollection.mockImplementation((name: string) => {
      if (name === "platformSettings") {
        return {
          doc: () => ({
            get: (...args: unknown[]) => mockAdminGet(...args),
          }),
        };
      }
      if (name === "merchants") {
        return {
          limit: () => ({
            get: async () => ({ docs: [] }),
          }),
        };
      }
      return {
        doc: () => ({ get: async () => ({ exists: false }) }),
        limit: () => ({ get: async () => ({ docs: [] }) }),
      };
    });
  });

  it("toPublicMenuItemDTO returns ONLY the exact 15-field JSON-safe allowlist and strips baseCost, hotelProfit, margin, costPrice, freshBatchToggledAt & internal fields", () => {
    const rawDoc: Record<string, unknown> = {
      name: "Kesar Rasmalai",
      description: "Saffron-infused cottage cheese dumplings",
      ourPrice: 120,
      aggregatorPrice: 165,
      category: "Sweets",
      imageUrl: "https://images.unsplash.com/photo-123.jpg",
      veg: true,
      isAvailable: true,
      sortOrder: 4,
      measureUnit: "250g",
      packingZone: "mithai_box",
      tasteProfile: { sweetSpicy: 10, lightFeast: 35 },
      purityNote: "Pure buffalo milk & Kashmiri kesar",
      freshBatchAt: { toMillis: () => 1710000000000 },
      // Forbidden internal / financial fields
      baseCost: 52,
      hotelProfit: 68,
      margin: 56.6,
      costPrice: 52,
      secretNote: "internal-supplier-id-99",
      updatedAt: { seconds: 1700000000, nanoseconds: 0 },
      freshBatchToggledAt: { seconds: 1710000000, nanoseconds: 0 },
    };

    const dto = toPublicMenuItemDTO("dish-rasmalai", rawDoc);

    expect(Object.keys(dto).sort()).toEqual([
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
    ]);
    expect(dto).toEqual({
      id: "dish-rasmalai",
      name: "Kesar Rasmalai",
      description: "Saffron-infused cottage cheese dumplings",
      ourPrice: 120,
      aggregatorPrice: 165,
      category: "Sweets",
      imageUrl: "https://images.unsplash.com/photo-123.jpg",
      veg: true,
      isAvailable: true,
      sortOrder: 4,
      measureUnit: "250g",
      packingZone: "mithai_box",
      tasteProfile: { sweetSpicy: 10, lightFeast: 35 },
      purityNote: "Pure buffalo milk & Kashmiri kesar",
      freshBatchAtMs: 1710000000000,
    });
    expect("baseCost" in dto).toBe(false);
    expect("hotelProfit" in dto).toBe(false);
    expect("margin" in dto).toBe(false);
    expect("costPrice" in dto).toBe(false);
    expect("secretNote" in dto).toBe(false);
    expect("updatedAt" in dto).toBe(false);
    expect("freshBatchAt" in dto).toBe(false);
    expect("freshBatchToggledAt" in dto).toBe(false);
  });

  it("CouponSlot skips internal Firestore getDocs when coupons prop is provided and renders eligible coupons immediately", () => {
    const html = renderToStaticMarkup(
      React.createElement(CouponSlot, {
        merchantId: "branch-a",
        menuItems: [],
        loading: false,
        coupons: [
          {
            id: "SAVE20",
            discountPercent: 20,
            scope: "global",
            isActive: true,
            usesCount: 0,
            maxUsesTotal: 100,
            maxUsesPerUser: 5,
          },
        ],
      })
    );

    expect(mockGetDocs).not.toHaveBeenCalled();
    expect(html).toContain("20% OFF");
    expect(html).toContain("Code: SAVE20");

    const source = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/components/storefront/CouponSlot.tsx"),
      "utf8"
    );
    expect(source).toContain("if (providedCoupons !== undefined)");
  });

  it("BranchMenuExperience initializes without skeleton flash when initialMenuItems is provided (including empty []) and uses onSnapshot only for storefronts (zero client menu listeners)", () => {
    const populatedHtml = renderToStaticMarkup(
      React.createElement(BranchMenuExperience, {
        merchantId: "branch-a",
        initialStorefront: {
          merchantId: "branch-a",
          name: "Gangaram Panhas",
          slug: "gangaram-panhas",
          city: "Begusarai",
          isOnline: true,
          brandColor: "#BC340E",
          cuisine: "Sweets & Dairy",
          openingHours: "8 AM - 10 PM",
          priceForTwo: 300,
          promoBanner: null,
          onboardingStatus: "LIVE",
        },
        initialMenuItems: [
          {
            id: "dish-1",
            name: "Malai Peda",
            description: "Fresh milk peda",
            ourPrice: 180,
            aggregatorPrice: 220,
            category: "Sweets",
            imageUrl: "https://images.unsplash.com/peda.jpg",
            veg: true,
            isAvailable: true,
            sortOrder: 1,
          },
        ],
      })
    );
    expect(populatedHtml).toContain("Malai Peda");
    expect(populatedHtml).toContain('data-priority="true"');
    expect(populatedHtml).not.toContain("skeleton");

    // Empty SSR menu array ([]) still initializes menuLoading=false (no skeleton flash)
    const emptyHtml = renderToStaticMarkup(
      React.createElement(BranchMenuExperience, {
        merchantId: "branch-a",
        initialMenuItems: [],
      })
    );
    expect(emptyHtml).toContain("No items found");
    expect(emptyHtml).not.toContain("skeleton");

    // Confirm menus use fetchPublicBranchMenu and onSnapshot is used ONLY for public storefronts (2 branches: slug vs doc)
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/components/storefront/BranchMenuExperience.tsx"),
      "utf8"
    );
    const onSnapshotCalls = src.match(/\bonSnapshot\s*\(/g) ?? [];
    expect(onSnapshotCalls.length).toBe(2);
    expect(src).toContain("fetchPublicBranchMenu");
    expect(src).not.toContain("/menus");
    expect(src).toContain("AbortController");
    expect(src).toContain("MENU_REFRESH_DEDUPE_MS");
    expect(src).toContain("Retry");
  });

  it("MenuItemSkeleton variant='vertical' renders aspect-[16/10] matching vertical DishCardShell", () => {
    const verticalHtml = renderToStaticMarkup(
      React.createElement(MenuItemSkeleton, { variant: "vertical" })
    );
    expect(verticalHtml).toContain("aspect-[16/10]");
    expect(verticalHtml).toContain("rounded-2xl");

    const compactHtml = renderToStaticMarkup(React.createElement(MenuItemSkeleton));
    expect(compactHtml).not.toContain("aspect-[16/10]");
    expect(compactHtml).toContain("w-20 h-20");
  });

  it("HeroBanner renders SafeFoodImage (not CSS backgroundImage) for safe HTTPS URLs and rejects unsafe URLs", () => {
    const safeHtml = renderToStaticMarkup(
      React.createElement(HeroBanner, {
        name: "Gangaram Panhas",
        cuisine: "Sweets & Dairy",
        isOnline: true,
        openingHours: "8 AM - 10 PM",
        priceForTwo: 300,
        city: "Begusarai",
        brandColor: "#BC340E",
        promoBanner: "https://images.unsplash.com/hero-sweets.jpg",
      })
    );
    expect(safeHtml).toContain('data-next-image="true"');
    expect(safeHtml).toContain('data-priority="true"');
    expect(safeHtml).toContain('sizes="100vw"');
    expect(safeHtml).not.toContain("background-image");

    for (const unsafeUrl of ["javascript:alert(1)", "http://insecure.example/banner.jpg"]) {
      const unsafeHtml = renderToStaticMarkup(
        React.createElement(HeroBanner, {
          name: "Gangaram Panhas",
          cuisine: "Sweets & Dairy",
          isOnline: true,
          openingHours: null,
          priceForTwo: null,
          city: "Begusarai",
          brandColor: "#BC340E",
          promoBanner: unsafeUrl,
        })
      );
      expect(unsafeHtml).not.toContain("<img");
      expect(unsafeHtml).not.toContain("javascript:");
      expect(unsafeHtml).not.toContain("http://insecure.example");
      expect(unsafeHtml).not.toContain("background-image");
    }
  });

  it("/api/v1/health caches public liveness for 30s with public s-maxage header while keeping ?diagnostic=true strictly private, no-store", async () => {
    vi.resetModules();
    mockAdminGet.mockResolvedValue({
      exists: true,
      data: () => ({ maintenanceMode: false, maintenanceMessage: null }),
    });

    const { GET } = await import("@/app/api/v1/health/route");

    // 1st public liveness call -> hits Firestore once, returns public cache header
    const res1 = await GET(new NextRequest("http://localhost:3000/api/v1/health"));
    expect(res1.status).toBe(200);
    expect(res1.headers.get("Cache-Control")).toBe(
      "public, s-maxage=30, stale-while-revalidate=60"
    );
    expect(mockAdminGet).toHaveBeenCalledTimes(1);

    // 2nd public liveness call within 30s -> served from in-memory TTL cache (zero extra Firestore read)
    const res2 = await GET(new NextRequest("http://localhost:3000/api/v1/health"));
    expect(res2.status).toBe(200);
    expect(res2.headers.get("Cache-Control")).toBe(
      "public, s-maxage=30, stale-while-revalidate=60"
    );
    expect(mockAdminGet).toHaveBeenCalledTimes(1);

    // Unauthenticated / forbidden diagnostic call -> strictly private, no-store
    mockVerifyAuth.mockRejectedValueOnce(new Error("Authorization header missing"));
    const diagUnauth = await GET(
      new NextRequest("http://localhost:3000/api/v1/health?diagnostic=true")
    );
    expect(diagUnauth.status).toBe(403);
    expect(diagUnauth.headers.get("Cache-Control")).toBe("private, no-store");

    // Authenticated non-admin diagnostic call -> 403 + strictly private, no-store
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "customer-1",
      isSuperAdmin: false,
      isSupportAgent: false,
    });
    const diagCustomer = await GET(
      new NextRequest("http://localhost:3000/api/v1/health?diagnostic=true")
    );
    expect(diagCustomer.status).toBe(403);
    expect(diagCustomer.headers.get("Cache-Control")).toBe("private, no-store");

    // Authenticated super_admin diagnostic call -> strictly private, no-store
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "admin-1",
      isSuperAdmin: true,
      isSupportAgent: false,
    });
    const diagAdmin = await GET(
      new NextRequest("http://localhost:3000/api/v1/health?diagnostic=true")
    );
    expect([200, 503]).toContain(diagAdmin.status);
    expect(diagAdmin.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("/api/v1/health returns HTTP 200 with private, no-store on transient Firestore failure and does not poison in-memory cache", async () => {
    vi.resetModules();
    mockAdminGet.mockRejectedValueOnce(new Error("Transient Firestore outage"));
    mockAdminGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        maintenanceMode: true,
        maintenanceMessage: "Scheduled maintenance",
      }),
    });

    const { GET } = await import("@/app/api/v1/health/route");

    // 1st call fails transiently -> HTTP 200 fallback, maintenanceMode: false, private no-store (never CDN-cached)
    const fallbackRes = await GET(new NextRequest("http://localhost:3000/api/v1/health"));
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("Cache-Control")).toBe("private, no-store");
    const fallbackJson = await fallbackRes.json();
    expect(fallbackJson.maintenanceMode).toBe(false);
    expect(mockAdminGet).toHaveBeenCalledTimes(1);

    // 2nd call immediately after -> re-queries Firestore (cache was NOT poisoned) and caches healthy response
    const recoveredRes = await GET(new NextRequest("http://localhost:3000/api/v1/health"));
    expect(recoveredRes.status).toBe(200);
    expect(recoveredRes.headers.get("Cache-Control")).toBe(
      "public, s-maxage=30, stale-while-revalidate=60"
    );
    const recoveredJson = await recoveredRes.json();
    expect(recoveredJson.maintenanceMode).toBe(true);
    expect(recoveredJson.maintenanceMessage).toBe("Scheduled maintenance");
    expect(mockAdminGet).toHaveBeenCalledTimes(2);
  });
});
