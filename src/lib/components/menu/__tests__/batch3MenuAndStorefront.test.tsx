import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  SafeFoodImage,
  classifySafeImageUrl,
  getSafeHttpsImageUrl,
} from "@/lib/components/common/SafeFoodImage";
import { DishCardShell } from "@/lib/components/menu/DishCardShell";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import {
  getFeaturedBadgeLabel,
  isBannerActivationKey,
  mergeLiveStorefrontSnapshot,
  mergeStorefrontLayoutConfig,
  resolveDishBadgeMap,
  sortMenuItemsByOrder,
} from "@/lib/storefront/storefrontHelpers";
import { FeaturedSection } from "@/lib/components/storefront/FeaturedSection";
import { CustomerBanners } from "@/lib/components/storefront/CustomerBanners";
import { RestaurantList } from "@/lib/components/restaurant/RestaurantList";
import { RestaurantCard } from "@/lib/components/restaurant/RestaurantCard";

const mockAddItem = vi.fn();
const mockRemoveItem = vi.fn();
const mockUpdateQty = vi.fn();
const mockGetDocs = vi.fn();

const mockCartState = {
  items: [] as Array<{ itemId: string; qty: number }>,
  addItem: mockAddItem,
  removeItem: mockRemoveItem,
  updateQty: mockUpdateQty,
};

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
  useCart: () => mockCartState,
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  getDocs: (...args: unknown[]) => mockGetDocs(...args),
}));

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    fill,
    sizes,
    className,
  }: {
    src: string;
    alt: string;
    fill?: boolean;
    sizes?: string;
    className?: string;
  }) =>
    React.createElement("img", {
      src,
      alt,
      "data-next-image": "true",
      "data-fill": fill ? "true" : undefined,
      sizes,
      className,
    }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

describe("Batch 3 — SafeFoodImage, DishCardShell, MenuItemCard, Storefront & Grids", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCartState.items = [];
  });

  describe("SafeFoodImage URL validation, host routing & SVG fallback", () => {
    it("allows only valid HTTPS URLs without embedded credentials and routes hosts accurately", () => {
      expect(getSafeHttpsImageUrl("https://images.unsplash.com/photo.jpg")).toBe(
        "https://images.unsplash.com/photo.jpg"
      );
      expect(classifySafeImageUrl("https://images.unsplash.com/photo.jpg")).toEqual({
        kind: "next",
        src: "https://images.unsplash.com/photo.jpg",
      });
      expect(classifySafeImageUrl("https://firebasestorage.googleapis.com/v0/b/a/o/x")).toEqual({
        kind: "next",
        src: "https://firebasestorage.googleapis.com/v0/b/a/o/x",
      });
      expect(classifySafeImageUrl("https://cdn.vendor.example/dish.webp")).toEqual({
        kind: "native",
        src: "https://cdn.vendor.example/dish.webp",
      });

      // Rejected unsafe/malformed/credentialed URLs
      for (const bad of [
        "",
        "   ",
        null,
        undefined,
        "http://example.com/a.jpg",
        "javascript:alert(1)",
        "data:image/png;base64,abc",
        "blob:https://example.com/123",
        "https://user:pass@images.unsplash.com/a.jpg",
        "https://user@example.com/a.jpg",
        "/relative/path.jpg",
        "not a url",
      ]) {
        expect(getSafeHttpsImageUrl(bad)).toBeNull();
        expect(classifySafeImageUrl(bad)).toEqual({ kind: "fallback", src: null });
      }
    });

    it("renders allowlisted host via Next/Image, external HTTPS via lazy native <img>, and invalid URL via loop-free SVG fallback", () => {
      const nextHtml = renderToStaticMarkup(
        React.createElement(SafeFoodImage, {
          src: "https://images.unsplash.com/paneer.jpg",
          alt: "Paneer",
          sizes: "96px",
        })
      );
      expect(nextHtml).toContain('data-next-image="true"');
      expect(nextHtml).toContain('sizes="96px"');

      const nativeHtml = renderToStaticMarkup(
        React.createElement(SafeFoodImage, {
          src: "https://cdn.vendor.example/paneer.jpg",
          alt: "Paneer",
          sizes: "96px",
        })
      );
      expect(nativeHtml).not.toContain('data-next-image="true"');
      expect(nativeHtml).toContain('loading="lazy"');
      expect(nativeHtml).toContain('decoding="async"');

      const fallbackHtml = renderToStaticMarkup(
        React.createElement(SafeFoodImage, {
          src: "javascript:alert(1)",
          alt: "Paneer",
          sizes: "96px",
          fallbackVariant: "veg",
        })
      );
      expect(fallbackHtml).not.toContain("<img");
      expect(fallbackHtml).toContain("<svg");
      expect(fallbackHtml).toContain('role="img"');
    });
  });

  describe("DishCardShell & MenuItemCard variants, badges, sold-out & a11y", () => {
    it("renders vertical (16:10) and compact (96x96) DishCardShell variants with badge, savings, and static Sold Out overlay", () => {
      const verticalHtml = renderToStaticMarkup(
        React.createElement(DishCardShell, {
          name: "Paneer Tikka",
          description: "Smoky tandoor paneer",
          ourPrice: 200,
          aggregatorPrice: 260,
          imageUrl: "https://cdn.example.com/paneer.jpg",
          veg: true,
          isAvailable: true,
          badgeLabel: "Bestseller",
          variant: "vertical",
          actionSlot: React.createElement("button", { type: "button" }, "Add"),
        })
      );
      expect(verticalHtml).toContain("aspect-[16/10]");
      expect(verticalHtml).toContain("Bestseller");
      expect(verticalHtml).toContain("Save ₹60");
      expect(verticalHtml).toContain('aria-label="Vegetarian"');

      const compactSoldOutHtml = renderToStaticMarkup(
        React.createElement(DishCardShell, {
          name: "Chicken Biryani",
          ourPrice: 280,
          veg: false,
          isAvailable: false,
          variant: "compact",
          actionSlot: React.createElement("button", { type: "button", disabled: true }, "Unavailable"),
        })
      );
      expect(compactSoldOutHtml).toContain("w-24 h-24");
      expect(compactSoldOutHtml).toContain("sold-out-stripes");
      expect(compactSoldOutHtml).toContain("Sold Out");
      expect(compactSoldOutHtml).toContain('aria-label="Non-vegetarian"');
    });

    it("renders MenuItemCard with 44px accessible controls for Add and quantity stepper", () => {
      const addHtml = renderToStaticMarkup(
        React.createElement(MenuItemCard, {
          itemId: "item-1",
          name: "Dal Makhani",
          description: "Slow cooked lentils",
          ourPrice: 180,
          aggregatorPrice: 220,
          category: "Mains",
          imageUrl: "",
          veg: true,
          merchantId: "m-1",
          merchantName: "Gangaram",
          variant: "vertical",
          badgeLabel: "Chef's Pick",
        })
      );
      expect(addHtml).toContain('id="product-item-1"');
      expect(addHtml).toContain("min-h-[44px]");
      expect(addHtml).toContain('type="button"');
      expect(addHtml).toContain('aria-label="Add Dal Makhani to cart"');
      expect(addHtml).toContain("Chef&#x27;s Pick");

      mockCartState.items = [{ itemId: "item-1", qty: 2 }];
      const qtyHtml = renderToStaticMarkup(
        React.createElement(MenuItemCard, {
          itemId: "item-1",
          name: "Dal Makhani",
          description: "Slow cooked lentils",
          ourPrice: 180,
          aggregatorPrice: null,
          category: "Mains",
          imageUrl: "",
          veg: true,
          merchantId: "m-1",
          merchantName: "Gangaram",
        })
      );
      expect(qtyHtml).toContain('aria-label="Decrease quantity of Dal Makhani"');
      expect(qtyHtml).toContain('aria-label="Increase quantity of Dal Makhani"');
      expect(qtyHtml).toContain("min-w-[44px] min-h-[44px]");
    });
  });

  describe("Storefront helpers — OWNER-D2 badges, SSR snapshot merge & sortOrder", () => {
    it("maps verified FeaturedSection.sectionType values and resolves deterministic max-1 badge per dish", () => {
      expect(getFeaturedBadgeLabel("best_seller")).toBe("Bestseller");
      expect(getFeaturedBadgeLabel("chefs_recommendation")).toBe("Chef's Pick");
      expect(getFeaturedBadgeLabel("todays_special")).toBe("Today's Special");
      expect(getFeaturedBadgeLabel("trending")).toBe("Trending");
      expect(getFeaturedBadgeLabel("custom")).toBeNull();
      expect(getFeaturedBadgeLabel("unknown")).toBeNull();

      const map = resolveDishBadgeMap([
        { id: "s-low", name: "Low", sectionType: "best_seller", itemIds: ["d1"], priority: 1, isActive: true },
        { id: "s-high", name: "High", sectionType: "trending", itemIds: ["d1", "d2"], priority: 10, isActive: true },
        { id: "s-tie-a", name: "Tie Chef", sectionType: "chefs_recommendation", itemIds: ["d3"], priority: 5, isActive: true },
        { id: "s-tie-b", name: "Tie Best", sectionType: "best_seller", itemIds: ["d3"], priority: 5, isActive: true },
        { id: "s-inactive", name: "Off", sectionType: "best_seller", itemIds: ["d4"], priority: 100, isActive: false },
        { id: "s-custom", name: "Custom", sectionType: "custom", itemIds: ["d4"], priority: 50, isActive: true },
      ]);

      // d1 wins by higher priority (10 > 1)
      expect(map.d1).toBe("Trending");
      expect(map.d2).toBe("Trending");
      // d3 ties on priority (5 == 5) -> best_seller beats chefs_recommendation
      expect(map.d3).toBe("Bestseller");
      // inactive and custom sections never produce badges
      expect(map.d4).toBeUndefined();
    });

    it("preserves SSR platform defaults and ratings during live Firestore snapshot updates", () => {
      const platformDefaults = {
        bannersEnabled: false,
        couponsEnabled: true,
        featuredEnabled: false,
      };

      const initial = {
        id: "m-1",
        merchantId: "m-1",
        name: "Gangaram",
        averageRating: 4.7,
        reviewCount: 42,
        layoutConfig: mergeStorefrontLayoutConfig(undefined, platformDefaults),
      };

      expect(initial.layoutConfig.showHeroBanner).toBe(false);
      expect(initial.layoutConfig.showFeaturedSection).toBe(false);

      // Live snapshot omits layoutConfig and rating fields
      const updated = mergeLiveStorefrontSnapshot(
        initial,
        "m-1",
        { name: "Gangaram Updated", isOnline: true },
        platformDefaults
      );

      expect(updated.layoutConfig?.showHeroBanner).toBe(false);
      expect(updated.layoutConfig?.showFeaturedSection).toBe(false);
      expect(updated.averageRating).toBe(4.7);
      expect(updated.reviewCount).toBe(42);
      expect(updated.merchantId).toBe("m-1");
    });

    it("sorts menu items safely when sortOrder is undefined, null, or non-numeric", () => {
      const sorted = sortMenuItemsByOrder([
        { id: "c", sortOrder: 3 },
        { id: "a", sortOrder: undefined },
        { id: "b", sortOrder: -1 },
        { id: "d", sortOrder: "not-a-num" },
      ]);
      expect(sorted.map((x) => x.id)).toEqual(["b", "a", "d", "c"]);
    });
  });

  describe("FeaturedSection, CustomerBanners & RestaurantList markup", () => {
    it("renders FeaturedSection from preloaded sections without triggering extra Firestore reads", () => {
      const html = renderToStaticMarkup(
        React.createElement(FeaturedSection, {
          merchantId: "m-1",
          merchantName: "Gangaram",
          loading: false,
          sections: [
            {
              id: "sec-1",
              name: "Chef Picks",
              sectionType: "chefs_recommendation",
              itemIds: ["item-1"],
              priority: 5,
              isActive: true,
            },
          ],
          menuItems: [
            {
              id: "item-1",
              name: "Shahi Paneer",
              description: "Rich gravy",
              ourPrice: 220,
              aggregatorPrice: 280,
              category: "Mains",
              imageUrl: "",
              veg: true,
              isAvailable: true,
            },
          ],
        })
      );

      expect(mockGetDocs).not.toHaveBeenCalled();
      expect(html).toContain("Chef Picks");
      expect(html).toContain("Chef&#x27;s Pick");
      expect(html).toContain("aspect-[16/10]");
    });

    it("renders CustomerBanners with accessible button role, SafeFoodImage, and Enter/Space key contract", () => {
      expect(isBannerActivationKey("Enter")).toBe(true);
      expect(isBannerActivationKey(" ")).toBe(true);
      expect(isBannerActivationKey("Escape")).toBe(false);

      const html = renderToStaticMarkup(
        React.createElement(CustomerBanners, {
          banners: [
            {
              id: "b-1",
              title: "Festive Combo",
              subtitle: "Flat 20% off",
              imageUrl: "javascript:alert(1)",
              ctaLabel: "Explore",
              linkType: "category",
              linkTarget: "Combos",
              bannerType: "promotional",
            },
          ],
          onBannerClick: vi.fn(),
        })
      );
      expect(html).toContain('role="button"');
      expect(html).toContain('tabindex="0"');
      expect(html).not.toContain("javascript:alert");
      expect(html).toContain("Festive Combo");
    });

    it("renders RestaurantList with 1/2/3/4-column responsive grid including 2xl:grid-cols-4 and SafeFoodImage on RestaurantCard", () => {
      const listHtml = renderToStaticMarkup(React.createElement(RestaurantList));
      expect(listHtml).toContain("grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4");

      const cardHtml = renderToStaticMarkup(
        React.createElement(RestaurantCard, {
          id: "m-1",
          name: "Gangaram Dairy",
          slug: "gangaram-dairy",
          city: "Begusarai",
          isOnline: true,
          promoBanner: "https://cdn.vendor.example/banner.jpg",
        })
      );
      expect(cardHtml).toContain('src="https://cdn.vendor.example/banner.jpg"');
      expect(cardHtml).toContain('loading="lazy"');
    });

    it("F-004 & F-017: enforces 2xl:grid-cols-4 responsive grids, centered storefront containers, and 44px Back link on RestaurantPageClient", async () => {
      const fs = await import("node:fs");
      const path = await import("node:path");

      const branchExpSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/components/storefront/BranchMenuExperience.tsx"),
        "utf8"
      );
      expect(branchExpSrc).toContain(
        "grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5 sm:gap-5"
      );

      const homeSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/page.tsx"),
        "utf8"
      );
      expect(homeSrc).toContain("max-w-5xl 2xl:max-w-6xl");
      expect(homeSrc).toContain(
        "grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5 sm:gap-5"
      );

      const restaurantClientSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/h/[slug]/RestaurantPageClient.tsx"),
        "utf8"
      );
      expect(restaurantClientSrc).toContain("max-w-5xl 2xl:max-w-6xl");
      expect(restaurantClientSrc).toContain('backHref="/"');

      const topBarSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/components/storefront/StorefrontTopBar.tsx"),
        "utf8"
      );
      expect(topBarSrc).toContain('aria-label="Back to home"');
      expect(topBarSrc).toContain("min-w-[44px] min-h-[44px]");
    });
  });
});
