"use client";

// ============================================================
// 4-GEAR ADAPTIVE UI ENGINE
// Stage 5 — Batch 2B -> Batch 3A: Deterministic device/network/battery
// tiering ("light" | "signature" | "cinema" | "flagship") with
// SSR-safe "light" default, client demo override channel, and
// independent prefers-reduced-motion JS tracking.
// ============================================================

import { useCallback, useEffect, useState } from "react";

export type AdaptiveTier = "light" | "signature" | "cinema" | "flagship";
export type AdaptiveTierOverride = "auto" | AdaptiveTier;

export const UI_TIER_OVERRIDE_STORAGE_KEY = "gangaram_ui_tier_override";
export const UI_TIER_OVERRIDE_EVENT = "gangaram-ui-tier-override";

export interface AdaptiveSignals {
  reducedMotion: boolean;
  saveData: boolean;
  effectiveType: string | null;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  /** Optional for backward compatibility with Batch 2B fixtures (defaults to false). */
  lowBattery?: boolean;
  /** Optional for backward compatibility with Batch 2B fixtures (defaults to false). */
  finePointer?: boolean;
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
}

interface BatteryManagerLike {
  charging?: boolean;
  level?: number;
  addEventListener?: (type: "chargingchange" | "levelchange", listener: () => void) => void;
  removeEventListener?: (type: "chargingchange" | "levelchange", listener: () => void) => void;
}

interface NavigatorWithCapabilities extends Navigator {
  connection?: NetworkInformationLike;
  deviceMemory?: number;
  getBattery?: () => Promise<BatteryManagerLike>;
}

const SLOW_EFFECTIVE_TYPES: ReadonlySet<string> = new Set([
  "slow-2g",
  "2g",
  "3g",
]);

const VALID_TIER_OVERRIDES: ReadonlySet<string> = new Set([
  "auto",
  "light",
  "signature",
  "cinema",
  "flagship",
]);

/**
 * Pure deterministic 4-Gear tier resolver:
 * - Gear 1 ("light"): reduced motion, Save-Data, low battery (<15% unplugged),
 *   slow network (<= 3g), low RAM (<= 2 GB), or low CPU (<= 2 cores when memory unavailable).
 * - Gear 4 ("flagship"): fast/unknown network (4g or null) AND
 *   (>= 8 GB RAM with >= 8 or unknown cores) OR (null memory + >= 8 cores + fine pointer).
 * - Gear 3 ("cinema"): fast/unknown network (4g or null) AND
 *   (>= 6 GB RAM) OR (null memory + >= 6 cores).
 * - Gear 2 ("signature"): balanced default for mid-range & Safari/Firefox mobile devices.
 */
export function resolveAdaptiveTier(signals: AdaptiveSignals): AdaptiveTier {
  const normalizedEffectiveType =
    typeof signals.effectiveType === "string" && signals.effectiveType.trim()
      ? signals.effectiveType.trim().toLowerCase()
      : null;

  const memory =
    typeof signals.deviceMemoryGb === "number" &&
    Number.isFinite(signals.deviceMemoryGb)
      ? signals.deviceMemoryGb
      : null;

  const cores =
    typeof signals.hardwareConcurrency === "number" &&
    Number.isFinite(signals.hardwareConcurrency)
      ? signals.hardwareConcurrency
      : null;

  const lowBattery = signals.lowBattery === true;
  const finePointer = signals.finePointer === true;

  // Gear 1 ("light") — hard safety floor
  if (
    signals.reducedMotion ||
    signals.saveData ||
    lowBattery ||
    (normalizedEffectiveType !== null &&
      SLOW_EFFECTIVE_TYPES.has(normalizedEffectiveType)) ||
    (memory !== null && memory <= 2) ||
    (memory === null && cores !== null && cores <= 2)
  ) {
    return "light";
  }

  const networkAllowsHigh =
    normalizedEffectiveType === "4g" || normalizedEffectiveType === null;

  // Gear 4 ("flagship")
  const hardwareAllowsFlagship =
    (memory !== null && memory >= 8 && (cores === null || cores >= 8)) ||
    (memory === null && cores !== null && cores >= 8 && finePointer);

  if (networkAllowsHigh && hardwareAllowsFlagship) {
    return "flagship";
  }

  // Gear 3 ("cinema")
  const hardwareAllowsCinema =
    (memory !== null && memory >= 6) ||
    (memory === null && cores !== null && cores >= 6);

  if (networkAllowsHigh && hardwareAllowsCinema) {
    return "cinema";
  }

  // Gear 2 ("signature")
  return "signature";
}

