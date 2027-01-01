"use client";

// ============================================================
// 4-GEAR ADAPTIVE UI ENGINE WITH HYSTERESIS NETWORK-FLAP GUARD
// Stage 5 Reset — Step 1: Deterministic device/network/battery
// tiering ("light" | "signature" | "cinema" | "flagship") with
// SSR-safe "light" default, pure hysteresis scheduler to ignore
// brief 4G<->3G blips, client demo override channel, and
// independent prefers-reduced-motion JS tracking.
// ============================================================

import { useCallback, useEffect, useState } from "react";

export type AdaptiveTier = "light" | "signature" | "cinema" | "flagship";
export type AdaptiveTierOverride = "auto" | AdaptiveTier;
export type UiExperienceMode = "auto" | "2d" | "3d";

export const UI_TIER_OVERRIDE_STORAGE_KEY = "gangaram_ui_tier_override";
export const UI_TIER_OVERRIDE_EVENT = "gangaram-ui-tier-override";

/** Post-mount downgrade debounce to absorb transient 4G -> 3G -> 4G blips. */
export const TIER_DOWNGRADE_DELAY_MS = 2500;
/** Post-mount upgrade cooldown to prevent oscillation ping-pong. */
export const TIER_UPGRADE_DELAY_MS = 8000;
/** Active scroll/touch/tap hold window before non-critical downgrades apply. */
export const INTERACTION_HOLD_MS = 1600;
export const HIGH_RTT_THRESHOLD_MS = 450;
export const LOW_DOWNLINK_THRESHOLD_MBPS = 1.2;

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
  /** Real-time network resilience checks (optional for backward compatibility). */
  offline?: boolean;
  rttMs?: number | null;
  downlinkMbps?: number | null;
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  rtt?: number;
  downlink?: number;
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

const TIER_RANK_MAP: Record<AdaptiveTier, number> = {
  light: 1,
  signature: 2,
  cinema: 3,
  flagship: 4,
};

export function getAdaptiveTierRank(tier: AdaptiveTier): number {
  return TIER_RANK_MAP[tier];
}

export interface TierHysteresisSchedulerOptions {
  initialTier: AdaptiveTier;
  onCommit: (tier: AdaptiveTier) => void;
  downgradeDelayMs?: number;
  upgradeDelayMs?: number;
}

export interface TierHysteresisScheduler {
  propose: (nextTier: AdaptiveTier, options?: { immediate?: boolean }) => void;
  cancel: () => void;
  getCurrent: () => AdaptiveTier;
}

/**
 * Pure deterministic hysteresis scheduler for post-mount adaptive tier changes.
 * - `immediate: true` commits at 0ms and cancels any pending timer.
 * - `rank(next) < rank(current)` commits after `downgradeDelayMs` (default 2500ms).
 * - `rank(next) > rank(current)` commits after `upgradeDelayMs` (default 8000ms).
 * - `rank(next) === rank(current)` cancels any pending timer immediately so brief
 *   500ms network blips (`cinema -> light -> cinema`) never commit a downgrade.
 */
