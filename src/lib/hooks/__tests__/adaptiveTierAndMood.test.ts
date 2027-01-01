import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  TIER_DOWNGRADE_DELAY_MS,
  TIER_UPGRADE_DELAY_MS,
  createTierHysteresisScheduler,
  getAdaptiveTierRank,
  resolveAdaptiveTier,
  readBrowserAdaptiveSignals,
  readAdaptiveTierOverride,
  setAdaptiveTierOverride,
  UI_TIER_OVERRIDE_STORAGE_KEY,
  useAdaptiveTier,
  useAdaptiveTierControl,
  type AdaptiveSignals,
  type AdaptiveTier,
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

describe("Stage 5 Clean Engine — 4-Gear Adaptive Engine, Hysteresis Network-Flap Guard, Mood & CSS Hygiene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("resolveAdaptiveTier exhaustive 4-gear matrix", () => {
    it("returns 'light' (Gear 1) for reducedMotion, saveData, slow networks, low RAM, or low CPU fallback", () => {
      expect(
        resolveAdaptiveTier(
          makeSignals({ reducedMotion: true, deviceMemoryGb: 8, hardwareConcurrency: 12 })
        )
      ).toBe("light");

      expect(
        resolveAdaptiveTier(
          makeSignals({ saveData: true, deviceMemoryGb: 8, hardwareConcurrency: 12 })
        )
      ).toBe("light");

      for (const net of ["slow-2g", "2g", "3g"]) {
        expect(
          resolveAdaptiveTier(makeSignals({ effectiveType: net, deviceMemoryGb: 8 }))
        ).toBe("light");
      }

      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 1 }))).toBe("light");
      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 2 }))).toBe("light");

      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: null, deviceMemoryGb: null, hardwareConcurrency: 2 })
        )
      ).toBe("light");
    });

    it("returns 'signature' (Gear 2) for mid-range devices and Safari/Firefox missing-API defaults", () => {
      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: "4g", deviceMemoryGb: 4, hardwareConcurrency: 8 })
        )
      ).toBe("signature");

      expect(
        resolveAdaptiveTier(
          makeSignals({ effectiveType: null, deviceMemoryGb: null, hardwareConcurrency: 4 })
        )
      ).toBe("signature");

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

    it("floors tier to light (2D) when offline, high RTT (>450ms), or low downlink (<1.2 Mbps)", () => {
      const baseFlagship = {
        reducedMotion: false,
        saveData: false,
        effectiveType: "4g",
        deviceMemoryGb: 8,
        hardwareConcurrency: 8,
      };
      expect(resolveAdaptiveTier(baseFlagship)).toBe("flagship");
      expect(resolveAdaptiveTier({ ...baseFlagship, offline: true })).toBe("light");
      expect(resolveAdaptiveTier({ ...baseFlagship, rttMs: 650 })).toBe("light");
      expect(resolveAdaptiveTier({ ...baseFlagship, downlinkMbps: 0.7 })).toBe("light");
    });

    it("readAdaptiveTierOverride and setAdaptiveTierOverride safely persist and clear overrides in client storage", () => {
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

        store.set(UI_TIER_OVERRIDE_STORAGE_KEY, "invalid-tier");
        expect(readAdaptiveTierOverride()).toBe("auto");

        setAdaptiveTierOverride("auto");
        expect(store.has(UI_TIER_OVERRIDE_STORAGE_KEY)).toBe(false);
        expect(readAdaptiveTierOverride()).toBe("auto");
      } finally {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    });
  });

  describe("createTierHysteresisScheduler (deterministic network-flap guard)", () => {
    it("exports canonical rank ordering and delay constants", () => {
      expect(TIER_DOWNGRADE_DELAY_MS).toBe(2500);
      expect(TIER_UPGRADE_DELAY_MS).toBe(8000);
      expect(getAdaptiveTierRank("light")).toBe(1);
      expect(getAdaptiveTierRank("signature")).toBe(2);
      expect(getAdaptiveTierRank("cinema")).toBe(3);
      expect(getAdaptiveTierRank("flagship")).toBe(4);
    });

    it("ignores a brief 500ms cinema -> light -> cinema network flap without committing downgrade", () => {
      vi.useFakeTimers();
      const committed: AdaptiveTier[] = [];
      const scheduler = createTierHysteresisScheduler({
        initialTier: "cinema",
        onCommit: (t) => committed.push(t),
      });

      scheduler.propose("light");
      vi.advanceTimersByTime(500);
      // Network recovers before 2500ms
      scheduler.propose("cinema");
      vi.advanceTimersByTime(10_000);

      expect(committed).toEqual([]);
      expect(scheduler.getCurrent()).toBe("cinema");
    });

    it("commits a sustained downgrade strictly at 2500ms (not at 2499ms)", () => {
      vi.useFakeTimers();
      const committed: AdaptiveTier[] = [];
      const scheduler = createTierHysteresisScheduler({
        initialTier: "cinema",
        onCommit: (t) => committed.push(t),
      });

      scheduler.propose("light");
      vi.advanceTimersByTime(2499);
      expect(committed).toEqual([]);
      expect(scheduler.getCurrent()).toBe("cinema");

      vi.advanceTimersByTime(1);
      expect(committed).toEqual(["light"]);
      expect(scheduler.getCurrent()).toBe("light");
    });

    it("waits strictly 8000ms (not 7999ms) before committing a recovery upgrade", () => {
      vi.useFakeTimers();
      const committed: AdaptiveTier[] = [];
      const scheduler = createTierHysteresisScheduler({
        initialTier: "light",
        onCommit: (t) => committed.push(t),
      });

      scheduler.propose("cinema");
      vi.advanceTimersByTime(7999);
      expect(committed).toEqual([]);
      expect(scheduler.getCurrent()).toBe("light");

      vi.advanceTimersByTime(1);
      expect(committed).toEqual(["cinema"]);
      expect(scheduler.getCurrent()).toBe("cinema");
    });

    it("commits immediate: true at 0ms (for hard safety / first mount) and cancels any pending timer", () => {
      vi.useFakeTimers();
      const committed: AdaptiveTier[] = [];
      const scheduler = createTierHysteresisScheduler({
        initialTier: "cinema",
        onCommit: (t) => committed.push(t),
      });

      // Schedule a slow upgrade first
      scheduler.propose("flagship");
      vi.advanceTimersByTime(1000);
      expect(committed).toEqual([]);

      // Hard safety trigger (e.g., saveData / reducedMotion / critical battery) commits at 0ms
      scheduler.propose("light", { immediate: true });
      expect(committed).toEqual(["light"]);
      expect(scheduler.getCurrent()).toBe("light");

      // Prior pending flagship timer must NEVER fire
      vi.advanceTimersByTime(15_000);
      expect(committed).toEqual(["light"]);
    });

    it("cancel() prevents pending timers from firing after unmount", () => {
      vi.useFakeTimers();
      const committed: AdaptiveTier[] = [];
      const scheduler = createTierHysteresisScheduler({
        initialTier: "cinema",
        onCommit: (t) => committed.push(t),
      });

      scheduler.propose("light");
      vi.advanceTimersByTime(1000);
      scheduler.cancel();
      vi.advanceTimersByTime(10_000);

      expect(committed).toEqual([]);
      expect(scheduler.getCurrent()).toBe("cinema");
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

      expect(resolveStorefrontMood(Number.NaN)).toBe("morning");
      expect(resolveStorefrontMood(Number.POSITIVE_INFINITY)).toBe("morning");
      expect(resolveStorefrontMood(-1)).toBe("night");
      expect(resolveStorefrontMood(24)).toBe("night");
    });
  });

  describe("globals.css 4-Gear .glass gating, RollingNumber animations & clean zero-clutter hygiene", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );

    it("disables backdrop-filter by default on .glass and enables blur only on signature, cinema, and flagship tiers", () => {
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

    it("keeps strictly ONE prefers-reduced-motion block disabling rolling-num animations and contains zero retired UI clutter tokens", () => {
      expect(css).not.toContain("@keyframes sold-out-stripes");
      expect(css).toContain(".sold-out-stripes {");

      const reducedMotionBlocks =
        css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) ?? [];
      expect(reducedMotionBlocks).toHaveLength(1);

      const reducedIdx = css.indexOf("@media (prefers-reduced-motion: reduce)");
      const reducedTail = css.slice(reducedIdx);
      expect(reducedTail).toContain(".rolling-num-up");
      expect(reducedTail).toContain(".rolling-num-down");

      // Zero permanently retired UI clutter tokens/classes
      expect(css).not.toContain("--brass-rail");
      expect(css).not.toContain("--brass-text");
      expect(css).not.toContain(".brass-dial-rail");
      expect(css).not.toContain(".dynamic-island-pill");
      expect(css).not.toContain(".hero-specular-edge");

      const pulseDotMatch = css.match(/@keyframes\s+pulse-dot\s*\{([\s\S]*?)\n\}/);
      expect(pulseDotMatch).not.toBeNull();
      expect(pulseDotMatch![1]).not.toContain("box-shadow");
      expect(pulseDotMatch![1]).toContain("transform:");
      expect(pulseDotMatch![1]).toContain("opacity:");
    });
  });
});
