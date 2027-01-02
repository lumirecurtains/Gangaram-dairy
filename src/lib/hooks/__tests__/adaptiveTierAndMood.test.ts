import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  LOW_BATTERY_THRESHOLD,
  UI_TIER_OVERRIDE_EVENT,
  UI_TIER_OVERRIDE_STORAGE_KEY,
  VisualExperienceProvider,
  formatAutoExperienceLabel,
  fromUiExperienceMode,
  getAdaptiveTierRank,
  getVisualExperienceStatusLabel,
  isBatteryLowSnapshot,
  isHardwareSafetyFloorActive,
  isSameVisualExperienceSnapshot,
  readAdaptiveTierOverride,
  readBrowserAdaptiveSignals,
  resolveAdaptiveTier,
  resolveVisualExperienceState,
  setAdaptiveTierOverride,
  subscribeVisualExperienceListeners,
  toUiExperienceMode,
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
    effectiveType: null,
    deviceMemoryGb: 4,
    hardwareConcurrency: 4,
    finePointer: false,
    ...overrides,
  };
}

describe("Batch 1 Visual Experience Engine — Separation, Single Provider, Status Mapping, Mood & CSS Hygiene", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (typeof window === "undefined") {
      vi.stubGlobal("window", {
        localStorage: { removeItem: () => {} },
        dispatchEvent: () => true,
      });
      setAdaptiveTierOverride("auto");
      vi.unstubAllGlobals();
    } else {
      setAdaptiveTierOverride("auto");
    }
  });

  describe("Exact 4-tier Auto resolution & Safari fallback", () => {
    it("resolves light, signature, cinema, and flagship deterministically by hardware & battery", () => {
      expect(getAdaptiveTierRank("light")).toBe(1);
      expect(getAdaptiveTierRank("signature")).toBe(2);
      expect(getAdaptiveTierRank("cinema")).toBe(3);
      expect(getAdaptiveTierRank("flagship")).toBe(4);

      // Hardware floor -> light
      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 1 }))).toBe("light");
      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 2 }))).toBe("light");
      expect(
        resolveAdaptiveTier(makeSignals({ deviceMemoryGb: null, hardwareConcurrency: 2 }))
      ).toBe("light");

      // Mid-range / Safari fallback -> signature
      expect(
        resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 4, hardwareConcurrency: 8 }))
      ).toBe("signature");
      expect(
        resolveAdaptiveTier(makeSignals({ deviceMemoryGb: null, hardwareConcurrency: 4 }))
      ).toBe("signature");
      expect(
        resolveAdaptiveTier(makeSignals({ deviceMemoryGb: null, hardwareConcurrency: null }))
      ).toBe("signature");

      // Capable hardware -> cinema
      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 6 }))).toBe("cinema");
      expect(resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 8, hardwareConcurrency: 4 }))).toBe(
        "cinema"
      );
      expect(
        resolveAdaptiveTier(
          makeSignals({ deviceMemoryGb: null, hardwareConcurrency: 8, finePointer: false })
        )
      ).toBe("cinema");

      // High-end hardware -> flagship
      expect(
        resolveAdaptiveTier(makeSignals({ deviceMemoryGb: 8, hardwareConcurrency: 8 }))
      ).toBe("flagship");
      expect(
        resolveAdaptiveTier(
          makeSignals({ deviceMemoryGb: null, hardwareConcurrency: 8, finePointer: true })
        )
      ).toBe("flagship");
    });

    it("downgrades Auto to light on low battery and recovers automatically when charging or >= 15%", () => {
      expect(LOW_BATTERY_THRESHOLD).toBe(0.15);
      expect(isBatteryLowSnapshot({ charging: false, level: 0.14 })).toBe(true);
      expect(isBatteryLowSnapshot({ charging: false, level: 0.15 })).toBe(false);
      expect(isBatteryLowSnapshot({ charging: true, level: 0.05 })).toBe(false);

      const flagshipSignals = makeSignals({ deviceMemoryGb: 8, hardwareConcurrency: 8 });
      const lowBatAuto = resolveVisualExperienceState({
        signals: flagshipSignals,
        override: "auto",
        lowBattery: true,
      });
      expect(lowBatAuto.tier).toBe("light");
      expect(lowBatAuto.detectedTier).toBe("light");
      expect(lowBatAuto.safetyClamped).toBe(false);
      expect(lowBatAuto.lowBattery).toBe(true);

      const recoveredAuto = resolveVisualExperienceState({
        signals: flagshipSignals,
        override: "auto",
        lowBattery: false,
      });
      expect(recoveredAuto.tier).toBe("flagship");
      expect(recoveredAuto.detectedTier).toBe("flagship");
      expect(recoveredAuto.lowBattery).toBe(false);
    });
  });

  describe("Network independence & Reduced Motion separation", () => {
    it("ignores 2G/3G, offline, Save-Data, high RTT, and low downlink in both Auto and Manual 3D modes", () => {
      const hostileNetwork = {
        saveData: true,
        effectiveType: "slow-2g",
        offline: true,
        rttMs: 1200,
        downlinkMbps: 0.2,
      };

      const flagshipAuto = resolveVisualExperienceState({
        signals: makeSignals({
          deviceMemoryGb: 8,
          hardwareConcurrency: 8,
          ...hostileNetwork,
        }),
        override: "auto",
      });
      expect(flagshipAuto.tier).toBe("flagship");
      expect(flagshipAuto.safetyClamped).toBe(false);

      const safariAuto = resolveVisualExperienceState({
        signals: makeSignals({
          deviceMemoryGb: null,
          hardwareConcurrency: 4,
          ...hostileNetwork,
        }),
        override: "auto",
      });
      expect(safariAuto.tier).toBe("signature");

      const manual3d = resolveVisualExperienceState({
        signals: makeSignals({
          deviceMemoryGb: 4,
          hardwareConcurrency: 4,
          ...hostileNetwork,
        }),
        override: "flagship",
      });
      expect(manual3d.tier).toBe("flagship");
      expect(manual3d.safetyClamped).toBe(false);
    });

    it("keeps reducedMotion orthogonal so capable devices retain Plate Studio tier while motion is paused", () => {
      const autoReduced = resolveVisualExperienceState({
        signals: makeSignals({
          reducedMotion: true,
          deviceMemoryGb: 8,
          hardwareConcurrency: 8,
        }),
        override: "auto",
      });
      expect(autoReduced.tier).toBe("flagship");
      expect(autoReduced.reducedMotion).toBe(true);
      expect(autoReduced.safetyClamped).toBe(false);

      const manual3dReduced = resolveVisualExperienceState({
        signals: makeSignals({
          reducedMotion: true,
          deviceMemoryGb: 4,
          hardwareConcurrency: 4,
        }),
        override: "flagship",
      });
      expect(manual3dReduced.tier).toBe("flagship");
      expect(manual3dReduced.reducedMotion).toBe(true);
      expect(manual3dReduced.safetyClamped).toBe(false);
    });
  });

  describe("Manual 2D invariants, Manual 3D hardware safety floor & low-battery independence", () => {
    it("keeps Manual 2D always light and never safety-clamped", () => {
      for (const signals of [
        makeSignals({ deviceMemoryGb: 8, hardwareConcurrency: 12 }),
        makeSignals({ deviceMemoryGb: 1, hardwareConcurrency: 2, lowBattery: true }),
      ]) {
        const res = resolveVisualExperienceState({ signals, override: "light" });
        expect(res.tier).toBe("light");
        expect(res.uiMode).toBe("2d");
        expect(res.effectiveUiMode).toBe("2d");
        expect(res.safetyClamped).toBe(false);
      }
    });

    it("keeps Manual 3D at flagship even when lowBattery is true if hardware passes the genuine floor", () => {
      for (const signals of [
        makeSignals({ deviceMemoryGb: 8, hardwareConcurrency: 8, lowBattery: true }),
        makeSignals({ deviceMemoryGb: 4, hardwareConcurrency: 4, lowBattery: true }),
        makeSignals({ deviceMemoryGb: null, hardwareConcurrency: 4, lowBattery: true }),
      ]) {
        const res = resolveVisualExperienceState({
          signals,
          override: "flagship",
          lowBattery: true,
        });
        expect(res.tier).toBe("flagship");
        expect(res.uiMode).toBe("3d");
        expect(res.effectiveUiMode).toBe("3d");
        expect(res.safetyClamped).toBe(false);
        expect(res.lowBattery).toBe(true);
      }
    });

    it("clamps Manual 3D to Safe 2D ONLY on RAM <= 2 GB or unknown RAM with CPU <= 2 cores", () => {
      expect(isHardwareSafetyFloorActive({ deviceMemoryGb: 2, hardwareConcurrency: 8 })).toBe(true);
      expect(isHardwareSafetyFloorActive({ deviceMemoryGb: null, hardwareConcurrency: 2 })).toBe(true);
      expect(isHardwareSafetyFloorActive({ deviceMemoryGb: 4, hardwareConcurrency: 4 })).toBe(false);
      expect(isHardwareSafetyFloorActive({ deviceMemoryGb: null, hardwareConcurrency: 4 })).toBe(false);

      const clampedRam = resolveVisualExperienceState({
        signals: makeSignals({ deviceMemoryGb: 2, hardwareConcurrency: 8 }),
        override: "flagship",
      });
      expect(clampedRam.tier).toBe("light");
      expect(clampedRam.safetyClamped).toBe(true);

      const clampedCpu = resolveVisualExperienceState({
        signals: makeSignals({ deviceMemoryGb: null, hardwareConcurrency: 2 }),
        override: "flagship",
      });
      expect(clampedCpu.tier).toBe("light");
      expect(clampedCpu.safetyClamped).toBe(true);
    });
  });

  describe("Exact Auto / Manual status mapping & storage synchronization", () => {
    it("formats Auto · 2D Fast, Auto · Balanced, Auto · 3D Studio, 2D Fast, 3D Studio, and 3D (Safe 2D)", () => {
      expect(formatAutoExperienceLabel("light")).toBe("Auto · 2D Fast");
      expect(formatAutoExperienceLabel("signature")).toBe("Auto · Balanced");
      expect(formatAutoExperienceLabel("cinema")).toBe("Auto · 3D Studio");
      expect(formatAutoExperienceLabel("flagship")).toBe("Auto · 3D Studio");

      expect(
        getVisualExperienceStatusLabel({ uiMode: "auto", tier: "light", safetyClamped: false })
      ).toBe("Auto · 2D Fast");
      expect(
        getVisualExperienceStatusLabel({ uiMode: "auto", tier: "signature", safetyClamped: false })
      ).toBe("Auto · Balanced");
      expect(
        getVisualExperienceStatusLabel({ uiMode: "auto", tier: "cinema", safetyClamped: false })
      ).toBe("Auto · 3D Studio");
      expect(
        getVisualExperienceStatusLabel({ uiMode: "auto", tier: "flagship", safetyClamped: false })
      ).toBe("Auto · 3D Studio");
      expect(
        getVisualExperienceStatusLabel({ uiMode: "2d", tier: "light", safetyClamped: false })
      ).toBe("2D Fast");
      expect(
        getVisualExperienceStatusLabel({ uiMode: "3d", tier: "flagship", safetyClamped: false })
      ).toBe("3D Studio");
      expect(
        getVisualExperienceStatusLabel({ uiMode: "3d", tier: "light", safetyClamped: true })
      ).toBe("3D (Safe 2D)");

      expect(toUiExperienceMode("auto")).toBe("auto");
      expect(toUiExperienceMode("light")).toBe("2d");
      expect(toUiExperienceMode("signature")).toBe("3d");
      expect(toUiExperienceMode("flagship")).toBe("3d");
      expect(fromUiExperienceMode("auto")).toBe("auto");
      expect(fromUiExperienceMode("2d")).toBe("light");
      expect(fromUiExperienceMode("3d")).toBe("flagship");
    });

    it("persists overrides in gangaram_ui_tier_override and synchronizes same-tab and cross-tab events", () => {
      expect(readAdaptiveTierOverride()).toBe("auto");

      const store = new Map<string, string>();
      const listeners = new Map<string, Set<(e: unknown) => void>>();
      const addEventListener = (type: string, cb: (e: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      };
      const removeEventListener = (type: string, cb: (e: unknown) => void) => {
        listeners.get(type)?.delete(cb);
      };
      const dispatchEvent = (e: { type: string; key?: string | null }) => {
        listeners.get(e.type)?.forEach((cb) => cb(e));
        return true;
      };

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
        addEventListener,
        removeEventListener,
        dispatchEvent,
        matchMedia: (query: string) => ({
          matches: query.includes("fine"),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      };

      try {
        vi.stubGlobal("window", fakeWindow);
        vi.stubGlobal("navigator", {
          deviceMemory: 8,
          hardwareConcurrency: 8,
        });

        const onSignalChange = vi.fn();
        const onBatteryChange = vi.fn();
        const onOverrideChange = vi.fn();
        const unsub = subscribeVisualExperienceListeners({
          onSignalChange,
          onBatteryChange,
          onOverrideChange,
        });

        // Same-tab override dispatches UI_TIER_OVERRIDE_EVENT -> triggers onOverrideChange
        setAdaptiveTierOverride("flagship");
        expect(store.get(UI_TIER_OVERRIDE_STORAGE_KEY)).toBe("flagship");
        expect(readAdaptiveTierOverride()).toBe("flagship");
        expect(onOverrideChange).toHaveBeenCalledTimes(1);

        // Cross-tab storage event for matching key triggers onOverrideChange; unrelated key ignored
        dispatchEvent({ type: "storage", key: "unrelated_key" });
        expect(onOverrideChange).toHaveBeenCalledTimes(1);
        dispatchEvent({ type: "storage", key: UI_TIER_OVERRIDE_STORAGE_KEY });
        expect(onOverrideChange).toHaveBeenCalledTimes(2);

        store.set(UI_TIER_OVERRIDE_STORAGE_KEY, "invalid-tier");
        expect(readAdaptiveTierOverride()).toBe("auto");

        setAdaptiveTierOverride("auto");
        expect(store.has(UI_TIER_OVERRIDE_STORAGE_KEY)).toBe(false);
        expect(readAdaptiveTierOverride()).toBe("auto");
        expect(onOverrideChange).toHaveBeenCalledTimes(3);

        unsub();
        expect(listeners.get(UI_TIER_OVERRIDE_EVENT)?.size ?? 0).toBe(0);
        expect(listeners.get("storage")?.size ?? 0).toBe(0);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("handles localStorage failures, stale overrides, storage clearing, and recovery cleanly", () => {
      let storedValue: string | null = null;
      let throwOnGet = false;
      let setError: Error | null = null;
      let removeError: Error | null = null;
      const listeners = new Map<string, Set<(e: unknown) => void>>();

      const dispatchEvent = (e: {
        type: string;
        key?: string | null;
        newValue?: string | null;
        storageArea?: unknown;
      }) => {
        listeners.get(e.type)?.forEach((cb) => cb(e));
        return true;
      };

      const fakeSessionStorage = {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      };

      const fakeWindow = {
        localStorage: {
          getItem: () => {
            if (throwOnGet) throw new DOMException("Blocked", "SecurityError");
            return storedValue;
          },
          setItem: (_k: string, v: string) => {
            if (setError) throw setError;
            storedValue = v;
          },
          removeItem: () => {
            if (removeError) throw removeError;
            storedValue = null;
          },
        },
        sessionStorage: fakeSessionStorage,
        addEventListener: (type: string, cb: (e: unknown) => void) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(cb);
        },
        removeEventListener: (type: string, cb: (e: unknown) => void) => {
          listeners.get(type)?.delete(cb);
        },
        dispatchEvent,
        matchMedia: () => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      };

      const observedOverrides: Array<string | undefined> = [];
      let unsub: (() => void) | undefined;
      try {
        vi.stubGlobal("window", fakeWindow);
        unsub = subscribeVisualExperienceListeners({
          onSignalChange: vi.fn(),
          onBatteryChange: vi.fn(),
          onOverrideChange: (fromEvent) => observedOverrides.push(fromEvent),
        });

        // 1. Valid read followed by missing/invalid value resets lastKnownOverride to "auto"
        storedValue = "light";
        expect(readAdaptiveTierOverride()).toBe("light");
        storedValue = null;
        expect(readAdaptiveTierOverride()).toBe("auto");
        throwOnGet = true;
        expect(readAdaptiveTierOverride()).toBe("auto");

        // 2. SecurityError on both getItem & setItem preserves selected override in memory
        setError = new DOMException("Blocked", "SecurityError");
        setAdaptiveTierOverride("light");
        expect(readAdaptiveTierOverride()).toBe("light");

        // Unrelated storage event must NOT clear active failed-write fallback
        dispatchEvent({ type: "storage", key: "other_key", newValue: "x" });
        expect(readAdaptiveTierOverride()).toBe("light");

        // sessionStorage events (including key: null clear) must NOT reset localStorage override
        const countBeforeSession = observedOverrides.length;
        dispatchEvent({
          type: "storage",
          key: null,
          newValue: null,
          storageArea: fakeSessionStorage,
        });
        dispatchEvent({
          type: "storage",
          key: UI_TIER_OVERRIDE_STORAGE_KEY,
          newValue: "flagship",
          storageArea: fakeSessionStorage,
        });
        expect(observedOverrides.length).toBe(countBeforeSession);
        expect(readAdaptiveTierOverride()).toBe("light");

        // 3. QuotaExceededError while stale value sits in localStorage
        throwOnGet = false;
        storedValue = "flagship";
        setError = new DOMException("Quota", "QuotaExceededError");
        setAdaptiveTierOverride("light");
        expect(readAdaptiveTierOverride()).toBe("light");

        // 4. Failed removeItem when switching back to "auto"
        removeError = new DOMException("Blocked", "SecurityError");
        setAdaptiveTierOverride("auto");
        expect(readAdaptiveTierOverride()).toBe("auto");

        // 5. Authoritative cross-tab storage event clears failed-write fallback and uses event.newValue
        setError = new DOMException("Quota", "QuotaExceededError");
        setAdaptiveTierOverride("light");
        expect(readAdaptiveTierOverride()).toBe("light");
        dispatchEvent({
          type: "storage",
          key: UI_TIER_OVERRIDE_STORAGE_KEY,
          newValue: "flagship",
          storageArea: fakeWindow.localStorage,
        });
        expect(observedOverrides[observedOverrides.length - 1]).toBe("flagship");
        storedValue = "flagship";
        expect(readAdaptiveTierOverride()).toBe("flagship");

        // 6. Genuine localStorage clear (key === null, storageArea === localStorage) resets to "auto"
        dispatchEvent({
          type: "storage",
          key: null,
          newValue: null,
          storageArea: fakeWindow.localStorage,
        });
        expect(observedOverrides[observedOverrides.length - 1]).toBe("auto");
        storedValue = null;
        expect(readAdaptiveTierOverride()).toBe("auto");

        // 7. Throwing window.localStorage getter on storageArea check must not crash
        const throwingGetterWindow = {
          ...fakeWindow,
          get localStorage(): never {
            throw new DOMException("Blocked", "SecurityError");
          },
        };
        vi.stubGlobal("window", throwingGetterWindow);
        const countBeforeThrow = observedOverrides.length;
        dispatchEvent({
          type: "storage",
          key: null,
          newValue: null,
          storageArea: fakeSessionStorage,
        });
        expect(observedOverrides.length).toBe(countBeforeThrow);
      } finally {
        unsub?.();
        setError = null;
        removeError = null;
        throwOnGet = false;
        vi.stubGlobal("window", {
          localStorage: { removeItem: () => {} },
          dispatchEvent: () => true,
        });
        setAdaptiveTierOverride("auto");
        vi.unstubAllGlobals();
      }
    });

    it("isSameVisualExperienceSnapshot compares all 8 snapshot fields strictly", () => {
      const base = resolveVisualExperienceState({
        signals: makeSignals({ deviceMemoryGb: 8, hardwareConcurrency: 8 }),
        override: "auto",
        lowBattery: false,
      });
      expect(isSameVisualExperienceSnapshot(base, { ...base })).toBe(true);
      expect(isSameVisualExperienceSnapshot(base, { ...base, lowBattery: true })).toBe(false);
      expect(isSameVisualExperienceSnapshot(base, { ...base, reducedMotion: true })).toBe(false);
      expect(isSameVisualExperienceSnapshot(base, { ...base, safetyClamped: true })).toBe(false);
      expect(isSameVisualExperienceSnapshot(base, { ...base, tier: "cinema" })).toBe(false);
    });
  });

  describe("Single browser listener set, single shared provider & static outside-provider fallback", () => {
    it("readBrowserAdaptiveSignals degrades safely in Node/SSR environment without reading connection", () => {
      expect(readBrowserAdaptiveSignals()).toEqual({
        reducedMotion: false,
        saveData: false,
        effectiveType: null,
        deviceMemoryGb: null,
        hardwareConcurrency: null,
        finePointer: false,
      });
    });

    it("subscribeVisualExperienceListeners attaches one listener set and zero network/scroll/pointerdown listeners", async () => {
      const mqlRegistry = new Map<
        string,
        { addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> }
      >();
      const windowAdded: string[] = [];
      const windowRemoved: string[] = [];
      const batteryHandlers = new Map<string, () => void>();
      const batteryObj = {
        charging: false,
        level: 0.1,
        addEventListener: vi.fn((type: string, cb: () => void) => {
          batteryHandlers.set(type, cb);
        }),
        removeEventListener: vi.fn(),
      };

      try {
        vi.stubGlobal("window", {
          matchMedia: (q: string) => {
            const entry = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
            mqlRegistry.set(q, entry);
            return entry;
          },
          addEventListener: (t: string) => {
            windowAdded.push(t);
          },
          removeEventListener: (t: string) => {
            windowRemoved.push(t);
          },
        });
        vi.stubGlobal("navigator", {
          connection: { addEventListener: vi.fn(), effectiveType: "2g", saveData: true },
          getBattery: () => Promise.resolve(batteryObj),
        });

        const onBatteryChange = vi.fn();
        const unsub = subscribeVisualExperienceListeners({
          onSignalChange: vi.fn(),
          onBatteryChange,
          onOverrideChange: vi.fn(),
        });

        await Promise.resolve();
        expect(mqlRegistry.size).toBe(2);
        expect(windowAdded).toEqual([UI_TIER_OVERRIDE_EVENT, "storage"]);
        expect(windowAdded).not.toContain("online");
        expect(windowAdded).not.toContain("offline");
        expect(windowAdded).not.toContain("pointerdown");
        expect(windowAdded).not.toContain("scroll");
        expect(onBatteryChange).toHaveBeenCalledWith(true);

        // Plugging in triggers automatic battery recovery callback
        batteryObj.charging = true;
        batteryHandlers.get("chargingchange")?.();
        expect(onBatteryChange).toHaveBeenLastCalledWith(false);

        unsub();
        expect(windowRemoved).toEqual([UI_TIER_OVERRIDE_EVENT, "storage"]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("enforces single shared VisualExperienceProvider in providers.tsx, zero consumer state machines, and accurate Profile copy", () => {
      const hookSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/hooks/useAdaptiveTier.ts"),
        "utf8"
      );
      const providersSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/providers.tsx"),
        "utf8"
      );
      const profileSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/profile/page.tsx"),
        "utf8"
      );

      expect(hookSrc).not.toContain("navigator.connection");
      expect(hookSrc).not.toContain("createTierHysteresisScheduler");
      expect(hookSrc).toContain("useContext(VisualExperienceContext) ?? STATIC_OUTSIDE_PROVIDER_STATE");
      expect(providersSrc).toContain("<VisualExperienceProvider>");
      expect(profileSrc).toContain("getVisualExperienceStatusLabel");
      expect(profileSrc).toContain("low RAM or CPU hardware limits");
      expect(profileSrc).not.toContain("slow/offline network");
    });
  });

  describe("SSR hydration & shared provider context compatibility", () => {
    it("renders 'light' and reducedMotion=false both outside and inside VisualExperienceProvider on SSR", () => {
      function Probe({ label }: { label: string }) {
        const tier = useAdaptiveTier();
        const ctrl = useAdaptiveTierControl();
        const mood = useStorefrontMood();
        return React.createElement(
          "div",
          {
            "data-probe": label,
            "data-tier": tier,
            "data-ctrl-tier": ctrl.tier,
            "data-reduced-motion": String(ctrl.reducedMotion),
            "data-mood": mood === null ? "null" : mood,
          },
          `${tier}:${String(mood)}`
        );
      }

      const outsideHtml = renderToStaticMarkup(React.createElement(Probe, { label: "out" }));
      expect(outsideHtml).toContain('data-tier="light"');
      expect(outsideHtml).toContain('data-ctrl-tier="light"');
      expect(outsideHtml).toContain('data-reduced-motion="false"');
      expect(outsideHtml).toContain('data-mood="null"');
      expect(outsideHtml).toContain("light:null");

      const insideHtml = renderToStaticMarkup(
        React.createElement(
          VisualExperienceProvider,
          null,
          React.createElement(Probe, { label: "a" }),
          React.createElement(Probe, { label: "b" })
        )
      );
      expect(insideHtml).toContain('data-probe="a"');
      expect(insideHtml).toContain('data-probe="b"');
      expect(insideHtml).toContain('data-tier="light"');
      expect(insideHtml).toContain('data-ctrl-tier="light"');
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
