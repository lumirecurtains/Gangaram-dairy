import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  computePlateSlotLayout,
  getBoxVesselVisual,
} from "@/lib/storefront/plateComposerHelpers";

const mockCartState = {
  items: [] as Array<{
    itemId: string;
    name: string;
    ourPrice: number;
    aggregatorPrice: number | null;
    qty: number;
  }>,
  merchantId: null as string | null,
  itemCount: 0,
  subTotal: 0,
  totalSavings: undefined as number | undefined,
  addItem: vi.fn(),
  addItems: vi.fn(),
  removeItem: vi.fn(),
  updateQty: vi.fn(),
  openCartDrawer: vi.fn(),
};

let mockAdaptiveControl = {
  tier: "cinema" as "light" | "signature" | "cinema" | "flagship",
  detectedTier: "cinema" as "light" | "signature" | "cinema" | "flagship",
  override: "auto" as "auto" | "light" | "signature" | "cinema" | "flagship",
  reducedMotion: false,
  setOverride: vi.fn(),
};

vi.mock("@/lib/contexts", () => ({
  useCart: () => mockCartState,
  useAuth: () => ({ user: null, claims: null, claimsReady: true, loading: false, logout: vi.fn() }),
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

vi.mock("@/lib/hooks/useAdaptiveTier", () => ({
  useAdaptiveTierControl: () => mockAdaptiveControl,
  useAdaptiveTier: () => mockAdaptiveControl.tier,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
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

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    className,
    priority,
    sizes,
  }: {
    src: string;
    alt: string;
    className?: string;
    priority?: boolean;
    sizes?: string;
  }) =>
    React.createElement("img", {
      src,
      alt,
      className,
      sizes,
      "data-next-image": "true",
      "data-priority": priority ? "true" : undefined,
    }),
}));

import { PlateStudioComposer } from "@/lib/components/storefront/PlateStudioComposer";
import { QuickAddSheet } from "@/lib/components/storefront/QuickAddSheet";
import { StorefrontTopBar } from "@/lib/components/storefront/StorefrontTopBar";
import { RestaurantSearch } from "@/lib/components/storefront/RestaurantSearch";
import { CategoryTabs } from "@/lib/components/menu/CategoryTabs";
import { DishCardShell } from "@/lib/components/menu/DishCardShell";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import { HeroBanner } from "@/lib/components/storefront/HeroBanner";
import { FloatingCartButton } from "@/lib/components/cart/FloatingCartButton";
import { BottomNav } from "@/lib/components/layout/BottomNav";

const SAMPLE_MENU = [
  {
    id: "paneer-1",
    name: "Shahi Paneer",
    description: "Rich cottage cheese curry",
    ourPrice: 220,
    aggregatorPrice: 280,
    category: "Mains",
    imageUrl: "https://images.unsplash.com/paneer.jpg",
    veg: true,
    isAvailable: true,
    sortOrder: 1,
  },
  {
    id: "naan-1",
    name: "Butter Naan (2 pcs)",
    ourPrice: 60,
    category: "Breads",
    imageUrl: "https://images.unsplash.com/naan.jpg",
    veg: true,
    isAvailable: true,
    sortOrder: 2,
  },
  {
    id: "lassi-1",
    name: "Mango Lassi",
    ourPrice: 90,
    category: "Beverages",
    imageUrl: "https://images.unsplash.com/lassi.jpg",
    veg: true,
    isAvailable: true,
    sortOrder: 3,
  },
  {
    id: "kaju-1",
    name: "Kaju Katli (250g)",
    description: "Pure cashew sweet",
    ourPrice: 250,
    aggregatorPrice: 310,
    category: "Sweets",
    imageUrl: "https://images.unsplash.com/kaju.jpg",
    veg: true,
    isAvailable: true,
    sortOrder: 4,
    measureUnit: "250g",
    packingZone: "mithai_box" as const,
  },
];

describe("Stage 5 Reset Step 2 — Ultra-Clean video_1.mp4 UI & 6-Beat Plate-to-Box Cinema", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCartState.items = [];
    mockCartState.merchantId = null;
    mockCartState.itemCount = 0;
    mockCartState.subTotal = 0;
    mockCartState.totalSavings = undefined;
    mockAdaptiveControl = {
      tier: "cinema",
      detectedTier: "cinema",
      override: "auto",
      reducedMotion: false,
      setOverride: vi.fn(),
    };
  });

  it("getBoxVesselVisual matches cream-gold mithai box, warm kraft meal/snack boxes, and dynamic merchantName", () => {
    const mithai = getBoxVesselVisual("mithai_velvet_box", "Panhas Flagship");
    expect(mithai.surfaceBg).toBe("#F7F1E3");
    expect(mithai.lidBg).toBe("#FBF7EE");
    expect(mithai.accentHex).toBe("#B8893A");
    expect(mithai.lidBrandText).toBe("Panhas Flagship");

    const kraft = getBoxVesselVisual("hot_thermal_box", "   ");
    expect(kraft.surfaceBg).toBe("#CCA777");
    expect(kraft.lidBg).toBe("#D8B88C");
    expect(kraft.lidBrandText).toBe("Fresh Kitchen");

    const chilled = getBoxVesselVisual("chilled_dairy_caddy", "Begusarai Kitchen");
    expect(chilled.surfaceBg).toBe("#E8F1F5");
    expect(chilled.lidBg).toBe("#F2F8FB");
  });

  it("PlateStudioComposer renders creamy porcelain Beat 1, dynamic merchantName, obsidian pill CTA, browse-only guard, and session-locked tier", () => {
    const html = renderToStaticMarkup(
      React.createElement(PlateStudioComposer, {
        heroItem: SAMPLE_MENU[3],
        allMenuItems: SAMPLE_MENU,
        merchantId: "branch-a",
        merchantName: "Panhas Heritage Kitchen",
        orderingDisabled: true,
        onClose: vi.fn(),
        onSealedConfirm: vi.fn(),
      })
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("porcelain-stage");
    expect(html).toContain("Panhas Heritage Kitchen");
    expect(html).toContain("250g");
    expect(html).toContain("1 pack");
    expect(html).toContain("2 packs");
    expect(html).toContain("3 packs");
    expect(html).toContain("4 packs");
    expect(html).toContain("1 × 250g = 250g");
    expect(html).toContain("Start Pairing");
    expect(html).not.toContain("Add to cart");
    expect(html).toContain("bg-[#181512]");
    expect(html).toContain("Direct savings ₹60");
    expect(html).not.toContain("<audio");

    const src = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/lib/components/storefront/PlateStudioComposer.tsx"
      ),
      "utf8"
    );
    expect(src).toContain("useRef<AdaptiveTier>(sessionTier ?? hookTier)");
    expect(src).toContain('prevOverflow === "hidden" ? "" : prevOverflow');
    expect(src).toContain("Select Location to Order");
    expect(src).toContain("plate-slow-reveal");
    expect(src).toContain("plate-pedestal-rise");
    expect(src).toContain("box-launch-up");
    expect(src).toContain("/studio/vessels/ceramic-plate.png");
    expect(src).toContain("/studio/vessels/kraft-box-open.png");
    expect(src).toContain("/studio/vessels/mithai-box-open.png");
    // Bug #1 regression: outer medallion wrapper must NOT have overflow-hidden so ×N badge is never clipped
    expect(src).toContain("absolute -top-1 -right-1 z-30");

    // Bug #2 regression: 3-item on-plate polar layout keeps generous spacing between medallions
    const layout3 = computePlateSlotLayout([
      { itemId: "a", name: "Butter Chicken", category: "Mains" },
      { itemId: "b", name: "Butter Naan", category: "Breads" },
      { itemId: "c", name: "Rasmalai", category: "Sweets" },
    ]);
    expect(layout3.onPlateSlots).toHaveLength(3);
    const [p0, p1, p2] = layout3.onPlateSlots;
    expect(Math.hypot(p0.xPct - p1.xPct, p0.yPct - p1.yPct)).toBeGreaterThanOrEqual(30);
    expect(Math.hypot(p0.xPct - p2.xPct, p0.yPct - p2.yPct)).toBeGreaterThanOrEqual(30);
    expect(Math.hypot(p1.xPct - p2.xPct, p1.yPct - p2.yPct)).toBeGreaterThanOrEqual(35);

    // Regression: when freshly mounted composer's own hook starts on SSR default "light",
    // passing sessionTier="cinema" from already-mounted parent enables cinema motion classes.
    mockAdaptiveControl.tier = "light";
    mockAdaptiveControl.reducedMotion = false;
    const sessionCinemaHtml = renderToStaticMarkup(
      React.createElement(PlateStudioComposer, {
        heroItem: SAMPLE_MENU[0],
        allMenuItems: SAMPLE_MENU,
        merchantId: "branch-a",
        merchantName: "Panhas Heritage Kitchen",
        sessionTier: "cinema",
        onClose: vi.fn(),
        onSealedConfirm: vi.fn(),
      })
    );
    expect(sessionCinemaHtml).toContain("plate-medallion-enter");
    expect(sessionCinemaHtml).toContain("plate-slow-reveal");
    expect(sessionCinemaHtml).toContain("backdrop-blur-xs");

    // Gear 1 / reducedMotion renders static without motion classes
    mockAdaptiveControl.tier = "light";
    mockAdaptiveControl.reducedMotion = true;
    const staticHtml = renderToStaticMarkup(
      React.createElement(PlateStudioComposer, {
        heroItem: SAMPLE_MENU[0],
        allMenuItems: SAMPLE_MENU,
        merchantId: "branch-a",
        merchantName: "Panhas Heritage Kitchen",
        onClose: vi.fn(),
        onSealedConfirm: vi.fn(),
      })
    );
    expect(staticHtml).not.toContain("plate-medallion-enter");
    expect(staticHtml).not.toContain("plate-slow-reveal");
    expect(staticHtml).not.toContain("plate-carousel-enter-");
    expect(staticHtml).not.toContain("backdrop-blur-xs");
  });

  it("QuickAddSheet (Gear 1 light), video_minimal cards, StorefrontTopBar, RestaurantSearch & CategoryTabs enforce exact video_1.mp4 cleanliness", () => {
    const quickHtml = renderToStaticMarkup(
      React.createElement(QuickAddSheet, {
        item: SAMPLE_MENU[3],
        merchantId: "branch-a",
        merchantName: "Panhas Heritage Kitchen",
        onClose: vi.fn(),
        onConfirmAdded: vi.fn(),
      })
    );
    expect(quickHtml).toContain('role="dialog"');
    expect(quickHtml).toContain("250g");
    expect(quickHtml).toContain("1 pack");
    expect(quickHtml).toContain("2 packs");
    expect(quickHtml).toContain("1 × 250g = 250g");
    expect(quickHtml).toContain("Add to cart");
    expect(quickHtml).not.toContain("backdrop-blur");

    // Sold-out dish disables Beat 1 CTA immediately with "Currently Unavailable"
    const soldOutPlateHtml = renderToStaticMarkup(
      React.createElement(PlateStudioComposer, {
        heroItem: { ...SAMPLE_MENU[0], isAvailable: false },
        allMenuItems: SAMPLE_MENU,
        merchantId: "branch-a",
        merchantName: "Panhas Heritage Kitchen",
        onClose: vi.fn(),
        onSealedConfirm: vi.fn(),
      })
    );
    expect(soldOutPlateHtml).toContain("Currently Unavailable");
    expect(soldOutPlateHtml).toContain("disabled");

    // QuickAddSheet uses useFocusTrap
    const quickSrc = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/lib/components/storefront/QuickAddSheet.tsx"
      ),
      "utf8"
    );
    expect(quickSrc).toContain("useFocusTrap(dialogRef, true)");

    // video_minimal card has ZERO "+" / "-" buttons, preserves accessible VegIndicator & unavailable label
    mockCartState.items = [
      {
        itemId: "kaju-1",
        name: "Kaju Katli (250g)",
        ourPrice: 250,
        aggregatorPrice: 310,
        qty: 2,
      },
    ];
    const minimalCardHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        itemId: "kaju-1",
        merchantId: "m1",
        merchantName: "Panhas Kitchen",
        name: "Kaju Katli (250g)",
        description: "Pure cashew sweet",
        ourPrice: 250,
        aggregatorPrice: 310,
        category: "Sweets",
        imageUrl: "https://images.unsplash.com/kaju.jpg",
        veg: true,
        isAvailable: true,
        cardStyle: "video_minimal",
        measureUnit: "250g",
        packingZone: "mithai_box",
        onInspect: vi.fn(),
      })
    );
    expect(minimalCardHtml).toContain("500g");
    expect(minimalCardHtml).toContain("rounded-[24px]");
    expect(minimalCardHtml).not.toContain("Save ₹60");
    expect(minimalCardHtml).not.toContain("Decrease quantity");
    expect(minimalCardHtml).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*<button\b/i);

    const searchHtml = renderToStaticMarkup(
      React.createElement(RestaurantSearch, {
        onSearch: vi.fn(),
        dietaryFilter: "all",
        onChangeDietary: vi.fn(),
        sortBy: "recommended",
        onChangeSort: vi.fn(),
      })
    );
    expect(searchHtml).toContain("Search the menu...");
    expect(searchHtml).toContain('aria-label="Filter and sort menu"');
    expect(searchHtml).toContain('aria-haspopup="dialog"');

    const activeFilterHtml = renderToStaticMarkup(
      React.createElement(RestaurantSearch, {
        onSearch: vi.fn(),
        dietaryFilter: "veg",
        onChangeDietary: vi.fn(),
        sortBy: "price_asc",
        onChangeSort: vi.fn(),
      })
    );
    expect(activeFilterHtml).toContain("Pure Veg · Price: Low to High");
    expect(activeFilterHtml).toContain("bg-[#146C32]");

    const catHtml = renderToStaticMarkup(
      React.createElement(CategoryTabs, {
        categories: ["Sweets", "Mains"],
        selected: null,
        onSelect: vi.fn(),
      })
    );
    expect(catHtml).toContain("bg-[#181512]");
    expect(catHtml).toContain(">All<");
    expect(catHtml).toContain(">Sweets<");

    const topHtml = renderToStaticMarkup(
      React.createElement(StorefrontTopBar, {
        locationStatus: "unset",
        onOpenLocationPicker: vi.fn(),
      })
    );
    expect(topHtml).toContain("Gangaram");
    expect(topHtml).toContain("Select location");
  });

  it("DishCardShell & MenuItemCard keep 0 contexts, sibling onInspect with focus ring, zero nested buttons, F-012 & minimal monochrome stepper", () => {
    const shellSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/components/menu/DishCardShell.tsx"),
      "utf8"
    );
    expect(shellSrc).not.toContain("@/lib/contexts");
    expect(shellSrc).not.toContain("useAdaptiveTier");
    expect(shellSrc).not.toContain("purityNote");
    expect(shellSrc).not.toContain("freshBatchLabel");

    const cardHtml = renderToStaticMarkup(
      React.createElement(DishCardShell, {
        id: "product-kaju-1",
        name: "Kaju Katli",
        description: "Pure cashew sweet",
        ourPrice: 250,
        aggregatorPrice: 310,
        veg: true,
        isAvailable: true,
        badgeLabel: "Bestseller",
        onInspect: vi.fn(),
        variant: "vertical",
        actionSlot: React.createElement("button", { type: "button" }, "Add"),
      })
    );
    expect(cardHtml).toContain('aria-label="Explore Kaju Katli"');
    expect(cardHtml).toContain("focus-visible:ring-2");
    expect(cardHtml).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*<button\b/i);

    mockCartState.items = [
      {
        itemId: "kaju-1",
        name: "Kaju Katli (250g)",
        ourPrice: 250,
        aggregatorPrice: 310,
        qty: 2,
      },
    ];
    const menuHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        itemId: "kaju-1",
        merchantId: "m1",
        merchantName: "Panhas Kitchen",
        name: "Kaju Katli (250g)",
        description: "Pure cashew sweet",
        ourPrice: 250,
        aggregatorPrice: 310,
        category: "Sweets",
        imageUrl: "https://images.unsplash.com/kaju.jpg",
        veg: true,
        isAvailable: true,
        measureUnit: "250g",
        packingZone: "mithai_box",
        onInspect: vi.fn(),
      })
    );
    expect(menuHtml).toContain("500g");
    expect(menuHtml).toContain('aria-label="Decrease quantity of Kaju Katli (250g)"');
    expect(menuHtml).toContain('aria-label="Increase quantity of Kaju Katli (250g)"');
    expect(menuHtml).toContain("min-w-[44px] min-h-[44px]");

    const menuSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/components/menu/MenuItemCard.tsx"),
      "utf8"
    );
    expect(menuSrc).not.toContain("openCartDrawer");
    expect(menuSrc).not.toContain("BrassUnitDial");
    expect(menuSrc).toContain("imageUrl,");
    expect(menuSrc).toContain("veg,");
  });

  it("HeroBanner uses #1E1916 fallback, unconditional WCAG dark scrim, text-white/90, and zero Halwai Fresh Out chrome", () => {
    const html = renderToStaticMarkup(
      React.createElement(HeroBanner, {
        name: "Panhas Kitchen",
        cuisine: "Sweets & Dairy",
        isOnline: true,
        openingHours: "8 AM - 10 PM",
        priceForTwo: 300,
        city: "Begusarai",
        brandColor: null,
        promoBanner: null,
      })
    );

    expect(html).toContain("#1E1916");
    expect(html).toContain("from-black/80 via-black/65 to-black/60");
    expect(html).toContain("text-white/90");
    expect(html).not.toContain("text-white/60");
    expect(html).not.toContain("Fresh Out");
  });

  it("FloatingCartButton and floating BottomNav keep accessible controls, rounded pill silhouette & safe savings fallback", () => {
    mockCartState.items = [
      {
        itemId: "kaju-1",
        name: "Kaju Katli (250g)",
        ourPrice: 250,
        aggregatorPrice: 310,
        qty: 2,
      },
    ];
    mockCartState.itemCount = 2;
    mockCartState.subTotal = 500;

    const pillHtml = renderToStaticMarkup(React.createElement(FloatingCartButton));
    expect(pillHtml).toContain('type="button"');
    expect(pillHtml).toContain('aria-label="Open cart, 2 items, subtotal ₹500"');
    expect(pillHtml).toContain("bg-[#181512]");
    expect(pillHtml).toContain("bg-[#146C32] text-white");
    expect(pillHtml).toContain("Saved ₹120");
    expect(pillHtml).toContain("overflow-hidden");

    const dockHtml = renderToStaticMarkup(React.createElement(BottomNav));
    expect(dockHtml).toContain('aria-label="Bottom navigation"');
    expect(dockHtml).toContain("rounded-full");
    expect(dockHtml).toContain("min-w-[44px] min-h-[44px]");
    expect(dockHtml).not.toContain("text-[10px]");
  });

  it("BranchMenuExperience & globals.css enforce lazy loading with loading fallback, 2-col mobile grid, storefront-only onSnapshot calls, zero clutter & clean reduced-motion", () => {
    const branchSrc = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/lib/components/storefront/BranchMenuExperience.tsx"
      ),
      "utf8"
    );
    expect(branchSrc).toContain("next/dynamic");
    expect(branchSrc).toContain("loading: () =>");
    expect(branchSrc).toContain("QuickAddSheet");
    expect(branchSrc).toContain("grid-cols-2");
    expect(branchSrc).toContain("top-island-enter");
    expect((branchSrc.match(/\bonSnapshot\s*\(/g) ?? []).length).toBe(2);
    expect(branchSrc).toContain("fetchPublicBranchMenu");
    expect(branchSrc).not.toContain("<HeroBanner");
    expect(branchSrc).not.toContain("<PriceComparison");
    expect(branchSrc).not.toContain("TasteCompass");
    expect(branchSrc).not.toContain("INLINE_CRAVING_PRESETS");
    expect(branchSrc).not.toContain("Open Taste Compass");
    expect(branchSrc).not.toContain("nowMs");

    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    const reducedBlocks =
      css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? [];
    expect(reducedBlocks).toHaveLength(1);
    expect(css).not.toContain("--brass-rail");
    expect(css).not.toContain(".hero-specular-edge");
    expect(css).not.toContain(".hero-mood-surface");

    const medallionMatch = css.match(
      /@keyframes\s+plate-medallion-enter\s*\{([\s\S]*?)\}/
    );
    expect(medallionMatch).not.toBeNull();
    expect(medallionMatch![1]).not.toContain("-50%");

    // Zero forbidden low-contrast classes or text-[10px] across Step 2 & video_1.mp4 UI files
    const step2Files = [
      "src/lib/components/storefront/PlateStudioComposer.tsx",
      "src/lib/components/storefront/QuickAddSheet.tsx",
      "src/lib/components/storefront/StorefrontTopBar.tsx",
      "src/lib/components/storefront/RestaurantSearch.tsx",
      "src/lib/components/menu/CategoryTabs.tsx",
      "src/lib/components/menu/DishCardShell.tsx",
      "src/lib/components/menu/MenuItemCard.tsx",
      "src/lib/components/storefront/HeroBanner.tsx",
      "src/lib/components/storefront/BranchMenuExperience.tsx",
      "src/lib/components/cart/FloatingCartButton.tsx",
      "src/lib/components/layout/BottomNav.tsx",
      "src/app/page.tsx",
    ];
    for (const rel of step2Files) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src, rel).not.toContain("bg-emerald-600");
      expect(src, rel).not.toContain("text-amber-600");
      expect(src, rel).not.toContain("text-pink-600");
      expect(src, rel).not.toContain("#ec4899");
      expect(src, rel).not.toContain("text-[10px]");
    }
  });

  it("SPG-2A & SPG-2B: customer components & DTOs contain zero baseCost/hotelProfit properties or cart payloads", () => {
    for (const rel of [
      "src/lib/components/menu/MenuItemCard.tsx",
      "src/lib/components/storefront/QuickAddSheet.tsx",
      "src/lib/components/storefront/PlateStudioComposer.tsx",
      "src/lib/components/storefront/BranchMenuExperience.tsx",
      "src/lib/components/storefront/FeaturedSection.tsx",
      "src/lib/order/reorderHelpers.ts",
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src, rel).not.toContain("baseCost");
      expect(src, rel).not.toContain("hotelProfit");
    }

    const cartSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/contexts/CartContext.tsx"),
      "utf8"
    );
    const cartItemBlock = cartSrc.slice(
      cartSrc.indexOf("export interface CartItem"),
      cartSrc.indexOf("export type MerchantSwitchSource")
    );
    expect(cartItemBlock).not.toContain("baseCost");
    expect(cartItemBlock).not.toContain("hotelProfit");
    expect(cartSrc).not.toMatch(/\b(?:baseCost|hotelProfit)\s*:/);

    const togetherHelpersSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/together/togetherHelpers.ts"),
      "utf8"
    );
    const ifaceBlock = togetherHelpersSrc.slice(
      togetherHelpersSrc.indexOf("export interface TogetherMenuItem"),
      togetherHelpersSrc.indexOf("export type CravingKey")
    );
    expect(ifaceBlock).not.toContain("baseCost");
    expect(ifaceBlock).not.toContain("hotelProfit");
  });
});
