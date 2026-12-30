import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  CHECKOUT_SURPRISE_DRAFT_KEY,
  clearCheckoutSurpriseDraft,
  computeCartDirectSavings,
  formatDisplayNameWithMeasure,
  formatFreshBatchBadge,
  getPackingModeMeta,
  parseMeasureUnit,
  rankMenuByCompass,
  readCheckoutSurpriseDraft,
  resolveCartPackingMode,
  resolveItemMeasure,
  resolveOrderHandlingBadges,
  resolvePackingZone,
  resolveServeRitual,
  resolveTasteCoordinates,
  toTimestampMs,
  writeCheckoutSurpriseDraft,
} from "@/lib/storefront/culinaryMetadata";
import {
  cartReducer,
  serializeCartForStorage,
  type CartState,
} from "@/lib/contexts/CartContext";

// Mock contexts & adaptive tier for component SSR/rendering checks
const mockCartState = {
  items: [
    {
      itemId: "mithai-1",
      name: "Kaju Katli (250g)",
      ourPrice: 240,
      aggregatorPrice: 290,
      qty: 2,
      veg: true,
      measureUnit: "250g",
      packingZone: "mithai_box" as const,
      category: "Sweets",
    },
  ],
  itemCount: 2,
  subTotal: 480,
  // Intentionally omit totalSavings in one test to prove Fix #4 partial-mock safety
  totalSavings: undefined as number | undefined,
  addItem: vi.fn(),
  removeItem: vi.fn(),
  updateQty: vi.fn(),
  openCartDrawer: vi.fn(),
};

let mockAdaptiveControl = {
  tier: "signature" as "light" | "signature" | "cinema" | "flagship",
  detectedTier: "signature" as "light" | "signature" | "cinema" | "flagship",
  override: "auto" as "auto" | "light" | "signature" | "cinema" | "flagship",
  reducedMotion: false,
  setOverride: vi.fn(),
};

vi.mock("@/lib/contexts", () => ({
  useCart: () => mockCartState,
}));

vi.mock("@/lib/hooks/useAdaptiveTier", () => ({
  useAdaptiveTierControl: () => mockAdaptiveControl,
  useAdaptiveTier: () => mockAdaptiveControl.tier,
}));

vi.mock("next/image", () => ({
  default: ({ src, alt, className }: { src: string; alt: string; className?: string }) =>
    React.createElement("img", { src, alt, className }),
}));

import { BrassUnitDial } from "@/lib/components/menu/BrassUnitDial";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import { FloatingCartButton } from "@/lib/components/cart/FloatingCartButton";
import { CartItemRow } from "@/lib/components/cart/CartItem";
import { RollingNumber } from "@/lib/components/common/RollingNumber";

