import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  resolveAdaptiveTier,
  readBrowserAdaptiveSignals,
  readAdaptiveTierOverride,
  setAdaptiveTierOverride,
  UI_TIER_OVERRIDE_STORAGE_KEY,
  useAdaptiveTier,
  useAdaptiveTierControl,
  type AdaptiveSignals,
} from "@/lib/hooks/useAdaptiveTier";
import {
  resolveStorefrontMood,
  useStorefrontMood,
} from "@/lib/storefront/moodHelpers";

function makeSignals(overrides: Partial<AdaptiveSignals> = {}): AdaptiveSignals {
  return {
    reducedMotion: false,
    saveData: false,
    effectiveType: "4g",
    deviceMemoryGb: 4,
    hardwareConcurrency: 4,
    ...overrides,
  };
}

describe("Stage 5 Batch 2B — 3-Gear Adaptive Engine, Time-of-Day Mood & CSS Hygiene", () => {
  describe("resolveAdaptiveTier exhaustive matrix", () => {
    it("returns 'light' (Gear 1) for reducedMotion, saveData, slow networks, low RAM, or low CPU fallback", () => {
      // Reduced motion overrides flagship hardware
      expect(
        resolveAdaptiveTier(
          makeSignals({ reducedMotion: true, deviceMemoryGb: 8, hardwareConcurrency: 12 })
        )
      ).toBe("light");

      // Save-Data overrides flagship hardware
      expect(
        resolveAdaptiveTier(
          makeSignals({ saveData: true, deviceMemoryGb: 8, hardwareConcurrency: 12 })
        )
      ).toBe("light");

      // Slow networks (slow-2g, 2g, 3g) force Gear 1 even on 8 GB RAM
      for (const net of ["slow-2g", "2g", "3g"]) {
        expect(
          resolveAdaptiveTier(makeSignals({ effectiveType: net, deviceMemoryGb: 8 }))
        ).toBe("light");
      }

      // Low RAM (1 GB, 2 GB) forces Gear 1 even on 4g
      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 1 }))).toBe("light");
      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 2 }))).toBe("light");

      // Safari/Firefox fallback: deviceMemory missing (null) + <= 2 CPU cores -> Gear 1
      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: null, deviceMemoryGb: null, hardwareConcurrency: 2 })
        )
      ).toBe("light");
    });

    it("returns 'signature' (Gear 2) for mid-range devices and Safari/Firefox missing-API defaults", () => {
      // Mid-range 4 GB RAM on 4g
      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: "4g", deviceMemoryGb: 4, hardwareConcurrency: 8 })
        )
      ).toBe("signature");

      // Safari/Firefox: no connection API, no deviceMemory, mid-range 4 cores
      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: null, deviceMemoryGb: null, hardwareConcurrency: 4 })
        )
      ).toBe("signature");

      // Safari/Firefox: all hardware/network APIs unavailable (null)
      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: null, deviceMemoryGb: null, hardwareConcurrency: null })
        )
      ).toBe("signature");
    });

    it("returns 'cinema' (Gear 3) for high-RAM 4g or high-core Safari/desktop devices", () => {
      expect(
        resolveAdaptiveTier(makeSignals({ effectiveType: "4g", deviceMemoryGb: 6 }))
      ).toBe("cinema");
      expect(
        resolveAdaptiveTier(makeSignals({ effectiveType: "4g", deviceMemoryGb: 8 }))
      ).toBe("cinema");

      // High-core Safari/Firefox desktop where connection & deviceMemory are absent
      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: null, deviceMemoryGb: null, hardwareConcurrency: 8 })
        )
      ).toBe("cinema");
    });

    it("returns 'flagship' (Gear 4) on fast networks with flagship RAM+CPU or fine-pointer high-core desktop, and downgrades on lowBattery", () => {
      expect(
        resolveAdaptiveTier(
          makeSignals({
            effectiveType: "4g",
            deviceMemoryGb: 8,
            hardwareConcurrency: 8,
          })
        )
      ).toBe("flagship");

      // Safari/macOS desktop without deviceMemory/connection but >= 8 cores + fine pointer
      expect(
        resolveAdaptiveTier(
          makeSignals({
            effectiveType: null,
            deviceMemoryGb: null,
            hardwareConcurrency: 8,
            finePointer: true,
          })
        )
      ).toBe("flagship");

      // Low battery (<15% unplugged) forces Gear 1 even on flagship hardware
      expect(
        resolveAdaptiveTier(
          makeSignals({
            effectiveType: "4g",
            deviceMemoryGb: 8,
            hardwareConcurrency: 12,
            lowBattery: true,
          })
        )
      ).toBe("light");

      // Slow network (3g) forces Gear 1 even on flagship hardware
      expect(
        resolveAdaptiveTier(
          makeSignals({
            effectiveType: "3g",
            deviceMemoryGb: 8,
            hardwareConcurrency: 12,
          })
        )
      ).toBe("light");
    });

    it("readBrowserAdaptiveSignals degrades safely in Node/SSR environment without throwing", () => {
      expect(readBrowserAdaptiveSignals()).toEqual({
        reducedMotion: false,
        saveData: false,
        effectiveType: null,
        deviceMemoryGb: null,
        hardwareConcurrency: null,
        finePointer: false,
      });
    });

    it("readAdaptiveTierOverride and setAdaptiveTierOverride safely persist and clear overrides in client storage", () => {
      // In Node SSR without window, readAdaptiveTierOverride returns "auto"
      expect(readAdaptiveTierOverride()).toBe("auto");

      const store = new Map<string, string>();
      const dispatched: string[] = [];
      const fakeWindow = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
          removeItem: (k: string) => {
            store.delete(k);
          },
        },
        dispatchEvent: (e: Event) => {
          dispatched.push(e.type);
          return true;
        },
      };

      const prevWindow = (globalThis as { window?: unknown }).window;
      (globalThis as { window?: unknown }).window = fakeWindow;
      try {
        setAdaptiveTierOverride("flagship");
        expect(store.get(UI_TIER_OVERRIDE_STORAGE_KEY)).toBe("flagship");
        expect(readAdaptiveTierOverride()).toBe("flagship");
        expect(dispatched.length).toBeGreaterThanOrEqual(1);

        // Invalid stored value falls back to "auto"
        store.set(UI_TIER_OVERRIDE_STORAGE_KEY, "invalid-tier");
        expect(readAdaptiveTierOverride()).toBe("auto");

        // Resetting to "auto" removes key
        setAdaptiveTierOverride("auto");
        expect(store.has(UI_TIER_OVERRIDE_STORAGE_KEY)).toBe(false);
        expect(readAdaptiveTierOverride()).toBe("auto");
      } finally {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    });
  });

  describe("SSR hydration safety", () => {
    it("useAdaptiveTier and useAdaptiveTierControl render 'light' / reducedMotion=false and useStorefrontMood renders null on SSR", () => {
      function Probe() {
        const tier = useAdaptiveTier();
        const ctrl = useAdaptiveTierControl();
        const mood = useStorefrontMood();
        return React.createElement(
          "div",
          {
            "data-tier": tier,
            "data-ctrl-tier": ctrl.tier,
            "data-reduced-motion": String(ctrl.reducedMotion),
            "data-mood": mood === null ? "null" : mood,
          },
          `${tier}:${String(mood)}`
        );
      }

      const html = renderToStaticMarkup(React.createElement(Probe));
      expect(html).toContain('data-tier="light"');
      expect(html).toContain('data-ctrl-tier="light"');
      expect(html).toContain('data-reduced-motion="false"');
      expect(html).toContain('data-mood="null"');
      expect(html).toContain("light:null");
    });
  });

  describe("resolveStorefrontMood across all 24 hours", () => {
    it("maps hours 0..23 deterministically to night, morning, and evening", () => {
      for (let h = 0; h < 24; h++) {
        const expected =
          h >= 5 && h < 16 ? "morning" : h >= 16 && h < 21 ? "evening" : "night";
        expect(resolveStorefrontMood(h), `hour=${h}`).toBe(expected);
      }

      // Edge & non-finite safety
      expect(resolveStorefrontMood(Number.NaN)).toBe("morning");
      expect(resolveStorefrontMood(Number.POSITIVE_INFINITY)).toBe("morning");
      expect(resolveStorefrontMood(-1)).toBe("night"); // normalizes to 23
      expect(resolveStorefrontMood(24)).toBe("night"); // normalizes to 0
    });
  });

  describe("globals.css 3-Gear .glass gating & CSS hygiene", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );

    it("disables backdrop-filter by default on .glass and enables blur only on signature and cinema tiers", () => {
      const baseGlassMatch = css.match(/\.glass\s*\{([\s\S]*?)\}/);
      expect(baseGlassMatch).not.toBeNull();
      expect(baseGlassMatch![1]).toContain("backdrop-filter: none;");
      expect(baseGlassMatch![1]).not.toMatch(/backdrop-filter:\s*blur\(/);

      expect(css).toMatch(
        /:root\[data-ui-tier="signature"\]\s+\.glass\s*\{[\s\S]*?backdrop-filter:\s*blur\(8px\);/
      );
      expect(css).toMatch(
        /:root\[data-ui-tier="cinema"\]\s+\.glass\s*\{[\s\S]*?backdrop-filter:\s*blur\(10px\)\s+saturate\(1\.15\);/
      );
      expect(css).toMatch(
        /:root\[data-ui-tier="flagship"\]\s+\.glass\s*\{[\s\S]*?backdrop-filter:\s*blur\(12px\)\s+saturate\(1\.22\);/
      );
    });

    it("removes unused @keyframes sold-out-stripes, consolidates prefers-reduced-motion, and uses compositor-only pulse-dot", () => {
      expect(css).not.toContain("@keyframes sold-out-stripes");
      expect(css).toContain(".sold-out-stripes {");

      const reducedMotionBlocks =
        css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? [];
      expect(reducedMotionBlocks).toHaveLength(1);

      const pulseDotMatch = css.match(/@keyframes\s+pulse-dot\s*\{([\s\S]*?)\n\}/);
      expect(pulseDotMatch).not.toBeNull();
      expect(pulseDotMatch![1]).not.toContain("box-shadow");
      expect(pulseDotMatch![1]).toContain("transform:");
      expect(pulseDotMatch![1]).toContain("opacity:");
    });
  });
});