/**
 * Safely reads synchronous browser capability signals without throwing on Safari,
 * Firefox, SSR, or restricted/private browsing environments.
 * (`lowBattery` is queried asynchronously inside `useAdaptiveTierControl`.)
 */
export function readBrowserAdaptiveSignals(): AdaptiveSignals {
  if (typeof window === "undefined") {
    return {
      reducedMotion: false,
      saveData: false,
      effectiveType: null,
      deviceMemoryGb: null,
      hardwareConcurrency: null,
      finePointer: false,
    };
  }

  let reducedMotion = false;
  try {
    reducedMotion = Boolean(
      typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    reducedMotion = false;
  }

  let finePointer = false;
  try {
    finePointer = Boolean(
      typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: fine)").matches
    );
  } catch {
    finePointer = false;
  }

  let saveData = false;
  let effectiveType: string | null = null;
  let deviceMemoryGb: number | null = null;
  let hardwareConcurrency: number | null = null;

  try {
    const nav =
      typeof navigator !== "undefined"
        ? (navigator as NavigatorWithCapabilities)
        : null;

    if (nav) {
      const conn = nav.connection;
      if (conn && typeof conn === "object") {
        saveData = conn.saveData === true;
        effectiveType =
          typeof conn.effectiveType === "string" && conn.effectiveType.trim()
            ? conn.effectiveType.trim()
            : null;
      }

      if (
        typeof nav.deviceMemory === "number" &&
        Number.isFinite(nav.deviceMemory) &&
        nav.deviceMemory > 0
      ) {
        deviceMemoryGb = nav.deviceMemory;
      }

      if (
        typeof nav.hardwareConcurrency === "number" &&
        Number.isFinite(nav.hardwareConcurrency) &&
        nav.hardwareConcurrency > 0
      ) {
        hardwareConcurrency = nav.hardwareConcurrency;
      }
    }
  } catch {
    // Gracefully degrade to null signals
  }

  return {
    reducedMotion,
    saveData,
    effectiveType,
    deviceMemoryGb,
    hardwareConcurrency,
    finePointer,
  };
}

export function readAdaptiveTierOverride(): AdaptiveTierOverride {
  if (typeof window === "undefined") return "auto";
  try {
    const stored = window.localStorage.getItem(UI_TIER_OVERRIDE_STORAGE_KEY);
    if (stored && VALID_TIER_OVERRIDES.has(stored)) {
      return stored as AdaptiveTierOverride;
    }
  } catch {
    // Ignore storage restriction
  }
  return "auto";
}