describe("Stage 5 Batch 3A — Culinary Metadata Engine, Brass Dial, Dynamic Island & Cart Parity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdaptiveControl = {
      tier: "signature",
      detectedTier: "signature",
      override: "auto",
      reducedMotion: false,
      setOverride: vi.fn(),
    };
    mockCartState.items = [
      {
        itemId: "mithai-1",
        name: "Kaju Katli (250g)",
        ourPrice: 240,
        aggregatorPrice: 290,
        qty: 2,
        veg: true,
        measureUnit: "250g",
        packingZone: "mithai_box",
        category: "Sweets",
      },
    ];
    mockCartState.itemCount = 2;
    mockCartState.subTotal = 480;
    mockCartState.totalSavings = undefined;
  });

  describe("parseMeasureUnit & resolveItemMeasure (Single-Measure Rule + Fix #3)", () => {
    it("normalizes metric weights/volumes cleanly and scales without float artifacts", () => {
      const m250g = resolveItemMeasure({ name: "Kaju Katli", measureUnit: "250g" });
      expect(m250g.kind).toBe("weight_g");
      expect(m250g.explicit).toBe(true);
      expect(m250g.formatForQty(1)).toBe("250g");
      expect(m250g.formatForQty(2)).toBe("500g");
      expect(m250g.formatForQty(4)).toBe("1kg");
      expect(m250g.formatForQty(6)).toBe("1.5kg");

      const mHalfKg = resolveItemMeasure({ name: "Ladoo", measureUnit: "0.5kg" });
      expect(mHalfKg.kind).toBe("weight_g");
      expect(mHalfKg.baseAmount).toBe(500);
      expect(mHalfKg.formatForQty(1)).toBe("500g");
      expect(mHalfKg.formatForQty(2)).toBe("1kg");
      expect(mHalfKg.formatForQty(3)).toBe("1.5kg");

      // Prevent 0.3 * 3 = 0.8999999999999999 floating artifact
      const m03kg = resolveItemMeasure({ name: "Barfi", measureUnit: "0.3kg" });
      expect(m03kg.formatForQty(3)).toBe("900g");

      const m500ml = resolveItemMeasure({ name: "Lassi", measureUnit: "500ml" });
      expect(m500ml.kind).toBe("volume_ml");
      expect(m500ml.formatForQty(1)).toBe("500ml");
      expect(m500ml.formatForQty(2)).toBe("1L");
      expect(m500ml.formatForQty(3)).toBe("1.5L");

      const mHalfL = resolveItemMeasure({ name: "Rabri Shake", measureUnit: "0.5L" });
      expect(mHalfL.kind).toBe("volume_ml");
      expect(mHalfL.baseAmount).toBe(500);
      expect(mHalfL.formatForQty(1)).toBe("500ml");
      expect(mHalfL.formatForQty(2)).toBe("1L");
    });

    it("supports pieces and countable named units with proper English pluralization", () => {
      const pcs = resolveItemMeasure({ name: "Samosa", measureUnit: "2 pcs" });
      expect(pcs.kind).toBe("pieces");
      expect(pcs.formatForQty(1)).toBe("2 pcs");
      expect(pcs.formatForQty(3)).toBe("6 pcs");

      const plate = resolveItemMeasure({ name: "Chole Bhature", measureUnit: "1 plate" });
      expect(plate.kind).toBe("unit_label");
      expect(plate.formatForQty(1)).toBe("1 plate");
      expect(plate.formatForQty(2)).toBe("2 plates");

      const box = resolveItemMeasure({ name: "Assorted Sweets", measureUnit: "1 box" });
      expect(box.formatForQty(1)).toBe("1 box");
      expect(box.formatForQty(2)).toBe("2 boxes");

      const glass = resolveItemMeasure({ name: "Badam Milk", measureUnit: "1 glass" });
      expect(glass.formatForQty(1)).toBe("1 glass");
      expect(glass.formatForQty(3)).toBe("3 glasses");
    });

    it("rejects zero, negative, non-finite, and malformed measureUnit strings safely", () => {
      expect(parseMeasureUnit("0g")).toBeNull();
      expect(parseMeasureUnit("-250g")).toBeNull();
      expect(parseMeasureUnit("0 plate")).toBeNull();
      expect(parseMeasureUnit("huge pack")).toBeNull();
      expect(parseMeasureUnit("")).toBeNull();

      const fallback = resolveItemMeasure({ name: "Paneer Burger", measureUnit: "0g" });
      expect(fallback.kind).toBe("count");
      expect(fallback.formatForQty(1)).toBe("1");
      expect(fallback.formatForQty(3)).toBe("3");
    });

    it("Fix #3: parses ONLY single trailing parenthetical/bracketed pack tokens and rejects 2G/3G/4G/5G and multi-unit combos", () => {
      const paren = resolveItemMeasure({ name: "Kaju Katli (250g)" });
      expect(paren.kind).toBe("weight_g");
      expect(paren.formatForQty(2)).toBe("500g");

      const bracket = resolveItemMeasure({ name: "Samosa [2 pcs]" });
      expect(bracket.kind).toBe("pieces");
      expect(bracket.formatForQty(2)).toBe("4 pcs");

      // Must NEVER misparse cellular generation strings as grams
      for (const dishName of [
        "2G Special Thali",
        "3G Masala Dosa",
        "4G Paneer Roll",
        "5G Royal Platter",
        "Super Combo (5G)",
      ]) {
        const res = resolveItemMeasure({ name: dishName });
        expect(res.kind, dishName).toBe("count");
        expect(res.formatForQty(2), dishName).toBe("2");
      }

      // Must NEVER misparse multi-unit combos containing +, &, ,, /
      for (const comboName of [
        "Combo (4 pcs + 250g Namkeen)",
        "Festival Pack (250g & 2 pcs)",
        "Family Box (500g, 250ml)",
        "Half/Full (250g / 500g)",
      ]) {
        const res = resolveItemMeasure({ name: comboName });
        expect(res.kind, comboName).toBe("count");
        expect(res.formatForQty(2), comboName).toBe("2");
      }

      // Plain dish without explicit pack stays honest count
      const plain = resolveItemMeasure({ name: "Veg Cheese Burger" });
      expect(plain.kind).toBe("count");
      expect(plain.formatForQty(2)).toBe("2");
    });

    it("formatDisplayNameWithMeasure removes duplicate trailing pack unit without stripping descriptive parens", () => {
      const kajuMeasure = resolveItemMeasure({ name: "Kaju Katli (250g)" });
      expect(formatDisplayNameWithMeasure("Kaju Katli (250g)", kajuMeasure, 2)).toEqual({
        cleanName: "Kaju Katli",
        measureLabel: "500g",
      });

      const spicyMeasure = resolveItemMeasure({ name: "Paneer Tikka (Spicy)" });
      expect(formatDisplayNameWithMeasure("Paneer Tikka (Spicy)", spicyMeasure, 2)).toEqual({
        cleanName: "Paneer Tikka (Spicy)",
        measureLabel: "2",
      });
    });
  });

  describe("Zero-Hardcode Packing Zone, Compound Precedence, Handling Badges & Taste Compass", () => {
    it("resolves compound dish names with deterministic chilled_dairy -> mithai_box precedence", () => {
      // Milkshake containing a mithai name must route to chilled_dairy
      expect(resolvePackingZone({ name: "Kaju Katli Milkshake" })).toBe("chilled_dairy");
      // Milk Cake is a sweet, NOT a chilled drink
      expect(resolvePackingZone({ name: "Alwar Milk Cake" })).toBe("mithai_box");
      // Kesar Rasmalai stays mithai_box (gets dual handling badges below)
      expect(resolvePackingZone({ name: "Kesar Rasmalai" })).toBe("mithai_box");
      expect(resolvePackingZone({ name: "Mango Lassi" })).toBe("chilled_dairy");
      expect(resolvePackingZone({ name: "Crispy Punjabi Samosa" })).toBe("snack_pouch");
      expect(resolvePackingZone({ name: "Shahi Paneer Thali" })).toBe("hot_meal");

      // Explicit admin packingZone always wins
      expect(
        resolvePackingZone({ name: "Mystery Chef Creation", packingZone: "mithai_box" })
      ).toBe("mithai_box");

      // Savory "sweet" culinary phrases must NOT misclassify as mithai_box
      expect(resolvePackingZone({ name: "Sweet Corn Soup" })).toBe("hot_meal");
      expect(resolvePackingZone({ name: "Sweet Chilli Potato" })).toBe("hot_meal");
      expect(resolvePackingZone({ name: "Sweet & Sour Paneer" })).toBe("hot_meal");
      expect(resolvePackingZone({ name: "Sweet Lime Soda" })).toBe("chilled_dairy");
      expect(resolvePackingZone({ name: "Kaju Katli" })).toBe("mithai_box");
    });

    it("emits dual KEEP_FLAT_MITHAI + CHILLED badges for chilled milk sweets like Rasmalai and Rabri", () => {
      const rasmalaiBadges = resolveOrderHandlingBadges([
        { name: "Kesar Rasmalai (2 pcs)" },
      ]);
      const codes = rasmalaiBadges.map((b) => b.code);
      expect(codes).toContain("KEEP_FLAT_MITHAI");
      expect(codes).toContain("CHILLED");

      const hotMealBadges = resolveOrderHandlingBadges([{ name: "Paneer Butter Masala" }]);
      expect(hotMealBadges.map((b) => b.code)).toContain("HOT_THERMAL");

      const snackBadges = resolveOrderHandlingBadges([{ name: "Aloo Samosa" }]);
      expect(snackBadges.map((b) => b.code)).toContain("CRISPY_VENTED");
    });

    it("resolves all 5 Cart Packing Modes and compact shortLabels for 320px-380px Dynamic Island", () => {
      expect(
        getPackingModeMeta(resolveCartPackingMode([{ name: "Kaju Katli" }]))
      ).toMatchObject({ mode: "mithai_velvet_box", shortLabel: "Velvet Box" });

      expect(
        getPackingModeMeta(resolveCartPackingMode([{ name: "Paneer Thali" }]))
      ).toMatchObject({ mode: "hot_thermal_box", shortLabel: "Thermal Box" });

      expect(
        getPackingModeMeta(resolveCartPackingMode([{ name: "Mango Lassi" }]))
      ).toMatchObject({ mode: "chilled_dairy_caddy", shortLabel: "Chilled Caddy" });

      expect(
        getPackingModeMeta(resolveCartPackingMode([{ name: "Samosa Chaat" }]))
      ).toMatchObject({ mode: "eco_snack_pouch", shortLabel: "Snack Pouch" });

      expect(
        getPackingModeMeta(
          resolveCartPackingMode([{ name: "Kaju Katli" }, { name: "Paneer Thali" }])
        )
      ).toMatchObject({ mode: "dual_zone_hamper", shortLabel: "Dual Box" });
    });

    it("computes deterministic Serve Ritual, Taste Compass ranking, and Direct Savings", () => {
      const ritual = resolveServeRitual([{ name: "Kesar Rasmalai" }]);
      expect(ritual.title.length).toBeGreaterThan(5);
      expect(ritual.guidance.length).toBeGreaterThan(10);

      const sweetCoords = resolveTasteCoordinates({
        name: "Kaju Katli",
        category: "Sweets",
        ourPrice: 280,
      });
      const spicyCoords = resolveTasteCoordinates({
        name: "Chilli Paneer Thali",
        category: "Thali",
        ourPrice: 320,
      });
      expect(sweetCoords.sweetSpicy).toBeLessThan(spicyCoords.sweetSpicy);

      // Savory chilled dairy drinks resolve savory while sweet dairy stays sweet
      expect(
        resolveTasteCoordinates({ name: "Masala Chaas", category: "Beverages", ourPrice: 50 })
          .sweetSpicy
      ).toBeGreaterThanOrEqual(55);
      expect(
        resolveTasteCoordinates({ name: "Salted Lassi", category: "Beverages", ourPrice: 70 })
          .sweetSpicy
      ).toBeGreaterThanOrEqual(55);
      expect(
        resolveTasteCoordinates({ name: "Mango Lassi", category: "Beverages", ourPrice: 90 })
          .sweetSpicy
      ).toBeLessThanOrEqual(30);

      const rankedSweet = rankMenuByCompass(
        [
          { id: "a", name: "Chilli Paneer Thali", category: "Thali", ourPrice: 320 },
          { id: "b", name: "Kaju Katli", category: "Sweets", ourPrice: 280 },
        ],
        { sweetSpicy: 10, lightFeast: 35 }
      );
      expect(rankedSweet[0].id).toBe("b");

      expect(
        computeCartDirectSavings([
          { ourPrice: 240, aggregatorPrice: 290, qty: 2 },
          { ourPrice: 100, aggregatorPrice: 80, qty: 3 }, // negative delta ignored
          { ourPrice: 150, qty: 1 }, // missing aggregatorPrice ignored
        ])
      ).toBe(100);
    });

    it("formatFreshBatchBadge is strictly hydration-safe (returns null when nowMs is null) and enforces 60m TTL", () => {
      const baseMs = 1_750_000_000_000;
      expect(toTimestampMs({ toMillis: () => baseMs })).toBe(baseMs);
      expect(toTimestampMs({ seconds: 1750000000, nanoseconds: 0 })).toBe(baseMs);

      // SSR / initial render guard: nowMs === null MUST return null
      expect(formatFreshBatchBadge(baseMs, null)).toBeNull();
      expect(formatFreshBatchBadge(null, baseMs)).toBeNull();

      // Within 5 minutes -> Fresh Batch · Just Out
      expect(formatFreshBatchBadge(baseMs, baseMs + 30_000)).toBe("Fresh Batch · Just Out");
      // 12 minutes -> Fresh Batch · 12m ago
      expect(formatFreshBatchBadge(baseMs, baseMs + 12 * 60_000)).toBe("Fresh Batch · 12m ago");
      // Expired (> 60 minutes) -> null
      expect(formatFreshBatchBadge(baseMs, baseMs + 61 * 60_000)).toBeNull();
      // Far future skew (> 5 minutes ahead) -> null
      expect(formatFreshBatchBadge(baseMs + 10 * 60_000, baseMs)).toBeNull();
    });

    it("merchant-scoped Gift Wrap draft helpers isolate drafts across branches and clear safely", () => {
      const store = new Map<string, string>();
      const fakeWindow = {
        sessionStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
          removeItem: (k: string) => {
            store.delete(k);
          },
        },
      };
      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = fakeWindow;
      try {
        writeCheckoutSurpriseDraft("branch-a", "Happy Anniversary!");
        expect(store.has(CHECKOUT_SURPRISE_DRAFT_KEY)).toBe(true);
        expect(readCheckoutSurpriseDraft("branch-a")).toEqual({
          merchantId: "branch-a",
          text: "Happy Anniversary!",
        });
        // Different branch must NOT see branch-a's draft
        expect(readCheckoutSurpriseDraft("branch-b")).toBeNull();

        clearCheckoutSurpriseDraft();
        expect(readCheckoutSurpriseDraft("branch-a")).toBeNull();
      } finally {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    });
  });

  describe("CartContext purity, totalSavings & Fix #5 non-destructive metadata merge", () => {
    it("preserves existing measureUnit/packingZone/category when duplicate add omits them and omits undefined keys in storage", () => {
      const initial: CartState = {
        merchantId: "m1",
        merchantName: "Gangaram Panhas",
        items: [
          {
            itemId: "kaju-1",
            name: "Kaju Katli",
            ourPrice: 240,
            aggregatorPrice: 290,
            baseCost: 140,
            hotelProfit: 100,
            qty: 1,
            veg: true,
            measureUnit: "250g",
            packingZone: "mithai_box",
            category: "Sweets",
          },
        ],
        pendingSwitch: null,
        hydrated: true,
      };

      // Re-add same item WITHOUT optional metadata (e.g. from legacy caller)
      const merged = cartReducer(initial, {
        type: "ADD_ITEMS",
        merchantId: "m1",
        merchantName: "Gangaram Panhas",
        source: "single_item",
        requestId: "req-1",
        nowMs: 1_750_000_000_000,
        items: [
          {
            itemId: "kaju-1",
            name: "Kaju Katli",
            ourPrice: 240,
            aggregatorPrice: 290,
            baseCost: 140,
            hotelProfit: 100,
            qty: 1,
          },
        ],
      });

      expect(merged.items[0].qty).toBe(2);
      expect(merged.items[0].measureUnit).toBe("250g");
      expect(merged.items[0].packingZone).toBe("mithai_box");
      expect(merged.items[0].category).toBe("Sweets");
      expect(merged.items[0].aggregatorPrice).toBe(290);

      // Plain legacy item normalized & serialized without any undefined metadata keys
      const plainAdded = cartReducer(
        {
          merchantId: null,
          merchantName: null,
          items: [],
          pendingSwitch: null,
          hydrated: true,
        },
        {
          type: "ADD_ITEMS",
          merchantId: "m1",
          merchantName: "Gangaram Panhas",
          source: "single_item",
          requestId: "req-2",
          nowMs: 1_750_000_000_000,
          items: [
            {
              itemId: "samosa-1",
              name: "Samosa",
              ourPrice: 30,
              aggregatorPrice: 40,
              baseCost: 15,
              hotelProfit: 15,
              qty: 2,
            },
          ],
        }
      );
      const serialized = serializeCartForStorage(plainAdded, 1_750_000_000_000);
      expect(serialized).not.toBeNull();
      expect(Object.keys(serialized!.items[0]).sort()).toEqual([
        "aggregatorPrice",
        "baseCost",
        "hotelProfit",
        "itemId",
        "name",
        "ourPrice",
        "qty",
      ]);

      // Poisoned metadata is stripped on fresh add and falls back to valid prev metadata on merge
      const poisonedFresh = cartReducer(
        {
          merchantId: null,
          merchantName: null,
          items: [],
          pendingSwitch: null,
          hydrated: true,
        },
        {
          type: "ADD_ITEMS",
          merchantId: "m1",
          merchantName: "Gangaram Panhas",
          source: "single_item",
          requestId: "req-poison-1",
          nowMs: 1_750_000_000_000,
          items: [
            {
              itemId: "bad-1",
              name: "Paneer Roll",
              ourPrice: 120,
              aggregatorPrice: 150,
              baseCost: 70,
              hotelProfit: 50,
              qty: 1,
              measureUnit: 999 as unknown as string,
              packingZone: "invalid" as unknown as "hot_meal",
              category: { bad: true } as unknown as string,
            },
          ],
        }
      );
      expect("measureUnit" in poisonedFresh.items[0]).toBe(false);
      expect("packingZone" in poisonedFresh.items[0]).toBe(false);
      expect("category" in poisonedFresh.items[0]).toBe(false);

      const poisonedMerge = cartReducer(initial, {
        type: "ADD_ITEMS",
        merchantId: "m1",
        merchantName: "Gangaram Panhas",
        source: "single_item",
        requestId: "req-poison-2",
        nowMs: 1_750_000_000_000,
        items: [
          {
            itemId: "kaju-1",
            name: "Kaju Katli",
            ourPrice: 240,
            aggregatorPrice: 290,
            baseCost: 140,
            hotelProfit: 100,
            qty: 1,
            measureUnit: 999 as unknown as string,
            packingZone: "invalid" as unknown as "mithai_box",
            category: { bad: true } as unknown as string,
          },
        ],
      });
      expect(poisonedMerge.items[0].qty).toBe(2);
      expect(poisonedMerge.items[0].measureUnit).toBe("250g");
      expect(poisonedMerge.items[0].packingZone).toBe("mithai_box");
      expect(poisonedMerge.items[0].category).toBe("Sweets");
    });
  });

  describe("Components: BrassUnitDial, MenuItemCard, CartItemRow, FloatingCartButton & RollingNumber", () => {
    it("BrassUnitDial renders single-measure readout with 44px accessible controls", () => {
      const html = renderToStaticMarkup(
        React.createElement(BrassUnitDial, {
          name: "Kaju Katli",
          qty: 2,
          measureUnit: "250g",
          isAvailable: true,
          onDecrement: vi.fn(),
          onIncrement: vi.fn(),
        })
      );

      expect(html).toContain("500g");
      expect(html).toContain('aria-label="Decrease quantity of Kaju Katli"');
      expect(html).toContain('aria-label="Increase quantity of Kaju Katli"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
      expect(html).toContain('data-measure-kind="weight_g"');
    });

    it("MenuItemCard mounts BrassUnitDial when qty > 0 and preserves F-012 non-auto-open invariant", () => {
      const html = renderToStaticMarkup(
        React.createElement(MenuItemCard, {
          itemId: "mithai-1",
          merchantId: "m1",
          merchantName: "Gangaram Panhas",
          name: "Kaju Katli (250g)",
          description: "Pure cashew fudge",
          ourPrice: 240,
          aggregatorPrice: 290,
          category: "Sweets",
          imageUrl: "https://images.unsplash.com/kaju.jpg",
          veg: true,
          isAvailable: true,
          measureUnit: "250g",
          packingZone: "mithai_box",
        })
      );

      expect(html).toContain("500g");
      expect(html).toContain('aria-label="Decrease quantity of Kaju Katli (250g)"');
      expect(html).toContain('aria-label="Increase quantity of Kaju Katli (250g)"');

      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/components/menu/MenuItemCard.tsx"),
        "utf8"
      );
      expect(src).not.toContain("openCartDrawer");
    });

    it("CartItemRow strips duplicate pack unit from display name and shows single measureLabel", () => {
      const html = renderToStaticMarkup(
        React.createElement(CartItemRow, {
          itemId: "mithai-1",
          name: "Kaju Katli (250g)",
          ourPrice: 240,
          qty: 2,
          veg: true,
          measureUnit: "250g",
        })
      );

      expect(html).toContain(">Kaju Katli</h4>");
      expect(html).toContain(">500g</span>");
      expect(html).toContain("480");
      expect(html).not.toContain(">Kaju Katli (250g)</h4>");
    });

    it("FloatingCartButton renders Dynamic Island pill with Fix #4 partial-mock savings fallback, type='button', aria-label, and verified #146C32 pill", () => {
      // mockCartState.totalSavings is intentionally undefined here (Fix #4 check)
      const html = renderToStaticMarkup(React.createElement(FloatingCartButton));

      expect(html).toContain('type="button"');
      expect(html).toContain('aria-label="Open cart, 2 items, subtotal ₹480"');
      expect(html).toContain("overflow-hidden");
      expect(html).toContain("min-[380px]:hidden");
      expect(html).toContain("hidden min-[380px]:inline");
      expect(html).toContain("hidden sm:inline-flex");
      expect(html).toContain("Velvet Box");
      expect(html).toContain("Saved ₹100");
      expect(html).toContain("₹480");
      expect(html).toContain("bg-[#146C32] text-white");
      expect(html).not.toContain("bg-emerald-600");
    });

    it("RollingNumber renders static text on SSR and under reducedMotion=true", () => {
      mockAdaptiveControl.tier = "flagship";
      mockAdaptiveControl.reducedMotion = true;
      const html = renderToStaticMarkup(
        React.createElement(RollingNumber, { value: 480, prefix: "₹" })
      );
      expect(html).toContain("₹480");
      expect(html).not.toContain("rolling-num-up");
      expect(html).not.toContain("rolling-num-down");
    });

    it("ProfilePage avoids bare useSearchParams() (Defect C) and preserves >= 44px tap targets", () => {
      const profileSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/profile/page.tsx"),
        "utf8"
      );
      expect(profileSrc).not.toContain("useSearchParams");
      expect(profileSrc).toContain("new URLSearchParams(window.location.search)");
      expect(profileSrc).not.toContain("min-h-[36px]");
      expect(profileSrc).toContain("useAdaptiveTierControl");
    });
  });
});
