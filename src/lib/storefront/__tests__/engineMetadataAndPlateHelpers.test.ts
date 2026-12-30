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
  getBoxVesselVisual,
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
