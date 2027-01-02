import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  computeCartDirectSavings,
  formatDisplayNameWithMeasure,
  formatFreshBatchBadge,
  parseMeasureUnit,
  resolveItemMeasure,
  resolvePackingZone,
  resolveTasteCoordinates,
  toTimestampMs,
} from "@/lib/storefront/culinaryMetadata";
import {
  buildPackStepOptions,
  buildPairingTabs,
  computePlateSlotLayout,
  formatPackMeasurementSummary,
  getBoxVesselVisual,
  parseAndValidateDraftCandidate,
  PLATE_DRAFT_EXPIRY_MS,
  readQuickAddDraft,
  readStudioDraft,
  resetInMemoryPlateDraftsForTests,
  validateCompositionCartBounds,
  writeQuickAddDraft,
  writeStudioDraft,
} from "@/lib/storefront/plateComposerHelpers";

let mockAdaptiveControl = {
  tier: "light" as "light" | "signature" | "cinema" | "flagship",
  detectedTier: "light" as "light" | "signature" | "cinema" | "flagship",
  override: "auto" as "auto" | "light" | "signature" | "cinema" | "flagship",
  reducedMotion: false,
  setOverride: vi.fn(),
};

vi.mock("@/lib/hooks/useAdaptiveTier", () => ({
  useAdaptiveTierControl: () => mockAdaptiveControl,
  useAdaptiveTier: () => mockAdaptiveControl.tier,
}));

import { RollingNumber } from "@/lib/components/common/RollingNumber";

const SAMPLE_MENU = [
  {
    id: "paneer-1",
    name: "Shahi Paneer",
    ourPrice: 220,
    category: "Mains",
    isAvailable: true,
    sortOrder: 1,
  },
  {
    id: "naan-1",
    name: "Butter Naan (2 pcs)",
    ourPrice: 60,
    category: "Breads",
    isAvailable: true,
    sortOrder: 2,
  },
  {
    id: "lassi-1",
    name: "Mango Lassi",
    ourPrice: 90,
    category: "Beverages",
    isAvailable: true,
    sortOrder: 3,
  },
  {
    id: "kaju-1",
    name: "Kaju Katli (250g)",
    ourPrice: 250,
    category: "Winter Special Exclusives",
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
    isAvailable: true,
    sortOrder: 5,
  },
  {
    id: "sold-out",
    name: "Sold Out Rabri",
    ourPrice: 120,
    category: "Sweets",
    isAvailable: false,
    sortOrder: 6,
  },
];

