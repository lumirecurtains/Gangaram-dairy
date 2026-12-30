import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  buildPackStepOptions,
  buildPairingTabs,
  computePlateSlotLayout,
  getBoxVesselVisual,
} from "@/lib/storefront/plateComposerHelpers";

const mockCartState = {
  items: [] as Array<{
    itemId: string;
    name: string;
    ourPrice: number;
    aggregatorPrice: number | null;
    baseCost: number;
    hotelProfit: number;
    qty: number;
  }>,
  merchantId: null as string | null,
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
  useAuth: () => ({ user: null, claims: null, loading: false, logout: vi.fn() }),
}));

vi.mock("@/lib/hooks/useAdaptiveTier", () => ({
  useAdaptiveTierControl: () => mockAdaptiveControl,
  useAdaptiveTier: () => mockAdaptiveControl.tier,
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

import { DishCardShell } from "@/lib/components/menu/DishCardShell";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import { HeroBanner } from "@/lib/components/storefront/HeroBanner";
import { PlateStudioComposer } from "@/lib/components/storefront/PlateStudioComposer";
import { TasteCompassSheet } from "@/lib/components/storefront/TasteCompassSheet";

const SAMPLE_MENU = [
  {
    id: "hero-paneer",
    name: "Shahi Paneer",
    description: "Creamy cottage cheese gravy",
    ourPrice: 220,
    aggregatorPrice: 280,
    category: "Mains",
    imageUrl: "https://images.unsplash.com/paneer.jpg",
    veg: true,
    isAvailable: true,
    sortOrder: 1,
    purityNote: "Fresh house-churned paneer",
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
    ourPrice: 250,
    aggregatorPrice: 310,
    category: "Sugar-Free Winter Exclusives",
    imageUrl: "https://images.unsplash.com/kaju.jpg",
    veg: true,
    isAvailable: true,
    sortOrder: 4,
    measureUnit: "250g",
    packingZone: "mithai_box" as const,
  },
  {
    id: "samosa-1",
    name: "Punjabi Samosa (2 pcs)",
    ourPrice: 40,
    category: "Snacks",
    imageUrl: "https://images.unsplash.com/samosa.jpg",
    veg: true,
    isAvailable: true,
    sortOrder: 5,
  },
  {
    id: "sold-out-1",
    name: "Sold Out Jalebi",
    ourPrice: 120,
    category: "Sweets",
    imageUrl: "",
    veg: true,
    isAvailable: false,
    sortOrder: 6,
  },
];

describe("Stage 5 Batch 3B-1 — Plate-to-Box Cinema, Smart Medallions, Taste Compass & DishCardShell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCartState.items = [];
    mockCartState.merchantId = null;
    mockAdaptiveControl = {
      tier: "cinema",
      detectedTier: "cinema",
      override: "auto",
      reducedMotion: false,
      setOverride: vi.fn(),
    };
  });

  describe("plateComposerHelpers (pure zero-hardcode engine)", () => {
    it("buildPairingTabs dynamically builds Meal vs Mithai tabs, excludes hero & sold-out items, and never drops custom categories", () => {
      const mealTabs = buildPairingTabs(SAMPLE_MENU[0], SAMPLE_MENU);
      expect(mealTabs.map((t) => t.label)).toEqual(["Sides", "Drinks", "Extras"]);
      expect(mealTabs[0].items.map((i) => i.id)).toEqual(["naan-1", "samosa-1"]);
      expect(mealTabs[1].items.map((i) => i.id)).toEqual(["lassi-1"]);
      // Brand-new custom category mithai item appears cleanly in Extras
      expect(mealTabs[2].items.map((i) => i.id)).toEqual(["kaju-1"]);

      // Hero & sold-out items excluded across every tab
      const allMealIds = mealTabs.flatMap((t) => t.items.map((i) => i.id));
      expect(allMealIds).not.toContain("hero-paneer");
      expect(allMealIds).not.toContain("sold-out-1");

      // Mithai hero switches tabs to More Mithai · Chilled · Snacks
      const mithaiTabs = buildPairingTabs(SAMPLE_MENU[3], SAMPLE_MENU);
      expect(mithaiTabs.map((t) => t.label)).toEqual([
        "More Mithai",
        "Chilled",
        "Snacks",
      ]);
      expect(mithaiTabs[1].items.map((i) => i.id)).toEqual(["lassi-1"]);
      expect(mithaiTabs[2].items.map((i) => i.id)).toEqual([
        "hero-paneer",
        "naan-1",
        "samosa-1",
      ]);
    });

    it("buildPackStepOptions enforces Single-Measure Rule and exact server-authoritative pricing", () => {
      const weightSteps = buildPackStepOptions({
        name: "Kaju Katli",
        ourPrice: 250,
        measureUnit: "250g",
      });
      expect(weightSteps.map((s) => s.label)).toEqual(["250g", "500g", "750g", "1kg"]);
      expect(weightSteps.map((s) => s.totalPrice)).toEqual([250, 500, 750, 1000]);

      const pcsSteps = buildPackStepOptions({
        name: "Samosa (2 pcs)",
        ourPrice: 40,
      });
      expect(pcsSteps.map((s) => s.label)).toEqual(["2 pcs", "4 pcs", "6 pcs", "8 pcs"]);
      expect(pcsSteps.map((s) => s.totalPrice)).toEqual([40, 80, 120, 160]);

      const plainSteps = buildPackStepOptions({
        name: "Veg Burger",
        ourPrice: 99,
      });
      expect(plainSteps.map((s) => s.label)).toEqual(["1", "2", "3", "4"]);
      expect(plainSteps.map((s) => s.totalPrice)).toEqual([99, 198, 297, 396]);
    });

    it("computePlateSlotLayout places chilled drinks outside the right rim and tracks overflow beyond 6 food items", () => {
      const layout = computePlateSlotLayout([
        { itemId: "hero", name: "Shahi Paneer" },
        { itemId: "naan", name: "Butter Naan" },
        { itemId: "samosa", name: "Samosa" },
        { itemId: "f4", name: "Dal Makhani" },
        { itemId: "f5", name: "Jeera Rice" },
        { itemId: "f6", name: "Aloo Paratha" },
        { itemId: "f7", name: "Extra Kulcha" },
        { itemId: "drink-1", name: "Mango Lassi" },
        { itemId: "drink-2", name: "Sweet Lime Soda" },
        { itemId: "drink-3", name: "Cold Coffee" },
      ]);

      expect(layout.onPlateSlots).toHaveLength(6);
      expect(layout.besidePlateSlots).toHaveLength(2);
      expect(layout.besidePlateSlots.every((s) => s.slotKind === "beside_plate")).toBe(true);
      expect(layout.besidePlateSlots.every((s) => s.xPct <= 85)).toBe(true);
      expect(layout.overflowCount).toBe(2); // 1 extra food + 1 extra drink
    });

    it("getBoxVesselVisual uses live merchantName dynamically with zero hardcoded brand string", () => {
      expect(getBoxVesselVisual("mithai_velvet_box", "Panhas Branch").lidBrandText).toBe(
        "Panhas Branch"
      );
      expect(getBoxVesselVisual("hot_thermal_box", "   ").lidBrandText).toBe(
        "Fresh Kitchen"
      );
      expect(getBoxVesselVisual("chilled_dairy_caddy", "Begusarai Hub").shortLabel).toBe(
        "Chilled Caddy"
      );
      expect(getBoxVesselVisual("eco_snack_pouch", "Begusarai Hub").shortLabel).toBe(
        "Snack Pouch"
      );
      expect(getBoxVesselVisual("dual_zone_hamper", "Begusarai Hub").shortLabel).toBe(
        "Dual Box"
      );
    });
  });

  describe("DishCardShell & MenuItemCard (0-context pure shell, sibling buttons & F-012)", () => {
    it("DishCardShell imports zero React contexts or adaptive tier hooks", () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/components/menu/DishCardShell.tsx"),
        "utf8"
      );
      expect(src).not.toContain("@/lib/contexts");
      expect(src).not.toContain("useCart");
      expect(src).not.toContain("useAdaptiveTier");
    });

    it("DishCardShell enforces max-1 badge (freshBatchLabel hides badgeLabel), focus-visible ring, quiet 44px Info icon without 'Purity' text, and zero nested buttons", () => {
      const html = renderToStaticMarkup(
        React.createElement(DishCardShell, {
          id: "product-kaju",
          name: "Kaju Katli",
          description: "Pure cashew sweet",
          ourPrice: 250,
          aggregatorPrice: 310,
          veg: true,
          isAvailable: true,
          badgeLabel: "Bestseller",
          freshBatchLabel: "Fresh Batch · Just Out",
          purityNote: "Single-origin cashews & pure milk",
          onInspect: vi.fn(),
          variant: "vertical",
          actionSlot: React.createElement("button", { type: "button" }, "Add"),
        })
      );

      expect(html).toContain("Fresh Batch · Just Out");
      expect(html).not.toContain("Bestseller");
      expect(html).toContain('aria-label="Explore Kaju Katli"');
      expect(html).toContain("focus-visible:ring-2");
      expect(html).toContain('aria-label="Purity note for Kaju Katli"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
      expect(html).not.toContain(">Purity</span>");
      expect(html).toContain('aria-expanded="false"');
      // Guarantee NO nested <button> inside <button>
      expect(html).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*<button\b/i);
    });

    it("MenuItemCard forwards onInspect, purityNote, freshBatchLabel and preserves F-012", () => {
      const html = renderToStaticMarkup(
        React.createElement(MenuItemCard, {
          itemId: "kaju-1",
          merchantId: "branch-x",
          merchantName: "Panhas Kitchen",
          name: "Kaju Katli (250g)",
          description: "Rich cashew sweet",
          ourPrice: 250,
          aggregatorPrice: 310,
          category: "Sweets",
          imageUrl: "https://images.unsplash.com/kaju.jpg",
          veg: true,
          isAvailable: true,
          measureUnit: "250g",
          packingZone: "mithai_box",
          purityNote: "Prepared fresh this morning",
          freshBatchLabel: "Fresh Batch · 10m ago",
          onInspect: vi.fn(),
        })
      );

      expect(html).toContain("Fresh Batch · 10m ago");
      expect(html).toContain('aria-label="Explore Kaju Katli (250g)"');
      expect(html).toContain('aria-label="Purity note for Kaju Katli (250g)"');
      expect(html).toContain('aria-label="Add Kaju Katli (250g) to cart"');

      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/components/menu/MenuItemCard.tsx"),
        "utf8"
      );
      expect(src).not.toContain("openCartDrawer");
      expect(src).toContain("imageUrl,");
      expect(src).toContain("veg,");
    });
  });

  describe("HeroBanner Fix #2 WCAG AA dark scrim & freshBatchCount pill", () => {
    it("renders deep #1E1916 null fallback, unconditional dark gradient scrim, text-white/90, and conditional fresh count pill", () => {
      const withoutFresh = renderToStaticMarkup(
        React.createElement(HeroBanner, {
          name: "Panhas Branch",
          cuisine: "Sweets & Dairy",
          isOnline: true,
          openingHours: "8 AM - 10 PM",
          priceForTwo: 300,
          city: "Begusarai",
          brandColor: null,
          promoBanner: null,
          freshBatchCount: 0,
        })
      );

      expect(withoutFresh).toContain("#1E1916");
      expect(withoutFresh).toContain("from-black/80 via-black/65 to-black/60");
      expect(withoutFresh).toContain("text-white/90");
      expect(withoutFresh).not.toContain("text-white/60");
      expect(withoutFresh).not.toContain("Fresh Out");

      const withFresh = renderToStaticMarkup(
        React.createElement(HeroBanner, {
          name: "Panhas Branch",
          cuisine: "Sweets & Dairy",
          isOnline: true,
          openingHours: "8 AM - 10 PM",
          priceForTwo: 300,
          city: "Begusarai",
          brandColor: "#FFFFFF",
          promoBanner: null,
          freshBatchCount: 3,
        })
      );
      // Even over pure #FFFFFF brandColor, unconditional dark scrim protects contrast
      expect(withFresh).toContain("from-black/80 via-black/65 to-black/60");
      expect(withFresh).toContain("3 Fresh Out");
      expect(withFresh).toContain("bg-[#146C32] text-white");
    });
  });

  describe("PlateStudioComposer & TasteCompassSheet (accessibility, browse-only & zero-hardcode)", () => {
    it("PlateStudioComposer renders Beat 1 porcelain stage with dynamic merchantName, single-measure pack readout, and dialog semantics", () => {
      const html = renderToStaticMarkup(
        React.createElement(PlateStudioComposer, {
          heroItem: SAMPLE_MENU[3],
          allMenuItems: SAMPLE_MENU,
          merchantId: "branch-panhas",
          merchantName: "Panhas Heritage Kitchen",
          heroFreshBatchLabel: "Fresh Batch · Just Out",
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
      expect(html).toContain("500g");
      expect(html).toContain("750g");
      expect(html).toContain("1kg");
      expect(html).toContain("Fresh Batch · Just Out");
      expect(html).toContain("Direct savings ₹60");
      expect(html).not.toContain("bg-[#146C32]");
      expect(html).not.toContain("Purity note:");
      expect(html).toContain("Explore Pairings");
      expect(html).toContain("Velvet Box");
      // No hardcoded audio tag
      expect(html).not.toContain("<audio");

      // Source check: pairing tabs use minimal underline style
      const composerSrc = fs.readFileSync(
        path.resolve(
          process.cwd(),
          "src/lib/components/storefront/PlateStudioComposer.tsx"
        ),
        "utf8"
      );
      expect(composerSrc).toContain("border-b-2");
      expect(composerSrc).toContain("border-[var(--primary-fill)]");
    });

    it("PlateStudioComposer stays static on Gear 1 / reducedMotion", () => {
      mockAdaptiveControl.tier = "light";
      mockAdaptiveControl.reducedMotion = true;
      const html = renderToStaticMarkup(
        React.createElement(PlateStudioComposer, {
          heroItem: SAMPLE_MENU[0],
          allMenuItems: SAMPLE_MENU,
          merchantId: "branch-panhas",
          merchantName: "Panhas Heritage Kitchen",
          onClose: vi.fn(),
          onSealedConfirm: vi.fn(),
        })
      );
      expect(html).not.toContain("plate-medallion-enter");
      expect(html).not.toContain("plate-carousel-enter-");
      expect(html).toContain("Continue to Pairings");
    });

    it("TasteCompassSheet exposes TWO accessible range sliders, 4 quadrant buttons, circular medallions, and NO invalid role='slider' on 2D pad", () => {
      const html = renderToStaticMarkup(
        React.createElement(TasteCompassSheet, {
          menuItems: SAMPLE_MENU,
          merchantId: "branch-panhas",
          merchantName: "Panhas Heritage Kitchen",
          onInspectItem: vi.fn(),
          onClose: vi.fn(),
        })
      );

      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).not.toContain('role="slider"');
      const rangeMatches = html.match(/type="range"/g) ?? [];
      expect(rangeMatches).toHaveLength(2);
      expect(html).toContain("Sweet to Spicy balance");
      expect(html).toContain("Light snack to Full feast");
      expect(html).toContain("Sweet &amp; Light");
      expect(html).toContain("Sweet Gift Box");
      expect(html).toContain("Spicy Snack");
      expect(html).toContain("Hearty Feast");
      expect(html).toContain("rounded-full");
    });
  });

  describe("Static hygiene, dynamic lazy-load gating, hydration safety & globals.css locks", () => {
    it("BranchMenuExperience lazy-loads PlateStudioComposer & TasteCompassSheet, gates Compass on cinema/flagship, and keeps hydration-safe nowMs=null", () => {
      const src = fs.readFileSync(
        path.resolve(
          process.cwd(),
          "src/lib/components/storefront/BranchMenuExperience.tsx"
        ),
        "utf8"
      );
      expect(src).toContain('next/dynamic');
      expect(src).toContain("PlateStudioComposer");
      expect(src).toContain("TasteCompassSheet");
      expect(src).not.toMatch(/^import\s+\{[^}]*PlateStudioComposer/m);
      expect(src).not.toMatch(/^import\s+\{[^}]*TasteCompassSheet/m);
      expect(src).not.toContain("framer-motion");
      expect(src).toContain('tier === "cinema" || tier === "flagship"');
      expect(src).toContain("useState<number | null>(null)");
      expect(src).toContain("top-island-enter");
      // Keep exact 3 onSnapshot call sites
      expect((src.match(/\bonSnapshot\s*\(/g) ?? []).length).toBe(3);
    });

    it("enforces zero forbidden contrast classes and zero text-[10px] across Batch 3B-1 UI files", () => {
      const files = [
        "src/lib/components/storefront/PlateStudioComposer.tsx",
        "src/lib/components/storefront/TasteCompassSheet.tsx",
        "src/lib/components/menu/DishCardShell.tsx",
        "src/lib/components/storefront/HeroBanner.tsx",
        "src/lib/components/storefront/BranchMenuExperience.tsx",
      ];
      for (const rel of files) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
        expect(content, rel).not.toContain("bg-emerald-600");
        expect(content, rel).not.toContain("text-amber-600");
        expect(content, rel).not.toContain("text-pink-600");
        expect(content, rel).not.toContain("#ec4899");
        expect(content, rel).not.toContain("text-[10px]");
        expect(content, rel).not.toContain("openCartDrawer");
      }
    });

    it("globals.css keeps exactly ONE prefers-reduced-motion block and disables all new porcelain/box/island animations inside it", () => {
      const css = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/globals.css"),
        "utf8"
      );
      const blocks = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? [];
      expect(blocks).toHaveLength(1);
      expect(css).toContain(".porcelain-stage");
      expect(css).toContain(".box-lid-fold");
      expect(css).toContain(".top-island-enter");
      expect(css).toContain("--primary-fill: #BC340E;");
      expect(css).toContain("--accent-fill: #146C32;");
      expect(css).toContain("--warning-fill: #9A4407;");
      expect(css).toContain("--error-fill: #B91C1C;");

      const reducedIdx = css.indexOf("@media (prefers-reduced-motion: reduce)");
      const reducedTail = css.slice(reducedIdx);
      expect(reducedTail).toContain(".plate-carousel-enter-left");
      expect(reducedTail).toContain(".plate-carousel-enter-right");
      expect(reducedTail).toContain(".plate-medallion-enter");
      expect(reducedTail).toContain(".top-island-enter");
      expect(reducedTail).toContain(".box-lid-fold");

      // Prevent Tailwind v4 double-translate snap on medallions
      const medallionMatch = css.match(
        /@keyframes\s+plate-medallion-enter\s*\{([\s\S]*?)\}/
      );
      expect(medallionMatch).not.toBeNull();
      expect(medallionMatch![1]).not.toContain("-50%");
    });
  });
});