export function createTierHysteresisScheduler({
  initialTier,
  onCommit,
  downgradeDelayMs = TIER_DOWNGRADE_DELAY_MS,
  upgradeDelayMs = TIER_UPGRADE_DELAY_MS,
}: TierHysteresisSchedulerOptions): TierHysteresisScheduler {
  let currentTier: AdaptiveTier = initialTier;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingTarget: AdaptiveTier | null = null;

  const cancel = () => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    pendingTarget = null;
  };

  const propose = (
    nextTier: AdaptiveTier,
    options?: { immediate?: boolean }
  ) => {
    if (options?.immediate === true) {
      cancel();
      if (nextTier !== currentTier) {
        currentTier = nextTier;
        onCommit(nextTier);
      }
      return;
    }

    const nextRank = getAdaptiveTierRank(nextTier);
    const currentRank = getAdaptiveTierRank(currentTier);

    if (nextRank === currentRank) {
      cancel();
      return;
    }

    if (pendingTarget === nextTier && pendingTimer !== null) {
      return;
    }

    cancel();
    const delayMs =
      nextRank < currentRank ? downgradeDelayMs : upgradeDelayMs;

    pendingTarget = nextTier;
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      pendingTarget = null;
      currentTier = nextTier;
      onCommit(nextTier);
    }, delayMs);
  };

  const getCurrent = () => currentTier;

  return {
    propose,
    cancel,
    getCurrent,
  };
}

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
  const isOffline = signals.offline === true;
  const rttMs =
    typeof signals.rttMs === "number" && Number.isFinite(signals.rttMs)
      ? signals.rttMs
      : null;
  const downlinkMbps =
    typeof signals.downlinkMbps === "number" &&
    Number.isFinite(signals.downlinkMbps) &&
    signals.downlinkMbps > 0
      ? signals.downlinkMbps
      : null;

  // Gear 1 ("light" / 2D) — hard safety floor including flaky latency/downlink/offline
  if (
    signals.reducedMotion ||
    signals.saveData ||
    lowBattery ||
    isOffline ||
    (normalizedEffectiveType !== null &&
      SLOW_EFFECTIVE_TYPES.has(normalizedEffectiveType)) ||
    (rttMs !== null && rttMs > HIGH_RTT_THRESHOLD_MS) ||
    (downlinkMbps !== null && downlinkMbps < LOW_DOWNLINK_THRESHOLD_MBPS) ||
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

/**
 * Reads live network quality metrics (`online`, `rtt`, `downlink`) separately so
 * existing callers expecting the strict 6-field `readBrowserAdaptiveSignals()`
 * snapshot keep deterministic equality while runtime guards gain full latency awareness.
 */
export function readExtendedNetworkSignals(): {
  offline: boolean;
  rttMs: number | null;
  downlinkMbps: number | null;
} {
  if (typeof window === "undefined") {
    return { offline: false, rttMs: null, downlinkMbps: null };
  }
  let offline = false;
  let rttMs: number | null = null;
  let downlinkMbps: number | null = null;
  try {
    const nav =
      typeof navigator !== "undefined"
        ? (navigator as NavigatorWithCapabilities & { onLine?: boolean })
        : null;
    if (nav) {
      if (nav.onLine === false) offline = true;
      const conn = nav.connection;
      if (conn && typeof conn === "object") {
        if (typeof conn.rtt === "number" && Number.isFinite(conn.rtt) && conn.rtt > 0) {
          rttMs = conn.rtt;
        }
        if (
          typeof conn.downlink === "number" &&
          Number.isFinite(conn.downlink) &&
          conn.downlink > 0
        ) {
          downlinkMbps = conn.downlink;
        }
      }
    }
  } catch {
    // Graceful fallback
  }
  return { offline, rttMs, downlinkMbps };
}

export function toUiExperienceMode(override: AdaptiveTierOverride): UiExperienceMode {
  if (override === "auto") return "auto";
  if (override === "light") return "2d";
  return "3d";
}

export function fromUiExperienceMode(mode: UiExperienceMode): AdaptiveTierOverride {
  if (mode === "2d") return "light";
  if (mode === "3d") return "flagship";
  return "auto";
}

export function isCriticalSafetyFloorActive(signals: {
  reducedMotion?: boolean;
  saveData?: boolean;
  lowBattery?: boolean;
  offline?: boolean;
  effectiveType?: string | null;
}): boolean {
  const eff =
    typeof signals.effectiveType === "string"
      ? signals.effectiveType.trim().toLowerCase()
      : null;
  return Boolean(
    signals.reducedMotion ||
      signals.saveData ||
      signals.lowBattery ||
      signals.offline ||
      eff === "slow-2g" ||
      eff === "2g"
  );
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
  /** Simplified user-facing mode (`"auto"` | `"2d"` | `"3d"`). */
  uiMode: UiExperienceMode;
  effectiveUiMode: "2d" | "3d";
  safetyClamped: boolean;
  setUiMode: (mode: UiExperienceMode) => void;
}

/**
 * Full SSR-safe adaptive UI controller exposing active tier, auto-detected tier,
 * simplified Auto / 2D / 3D mode control, and independently live-tracked `reducedMotion`.
 * Post-mount detected tier changes are stabilized through hysteresis + active-gesture hold
 * so brief mobile network flaps never mid-tap destabilize the viewport.
 */
export function useAdaptiveTierControl(): AdaptiveTierControlState {
  const [detectedTier, setDetectedTier] = useState<AdaptiveTier>("light");
  const [override, setOverrideState] = useState<AdaptiveTierOverride>("auto");
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);
  const [safetyClampedState, setSafetyClampedState] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    let lowBatteryState = false;
    let initialMountDone = false;
    let interactionUntilMs = 0;
    let interactionTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduler = createTierHysteresisScheduler({
      initialTier: "light",
      onCommit: (committedTier) => {
        if (!cancelled) {
          setDetectedTier(committedTier);
        }
      },
    });

    const recompute = (forceImmediate = false) => {
      if (cancelled) return;
      const signals = readBrowserAdaptiveSignals();
      const netExt = readExtendedNetworkSignals();
      setReducedMotion(signals.reducedMotion);
      setOverrideState(readAdaptiveTierOverride());

      const mergedSignals: AdaptiveSignals = {
        ...signals,
        ...netExt,
        lowBattery: lowBatteryState,
      };
      const criticalFloor = isCriticalSafetyFloorActive(mergedSignals);
      setSafetyClampedState(criticalFloor);

      const nextDetected = resolveAdaptiveTier(mergedSignals);

      // Hold non-critical downgrades cleanly while user is actively scrolling/tapping
      if (!forceImmediate && initialMountDone && !criticalFloor) {
        const now = Date.now();
        if (
          now < interactionUntilMs &&
          getAdaptiveTierRank(nextDetected) < getAdaptiveTierRank(scheduler.getCurrent())
        ) {
          if (interactionTimer === null) {
            interactionTimer = setTimeout(() => {
              interactionTimer = null;
              recompute(false);
            }, INTERACTION_HOLD_MS);
          }
          return;
        }
      }

      const immediate = forceImmediate || !initialMountDone || criticalFloor;
      initialMountDone = true;

      scheduler.propose(nextDetected, { immediate });
    };

    const handleInteraction = () => {
      interactionUntilMs = Date.now() + INTERACTION_HOLD_MS;
    };

    const handleAdaptiveSignalChange = () => recompute(false);
    const handleOverrideSync = () => recompute(true);

    recompute(true);

    let motionMql: MediaQueryList | null = null;
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        motionMql = window.matchMedia("(prefers-reduced-motion: reduce)");
        motionMql.addEventListener?.("change", handleAdaptiveSignalChange);
      }
    } catch {
      motionMql = null;
    }

    let pointerMql: MediaQueryList | null = null;
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        pointerMql = window.matchMedia("(pointer: fine)");
        pointerMql.addEventListener?.("change", handleAdaptiveSignalChange);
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
        conn.addEventListener?.("change", handleAdaptiveSignalChange);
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
      recompute(false);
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
        handleOverrideSync();
      }
    };

    try {
      window.addEventListener(UI_TIER_OVERRIDE_EVENT, handleOverrideSync);
      window.addEventListener("storage", handleStorage);
      window.addEventListener("online", handleAdaptiveSignalChange);
      window.addEventListener("offline", handleAdaptiveSignalChange);
      window.addEventListener("pointerdown", handleInteraction, { passive: true });
      window.addEventListener("scroll", handleInteraction, { passive: true });
    } catch {
      // Ignore restricted window
    }

    return () => {
      cancelled = true;
      scheduler.cancel();
      if (interactionTimer !== null) {
        clearTimeout(interactionTimer);
        interactionTimer = null;
      }
      try {
        motionMql?.removeEventListener?.("change", handleAdaptiveSignalChange);
      } catch {
        // Ignore cleanup errors
      }
      try {
        pointerMql?.removeEventListener?.("change", handleAdaptiveSignalChange);
      } catch {
        // Ignore cleanup errors
      }
      try {
        conn?.removeEventListener?.("change", handleAdaptiveSignalChange);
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
        window.removeEventListener(UI_TIER_OVERRIDE_EVENT, handleOverrideSync);
        window.removeEventListener("storage", handleStorage);
        window.removeEventListener("online", handleAdaptiveSignalChange);
        window.removeEventListener("offline", handleAdaptiveSignalChange);
        window.removeEventListener("pointerdown", handleInteraction);
        window.removeEventListener("scroll", handleInteraction);
      } catch {
        // Ignore cleanup errors
      }
    };
  }, []);

  const setOverride = useCallback((next: AdaptiveTierOverride) => {
    setAdaptiveTierOverride(next);
    setOverrideState(readAdaptiveTierOverride());
  }, []);

  const setUiMode = useCallback((mode: UiExperienceMode) => {
    const mapped = fromUiExperienceMode(mode);
    setAdaptiveTierOverride(mapped);
    setOverrideState(readAdaptiveTierOverride());
  }, []);

  // Clamp manual 3D choice cleanly when OS reduced-motion, offline, Save-Data, 2G, or critical battery triggers
  const rawTier: AdaptiveTier = override === "auto" ? detectedTier : override;
  const clamped = override !== "auto" && override !== "light" && safetyClampedState;
  const tier: AdaptiveTier = clamped ? "light" : rawTier;
  const uiMode: UiExperienceMode = toUiExperienceMode(override);
  const effectiveUiMode: "2d" | "3d" = tier === "light" ? "2d" : "3d";

  return {
    tier,
    detectedTier,
    override,
    reducedMotion,
    setOverride,
    uiMode,
    effectiveUiMode,
    safetyClamped: clamped,
    setUiMode,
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