describe("Stage 5 Clean Engine — culinaryMetadata, plateComposerHelpers, RollingNumber & Zero-Clutter Guards", () => {
  beforeEach(() => {
    mockAdaptiveControl = {
      tier: "light",
      detectedTier: "light",
      override: "auto",
      reducedMotion: false,
      setOverride: vi.fn(),
    };
  });

  describe("culinaryMetadata.ts core engine", () => {
    it("parses explicit and trailing measure units cleanly and rejects malformed/cellular/combo strings", () => {
      expect(parseMeasureUnit("250g")).toEqual({
        kind: "weight_g",
        baseAmount: 250,
        unitLabel: "g",
      });
      expect(parseMeasureUnit("0g")).toBeNull();

      const mWeight = resolveItemMeasure({ name: "Kaju Katli", measureUnit: "250g" });
      expect(mWeight.formatForQty(1)).toBe("250g");
      expect(mWeight.formatForQty(2)).toBe("500g");
      expect(mWeight.formatForQty(4)).toBe("1kg");

      const mPcs = resolveItemMeasure({ name: "Samosa (2 pcs)" });
      expect(mPcs.formatForQty(1)).toBe("2 pcs");
      expect(mPcs.formatForQty(3)).toBe("6 pcs");

      const mPlain = resolveItemMeasure({ name: "Veg Burger" });
      expect(mPlain.kind).toBe("count");
      expect(mPlain.formatForQty(2)).toBe("2");

      // Safe dish-name guards
      expect(resolveItemMeasure({ name: "5G Special Thali" }).kind).toBe("count");
      expect(
        resolveItemMeasure({ name: "Combo (4 pcs + 250g Namkeen)" }).kind
      ).toBe("count");

      // Duplicate-unit stripping
      const kajuMeasure = resolveItemMeasure({ name: "Kaju Katli (250g)" });
      expect(
        formatDisplayNameWithMeasure("Kaju Katli (250g)", kajuMeasure, 2)
      ).toEqual({
        cleanName: "Kaju Katli",
        measureLabel: "500g",
      });
    });

    it("resolves packing precedence, savory sweet-phrase exclusions, direct savings & timestamp conversions", () => {
      expect(resolvePackingZone({ name: "Kaju Katli Milkshake" })).toBe("chilled_dairy");
      expect(resolvePackingZone({ name: "Sweet Lime Soda" })).toBe("chilled_dairy");
      expect(resolvePackingZone({ name: "Sweet Corn Soup" })).toBe("hot_meal");
      expect(resolvePackingZone({ name: "Sweet Chilli Potato" })).toBe("hot_meal");
      expect(resolvePackingZone({ name: "Alwar Milk Cake" })).toBe("mithai_box");
      expect(resolvePackingZone({ name: "Kaju Katli" })).toBe("mithai_box");

      expect(
        resolveTasteCoordinates({ name: "Masala Chaas", category: "Beverages", ourPrice: 50 })
          .sweetSpicy
      ).toBeGreaterThanOrEqual(55);
      expect(
        resolveTasteCoordinates({ name: "Mango Lassi", category: "Beverages", ourPrice: 90 })
          .sweetSpicy
      ).toBeLessThanOrEqual(30);

      expect(
        computeCartDirectSavings([
          { ourPrice: 200, aggregatorPrice: 260, qty: 2 },
          { ourPrice: 100, aggregatorPrice: null, qty: 1 },
        ])
      ).toBe(120);

      const ms = 1_750_000_000_000;
      expect(toTimestampMs({ toMillis: () => ms })).toBe(ms);
      expect(toTimestampMs({ seconds: 1_750_000_000, nanoseconds: 0 })).toBe(ms);
      expect(formatFreshBatchBadge(ms, null)).toBeNull();
      expect(formatFreshBatchBadge(ms, ms + 30_000)).toBe("Fresh Batch · Just Out");
    });
  });

  describe("plateComposerHelpers.ts pure pairing, pack steps, polar layout & vessel visuals", () => {
    it("builds dynamic Meal vs Mithai tabs, never drops custom categories, and excludes hero & sold-out items", () => {
      const mealTabs = buildPairingTabs(SAMPLE_MENU[0], SAMPLE_MENU);
      expect(mealTabs.map((t) => t.label)).toEqual(["Sides", "Drinks", "Extras"]);
      expect(mealTabs[0].items.map((i) => i.id)).toEqual(["naan-1", "samosa-1"]);
      expect(mealTabs[1].items.map((i) => i.id)).toEqual(["lassi-1"]);
      expect(mealTabs[2].items.map((i) => i.id)).toEqual(["kaju-1"]);

      const allMealIds = mealTabs.flatMap((t) => t.items.map((i) => i.id));
      expect(allMealIds).not.toContain("paneer-1");
      expect(allMealIds).not.toContain("sold-out");

      const mithaiTabs = buildPairingTabs(SAMPLE_MENU[3], SAMPLE_MENU);
      expect(mithaiTabs.map((t) => t.label)).toEqual([
        "More Mithai",
        "Chilled",
        "Snacks",
      ]);
      expect(mithaiTabs[1].items.map((i) => i.id)).toEqual(["lassi-1"]);
      expect(mithaiTabs[2].items.map((i) => i.id)).toEqual([
        "paneer-1",
        "naan-1",
        "samosa-1",
      ]);
    });

    it("computes pack steps using exact ourPrice * qty and places chilled drinks beside plate at xPct <= 85 with overflowCount", () => {
      const steps = buildPackStepOptions({
        name: "Kaju Katli",
        ourPrice: 250,
        measureUnit: "250g",
      });
      expect(steps.map((s) => s.label)).toEqual(["250g", "500g", "750g", "1kg"]);
      expect(steps.map((s) => s.totalPrice)).toEqual([250, 500, 750, 1000]);

      const layout = computePlateSlotLayout([
        { itemId: "hero", name: "Shahi Paneer" },
        { itemId: "f2", name: "Butter Naan" },
        { itemId: "f3", name: "Samosa" },
        { itemId: "f4", name: "Dal Makhani" },
        { itemId: "f5", name: "Jeera Rice" },
        { itemId: "f6", name: "Kulcha" },
        { itemId: "f7", name: "Extra Bread" },
        { itemId: "d1", name: "Mango Lassi" },
        { itemId: "d2", name: "Sweet Lime Soda" },
        { itemId: "d3", name: "Cold Coffee" },
      ]);

      expect(layout.onPlateSlots).toHaveLength(6);
      expect(layout.besidePlateSlots).toHaveLength(2);
      expect(layout.besidePlateSlots.every((s) => s.slotKind === "beside_plate")).toBe(
        true
      );
      expect(layout.besidePlateSlots.every((s) => s.xPct <= 85)).toBe(true);
      expect(layout.overflowCount).toBe(2);

      expect(getBoxVesselVisual("mithai_velvet_box", "Panhas Hub").lidBrandText).toBe(
        "Panhas Hub"
      );
      expect(getBoxVesselVisual("hot_thermal_box", "   ").lidBrandText).toBe(
        "Fresh Kitchen"
      );
    });

    it("formats honest selling unit + independent pack quantity equations without fabricating unmeasured units", () => {
      const sweet = resolveItemMeasure({ name: "Kaju Katli", measureUnit: "250g" });
      expect(formatPackMeasurementSummary(sweet, 2)).toEqual({
        unitDisplay: "250g",
        packCount: 2,
        totalDisplay: "500g",
        equationLabel: "2 × 250g = 500g",
        packLabel: "2 packs",
      });

      const milk = resolveItemMeasure({ name: "Fresh Milk", measureUnit: "1L" });
      expect(formatPackMeasurementSummary(milk, 3)).toEqual({
        unitDisplay: "1L",
        packCount: 3,
        totalDisplay: "3L",
        equationLabel: "3 × 1L = 3L",
        packLabel: "3 packs",
      });

      const plate = resolveItemMeasure({ name: "Thali", measureUnit: "1 plate" });
      expect(formatPackMeasurementSummary(plate, 2)).toEqual({
        unitDisplay: "1 plate",
        packCount: 2,
        totalDisplay: "2 plates",
        equationLabel: "2 × 1 plate = 2 plates",
        packLabel: "2 packs",
      });

      const unmeasured = resolveItemMeasure({ name: "Chef Special Curry" });
      expect(formatPackMeasurementSummary(unmeasured, 2)).toEqual({
        unitDisplay: "1 item",
        packCount: 2,
        totalDisplay: "2 items",
        equationLabel: "2 × 1 item = 2 items",
        packLabel: "2 packs",
      });
    });

    it("enforces aggregate same-branch cart + composition bounds and fails closed on unknown cart merchant scope", () => {
      // 90 in cart + 20 in plate = 110 > 99 -> blocked
      const overQty = validateCompositionCartBounds({
        existingCartItems: [{ itemId: "kaju-1", name: "Kaju Katli", qty: 90 }],
        existingCartMerchantId: "m-1",
        targetMerchantId: "m-1",
        compositionItems: [{ itemId: "kaju-1", name: "Kaju Katli", qty: 20 }],
      });
      expect(overQty.ok).toBe(false);
      if (!overQty.ok) expect(overQty.kind).toBe("item_qty_exceeded");

      // 90 + 9 = 99 -> accepted
      const exactQty = validateCompositionCartBounds({
        existingCartItems: [{ itemId: "kaju-1", name: "Kaju Katli", qty: 90 }],
        existingCartMerchantId: "m-1",
        targetMerchantId: "m-1",
        compositionItems: [{ itemId: "kaju-1", name: "Kaju Katli", qty: 9 }],
      });
      expect(exactQty).toEqual({ ok: true });

      // Duplicate composition entries aggregated (60 + 45 = 105 > 99)
      const aggOver = validateCompositionCartBounds({
        existingCartItems: [],
        existingCartMerchantId: null,
        targetMerchantId: "m-1",
        compositionItems: [
          { itemId: "kaju-1", name: "Kaju Katli", qty: 60 },
          { itemId: "kaju-1", name: "Kaju Katli", qty: 45 },
        ],
      });
      expect(aggOver.ok).toBe(false);

      // 49 distinct in cart + hero + 1 pairing = 51 > 50
      const cart49 = Array.from({ length: 49 }, (_, i) => ({
        itemId: `c-${i}`,
        qty: 1,
      }));
      const distinctOver = validateCompositionCartBounds({
        existingCartItems: cart49,
        existingCartMerchantId: "m-1",
        targetMerchantId: "m-1",
        compositionItems: [
          { itemId: "hero", qty: 1 },
          { itemId: "pair-1", qty: 1 },
        ],
      });
      expect(distinctOver.ok).toBe(false);
      if (!distinctOver.ok) expect(distinctOver.kind).toBe("distinct_items_exceeded");

      // Non-empty cart with unknown/null merchantId fails closed
      const unknownScope = validateCompositionCartBounds({
        existingCartItems: [{ itemId: "old-1", qty: 1 }],
        existingCartMerchantId: null,
        targetMerchantId: "m-1",
        compositionItems: [{ itemId: "kaju-1", qty: 1 }],
      });
      expect(unknownScope.ok).toBe(false);
      if (!unknownScope.ok) {
        expect(unknownScope.kind).toBe("unknown_cart_merchant_scope");
      }

      // Known different merchant validates composition fresh (MerchantSwitchModal path)
      const crossBranch = validateCompositionCartBounds({
        existingCartItems: [{ itemId: "kaju-1", qty: 90 }],
        existingCartMerchantId: "m-other",
        targetMerchantId: "m-1",
        compositionItems: [{ itemId: "kaju-1", qty: 20 }],
      });
      expect(crossBranch).toEqual({ ok: true });
    });

    it("separates standalone parseAndValidateDraftCandidate integrity from CartContext and maintains dual-store monotonic recency", () => {
      resetInMemoryPlateDraftsForTests();
      const now = 1_700_000_000_000;
      const valid = parseAndValidateDraftCandidate({
        rawJson: JSON.stringify({
          version: 1,
          merchantId: "m-1",
          itemId: "paneer-1",
          beat: "pairings",
          heroQty: 20,
          selectedPairings: {
            "paneer-1": 3, // base-dish self-duplication stripped
            "sold-out": 2, // unavailable stripped
            "naan-1": 2,
          },
          updatedAtMs: now - 1000,
        }),
        mode: "studio",
        merchantId: "m-1",
        itemId: "paneer-1",
        isHeroAvailable: true,
        allMenuItems: SAMPLE_MENU,
        nowMs: now,
      });
      expect(valid?.heroQty).toBe(20);
      expect(valid?.selectedPairings).toEqual({ "naan-1": 2 });

      // Expired past PLATE_DRAFT_EXPIRY_MS -> null
      const expired = parseAndValidateDraftCandidate({
        rawJson: JSON.stringify({
          version: 1,
          merchantId: "m-1",
          itemId: "paneer-1",
          beat: "pick_pack",
          heroQty: 2,
          selectedPairings: {},
          updatedAtMs: now - PLATE_DRAFT_EXPIRY_MS - 1,
        }),
        mode: "studio",
        merchantId: "m-1",
        itemId: "paneer-1",
        isHeroAvailable: true,
        allMenuItems: SAMPLE_MENU,
        nowMs: now,
      });
      expect(expired).toBeNull();

      // Write studio + quick without sessionStorage in node -> in-memory isolation & recovery
      const w1 = writeStudioDraft({
        merchantId: "m-1",
        itemId: "paneer-1",
        beat: "pairings",
        heroQty: 3,
        selectedPairings: { "naan-1": 1 },
        nowMs: now,
      });
      const q1 = writeQuickAddDraft({
        merchantId: "m-1",
        itemId: "paneer-1",
        selectedQty: 2,
        nowMs: now,
      });
      expect(w1?.heroQty).toBe(3);
      expect(q1?.selectedQty).toBe(2);
      expect(
        readStudioDraft({
          merchantId: "m-1",
          itemId: "paneer-1",
          isHeroAvailable: true,
          allMenuItems: SAMPLE_MENU,
          nowMs: now,
        })?.selectedPairings
      ).toEqual({ "naan-1": 1 });
      expect(
        readQuickAddDraft({
          merchantId: "m-1",
          itemId: "paneer-1",
          isHeroAvailable: true,
          nowMs: now,
        })?.selectedQty
      ).toBe(2);
    });
  });

  describe("RollingNumber SSR safety & zero-clutter negative guards", () => {
    it("RollingNumber renders plain static text on light tier and under reducedMotion=true", () => {
      const lightHtml = renderToStaticMarkup(
        React.createElement(RollingNumber, { value: 450, prefix: "₹" })
      );
      expect(lightHtml).toContain("₹450");
      expect(lightHtml).not.toContain("rolling-num-up");
      expect(lightHtml).not.toContain("rolling-num-down");

      mockAdaptiveControl.tier = "flagship";
      mockAdaptiveControl.reducedMotion = true;
      const reducedHtml = renderToStaticMarkup(
        React.createElement(RollingNumber, { value: 450, prefix: "₹" })
      );
      expect(reducedHtml).toContain("₹450");
      expect(reducedHtml).not.toContain("rolling-num-up");
      expect(reducedHtml).not.toContain("rolling-num-down");
    });

    it("guarantees permanently retired clutter files do NOT exist and profile/page.tsx has zero undefined brass tokens", () => {
      const retiredFiles = [
        "src/lib/components/storefront/TasteCompassSheet.tsx",
        "src/lib/components/menu/BrassUnitDial.tsx",
      ];
      for (const rel of retiredFiles) {
        expect(
          fs.existsSync(path.resolve(process.cwd(), rel)),
          `${rel} must NOT exist on feat/video-clean-ui`
        ).toBe(false);
      }

      const profileSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/profile/page.tsx"),
        "utf8"
      );
      expect(profileSrc).not.toContain("var(--brass-");
      expect(profileSrc).not.toContain("useSearchParams");
      expect(profileSrc).not.toContain("bg-emerald-600");
      expect(profileSrc).not.toContain("text-amber-600");
      expect(profileSrc).not.toContain("text-pink-600");
    });
  });
});