export function setAdaptiveTierOverride(next: AdaptiveTierOverride): void {
  if (typeof window === "undefined") return;
  const safeNext: AdaptiveTierOverride = VALID_TIER_OVERRIDES.has(next)
    ? next
    : "auto";
  try {
    if (safeNext === "auto") {
      window.localStorage.removeItem(UI_TIER_OVERRIDE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(UI_TIER_OVERRIDE_STORAGE_KEY, safeNext);
    }
  } catch {
    // Ignore storage restriction
  }
  try {
    window.dispatchEvent(new Event(UI_TIER_OVERRIDE_EVENT));
  } catch {
    // Ignore dispatch errors
  }
}

export interface AdaptiveTierControlState {
  tier: AdaptiveTier;
  detectedTier: AdaptiveTier;
  override: AdaptiveTierOverride;
  reducedMotion: boolean;
  setOverride: (next: AdaptiveTierOverride) => void;
}

/**
 * Full SSR-safe adaptive UI controller exposing active tier, auto-detected tier,
 * developer override control, and independently live-tracked `reducedMotion`.
 */
export function useAdaptiveTierControl(): AdaptiveTierControlState {
  const [detectedTier, setDetectedTier] = useState<AdaptiveTier>("light");
  const [override, setOverrideState] = useState<AdaptiveTierOverride>("auto");
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    let lowBatteryState = false;

    const recompute = () => {
      if (cancelled) return;
      const signals = readBrowserAdaptiveSignals();
      setReducedMotion(signals.reducedMotion);
      setDetectedTier(
        resolveAdaptiveTier({
          ...signals,
          lowBattery: lowBatteryState,
        })
      );
      setOverrideState(readAdaptiveTierOverride());
    };

    recompute();

    let motionMql: MediaQueryList | null = null;
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        motionMql = window.matchMedia("(prefers-reduced-motion: reduce)");
        motionMql.addEventListener?.("change", recompute);
      }
    } catch {
      motionMql = null;
    }

    let pointerMql: MediaQueryList | null = null;
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        pointerMql = window.matchMedia("(pointer: fine)");
        pointerMql.addEventListener?.("change", recompute);
      }
    } catch {
      pointerMql = null;
    }

    let conn: NetworkInformationLike | null = null;
    try {
      const nav =
        typeof navigator !== "undefined"
          ? (navigator as NavigatorWithCapabilities)
          : null;
      if (nav?.connection && typeof nav.connection.addEventListener === "function") {
        conn = nav.connection;
        conn.addEventListener?.("change", recompute);
      }
    } catch {
      conn = null;
    }

    let batteryRef: BatteryManagerLike | null = null;
    const handleBatteryChange = () => {
      if (cancelled || !batteryRef) return;
      lowBatteryState =
        batteryRef.charging === false &&
        typeof batteryRef.level === "number" &&
        Number.isFinite(batteryRef.level) &&
        batteryRef.level < 0.15;
      recompute();
    };

    try {
      const nav =
        typeof navigator !== "undefined"
          ? (navigator as NavigatorWithCapabilities)
          : null;
      if (nav && typeof nav.getBattery === "function") {
        void nav
          .getBattery()
          .then((battery) => {
            if (cancelled || !battery) return;
            batteryRef = battery;
            handleBatteryChange();
            battery.addEventListener?.("chargingchange", handleBatteryChange);
            battery.addEventListener?.("levelchange", handleBatteryChange);
          })
          .catch(() => {
            // Gracefully ignore battery API rejection
          });
      }
    } catch {
      // Gracefully ignore missing Battery API (Safari/Firefox)
    }

    const handleStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === UI_TIER_OVERRIDE_STORAGE_KEY) {
        recompute();
      }
    };

    try {
      window.addEventListener(UI_TIER_OVERRIDE_EVENT, recompute);
      window.addEventListener("storage", handleStorage);
    } catch {
      // Ignore restricted window
    }

    return () => {
      cancelled = true;
      try {
        motionMql?.removeEventListener?.("change", recompute);
      } catch {
        // Ignore cleanup errors
      }
      try {
        pointerMql?.removeEventListener?.("change", recompute);
      } catch {
        // Ignore cleanup errors
      }
      try {
        conn?.removeEventListener?.("change", recompute);
      } catch {
        // Ignore cleanup errors
      }
      try {
        batteryRef?.removeEventListener?.("chargingchange", handleBatteryChange);
        batteryRef?.removeEventListener?.("levelchange", handleBatteryChange);
      } catch {
        // Ignore cleanup errors
      }
      try {
        window.removeEventListener(UI_TIER_OVERRIDE_EVENT, recompute);
        window.removeEventListener("storage", handleStorage);
      } catch {
        // Ignore cleanup errors
      }
    };
  }, []);

  const setOverride = useCallback((next: AdaptiveTierOverride) => {
    setAdaptiveTierOverride(next);
    setOverrideState(readAdaptiveTierOverride());
  }, []);

  const tier: AdaptiveTier = override === "auto" ? detectedTier : override;

  return {
    tier,
    detectedTier,
    override,
    reducedMotion,
    setOverride,
  };
}

/**
 * SSR-safe hook returning the active 4-Gear adaptive UI tier.
 * Always initializes to "light" on SSR and first client render to prevent
 * hydration mismatches, then promotes post-mount and reacts to live changes.
 */
export function useAdaptiveTier(): AdaptiveTier {
  return useAdaptiveTierControl().tier;
}
