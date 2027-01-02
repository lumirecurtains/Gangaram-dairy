"use client";

// ============================================================
// VISUAL EXPERIENCE ENGINE (BATCH 1)
// Single root-mounted VisualExperienceProvider owning customer visual mode
// ("auto" | "2d" | "3d" mapped to "light" | "signature" | "cinema" | "flagship"),
// device capability detection, genuine hardware safety floor, low-battery Auto
// adjustment, and orthogonal prefers-reduced-motion tracking.
//
// Strictly separated from Network Adaptive Delivery: network conditions
// (2G/3G/4G/offline/RTT/downlink/Save-Data) never alter visual tiering.
// ============================================================

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type AdaptiveTier = "light" | "signature" | "cinema" | "flagship";
export type AdaptiveTierOverride = "auto" | AdaptiveTier;
export type UiExperienceMode = "auto" | "2d" | "3d";
export type AutoExperienceStatusLabel =
  | "Auto · 2D Fast"
  | "Auto · Balanced"
  | "Auto · 3D Studio";
export type VisualExperienceStatusLabel =
  | AutoExperienceStatusLabel
  | "2D Fast"
  | "3D Studio"
  | "3D (Safe 2D)";

export const UI_TIER_OVERRIDE_STORAGE_KEY = "gangaram_ui_tier_override";
export const UI_TIER_OVERRIDE_EVENT = "gangaram-ui-tier-override";
export const LOW_BATTERY_THRESHOLD = 0.15;

export interface AdaptiveSignals {
  reducedMotion: boolean;
  /** Retained in interface for caller fixture compatibility; ignored by Visual Experience Engine. */
  saveData?: boolean;
  /** Retained in interface for caller fixture compatibility; ignored by Visual Experience Engine. */
  effectiveType?: string | null;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  lowBattery?: boolean;
  finePointer?: boolean;
  /** Retained in interface for caller fixture compatibility; ignored by Visual Experience Engine. */
  offline?: boolean;
  /** Retained in interface for caller fixture compatibility; ignored by Visual Experience Engine. */
  rttMs?: number | null;
  /** Retained in interface for caller fixture compatibility; ignored by Visual Experience Engine. */
  downlinkMbps?: number | null;
}

interface BatteryManagerLike {
  charging?: boolean;
  level?: number;
  addEventListener?: (type: "chargingchange" | "levelchange", listener: () => void) => void;
  removeEventListener?: (type: "chargingchange" | "levelchange", listener: () => void) => void;
}

interface NavigatorWithCapabilities extends Navigator {
  deviceMemory?: number;
  getBattery?: () => Promise<BatteryManagerLike>;
}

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

function normalizePositiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/**
 * Genuine hardware safety floor:
 * - RAM <= 2 GB, OR
 * - RAM unavailable AND CPU <= 2 cores.
 * Network state, low battery, and reducedMotion never trigger this safety clamp.
 */
export function isHardwareSafetyFloorActive(signals: {
  deviceMemoryGb?: number | null;
  hardwareConcurrency?: number | null;
}): boolean {
  const memory = normalizePositiveNumber(signals.deviceMemoryGb);
  const cores = normalizePositiveNumber(signals.hardwareConcurrency);
  return (
    (memory !== null && memory <= 2) ||
    (memory === null && cores !== null && cores <= 2)
  );
}

/**
 * Pure deterministic 4-Gear visual tier resolver for Auto mode:
 * - Network conditions and OS prefers-reduced-motion never downgrade tier.
 * - "light" (Auto · 2D Fast): hardware safety floor OR unplugged battery < 15%.
 * - "flagship" (Auto · 3D Studio): >= 8 GB RAM (>= 8 or unknown cores) OR (null RAM + >= 8 cores + fine pointer).
 * - "cinema" (Auto · 3D Studio): >= 6 GB RAM OR (null RAM + >= 6 cores).
 * - "signature" (Auto · Balanced): balanced default for mid-range & Safari/WebKit missing-API devices.
 */
export function resolveAdaptiveTier(signals: AdaptiveSignals): AdaptiveTier {
  const memory = normalizePositiveNumber(signals.deviceMemoryGb);
  const cores = normalizePositiveNumber(signals.hardwareConcurrency);
  const finePointer = signals.finePointer === true;
  const lowBattery = signals.lowBattery === true;

  if (lowBattery || isHardwareSafetyFloorActive({ deviceMemoryGb: memory, hardwareConcurrency: cores })) {
    return "light";
  }

  const hardwareAllowsFlagship =
    (memory !== null && memory >= 8 && (cores === null || cores >= 8)) ||
    (memory === null && cores !== null && cores >= 8 && finePointer);

  if (hardwareAllowsFlagship) {
    return "flagship";
  }

  const hardwareAllowsCinema =
    (memory !== null && memory >= 6) ||
    (memory === null && cores !== null && cores >= 6);

  if (hardwareAllowsCinema) {
    return "cinema";
  }

  return "signature";
}

/**
 * Safely reads synchronous browser visual capability signals without throwing on Safari,
 * Firefox, SSR, or restricted/private browsing environments.
 * Never reads network connection metrics.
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

  let deviceMemoryGb: number | null = null;
  let hardwareConcurrency: number | null = null;

  try {
    const nav =
      typeof navigator !== "undefined"
        ? (navigator as NavigatorWithCapabilities)
        : null;

    if (nav) {
      deviceMemoryGb = normalizePositiveNumber(nav.deviceMemory);
      hardwareConcurrency = normalizePositiveNumber(nav.hardwareConcurrency);
    }
  } catch {
    // Gracefully degrade to null signals
  }

  return {
    reducedMotion,
    saveData: false,
    effectiveType: null,
    deviceMemoryGb,
    hardwareConcurrency,
    finePointer,
  };
}

export function isBatteryLowSnapshot(battery: BatteryManagerLike | null | undefined): boolean {
  if (!battery || typeof battery !== "object") return false;
  return (
    battery.charging === false &&
    typeof battery.level === "number" &&
    Number.isFinite(battery.level) &&
    battery.level < LOW_BATTERY_THRESHOLD
  );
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

export function formatAutoExperienceLabel(tier: AdaptiveTier): AutoExperienceStatusLabel {
  if (tier === "light") return "Auto · 2D Fast";
  if (tier === "signature") return "Auto · Balanced";
  return "Auto · 3D Studio";
}

export function getVisualExperienceStatusLabel(params: {
  uiMode: UiExperienceMode;
  tier: AdaptiveTier;
  safetyClamped: boolean;
}): VisualExperienceStatusLabel {
  if (params.uiMode === "auto") {
    return formatAutoExperienceLabel(params.tier);
  }
  if (params.uiMode === "2d") {
    return "2D Fast";
  }
  return params.safetyClamped ? "3D (Safe 2D)" : "3D Studio";
}

let lastWriteFallback: AdaptiveTierOverride | null = null;
let lastKnownOverride: AdaptiveTierOverride | null = null;

function parseAdaptiveTierOverrideValue(
  raw: string | null | undefined
): AdaptiveTierOverride {
  return raw && VALID_TIER_OVERRIDES.has(raw)
    ? (raw as AdaptiveTierOverride)
    : "auto";
}

export function readAdaptiveTierOverride(): AdaptiveTierOverride {
  if (typeof window === "undefined") return "auto";
  if (lastWriteFallback !== null) {
    return lastWriteFallback;
  }
  try {
    const stored = window.localStorage.getItem(UI_TIER_OVERRIDE_STORAGE_KEY);
    const parsed = parseAdaptiveTierOverrideValue(stored);
    lastKnownOverride = parsed;
    return parsed;
  } catch {
    return lastKnownOverride ?? "auto";
  }
}

export function setAdaptiveTierOverride(next: AdaptiveTierOverride): void {
  if (typeof window === "undefined") return;
  const safeNext: AdaptiveTierOverride = VALID_TIER_OVERRIDES.has(next)
    ? next
    : "auto";
  lastKnownOverride = safeNext;
  try {
    if (safeNext === "auto") {
      window.localStorage.removeItem(UI_TIER_OVERRIDE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(UI_TIER_OVERRIDE_STORAGE_KEY, safeNext);
    }
    lastWriteFallback = null;
  } catch {
    lastWriteFallback = safeNext;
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
  lowBattery?: boolean;
  setUiMode: (mode: UiExperienceMode) => void;
}

export interface ResolvedVisualExperienceSnapshot {
  tier: AdaptiveTier;
  detectedTier: AdaptiveTier;
  override: AdaptiveTierOverride;
  reducedMotion: boolean;
  uiMode: UiExperienceMode;
  effectiveUiMode: "2d" | "3d";
  safetyClamped: boolean;
  lowBattery: boolean;
}

/**
 * Pure deterministic visual state resolver combining hardware capability,
 * battery state (Auto only), reducedMotion (orthogonal), and user override.
 */
export function resolveVisualExperienceState(params: {
  signals: AdaptiveSignals;
  override: AdaptiveTierOverride;
  lowBattery?: boolean;
}): ResolvedVisualExperienceSnapshot {
  const lowBattery = params.lowBattery === true || params.signals.lowBattery === true;
  const detectedTier = resolveAdaptiveTier({
    ...params.signals,
    lowBattery,
  });

  const override = VALID_TIER_OVERRIDES.has(params.override)
    ? params.override
    : "auto";

  const hardwareFloor = isHardwareSafetyFloorActive(params.signals);
  const clamped = override !== "auto" && override !== "light" && hardwareFloor;

  let tier: AdaptiveTier;
  if (override === "auto") {
    tier = detectedTier;
  } else if (override === "light") {
    tier = "light";
  } else {
    tier = clamped ? "light" : override;
  }

  return {
    tier,
    detectedTier,
    override,
    reducedMotion: Boolean(params.signals.reducedMotion),
    uiMode: toUiExperienceMode(override),
    effectiveUiMode: tier === "light" ? "2d" : "3d",
    safetyClamped: clamped,
    lowBattery,
  };
}

const INITIAL_SSR_SNAPSHOT: ResolvedVisualExperienceSnapshot = {
  tier: "light",
  detectedTier: "light",
  override: "auto",
  reducedMotion: false,
  uiMode: "auto",
  effectiveUiMode: "2d",
  safetyClamped: false,
  lowBattery: false,
};

const STATIC_OUTSIDE_PROVIDER_STATE: AdaptiveTierControlState = {
  ...INITIAL_SSR_SNAPSHOT,
  setOverride: setAdaptiveTierOverride,
  setUiMode: (mode: UiExperienceMode) => {
    setAdaptiveTierOverride(fromUiExperienceMode(mode));
  },
};

export function isSameVisualExperienceSnapshot(
  a: ResolvedVisualExperienceSnapshot,
  b: ResolvedVisualExperienceSnapshot
): boolean {
  return (
    a.tier === b.tier &&
    a.detectedTier === b.detectedTier &&
    a.override === b.override &&
    a.reducedMotion === b.reducedMotion &&
    a.uiMode === b.uiMode &&
    a.effectiveUiMode === b.effectiveUiMode &&
    a.safetyClamped === b.safetyClamped &&
    a.lowBattery === b.lowBattery
  );
}

const VisualExperienceContext = createContext<AdaptiveTierControlState | null>(null);

export interface VisualExperienceListenerCallbacks {
  onSignalChange: () => void;
  onBatteryChange: (lowBattery: boolean) => void;
  onOverrideChange: (overrideFromEvent?: AdaptiveTierOverride) => void;
}

/**
 * Registers the single app-wide set of visual capability listeners
 * (reducedMotion, finePointer, optional Battery API, and override storage sync).
 * Never registers network, online/offline, or scroll/pointerdown listeners.
 */
export function subscribeVisualExperienceListeners(
  callbacks: VisualExperienceListenerCallbacks
): () => void {
  let cancelled = false;
  let motionMql: MediaQueryList | null = null;
  let pointerMql: MediaQueryList | null = null;
  let batteryRef: BatteryManagerLike | null = null;

  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      motionMql = window.matchMedia("(prefers-reduced-motion: reduce)");
      motionMql.addEventListener?.("change", callbacks.onSignalChange);
    }
  } catch {
    motionMql = null;
  }

  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      pointerMql = window.matchMedia("(pointer: fine)");
      pointerMql.addEventListener?.("change", callbacks.onSignalChange);
    }
  } catch {
    pointerMql = null;
  }

  const handleBatteryUpdate = () => {
    if (cancelled || !batteryRef) return;
    callbacks.onBatteryChange(isBatteryLowSnapshot(batteryRef));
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
          handleBatteryUpdate();
          battery.addEventListener?.("chargingchange", handleBatteryUpdate);
          battery.addEventListener?.("levelchange", handleBatteryUpdate);
        })
        .catch(() => {
          // Gracefully ignore rejected Battery API
        });
    }
  } catch {
    // Gracefully ignore missing Battery API (Safari/Firefox)
  }

  const isMatchingLocalStorageArea = (e: StorageEvent): boolean => {
    if (!("storageArea" in e) || e.storageArea == null) {
      return true;
    }
    try {
      return e.storageArea === window.localStorage;
    } catch {
      return false;
    }
  };

  const handleStorage = (e: StorageEvent) => {
    if (!isMatchingLocalStorageArea(e)) {
      return;
    }
    if (e.key === null) {
      lastWriteFallback = null;
      lastKnownOverride = "auto";
      callbacks.onOverrideChange("auto");
      return;
    }
    if (e.key === UI_TIER_OVERRIDE_STORAGE_KEY) {
      lastWriteFallback = null;
      if ("newValue" in e && e.newValue !== undefined) {
        const nextOverride = parseAdaptiveTierOverrideValue(e.newValue);
        lastKnownOverride = nextOverride;
        callbacks.onOverrideChange(nextOverride);
      } else {
        callbacks.onOverrideChange();
      }
    }
  };

  const handleSameTabOverride = () => {
    callbacks.onOverrideChange();
  };

  try {
    if (typeof window !== "undefined") {
      window.addEventListener(UI_TIER_OVERRIDE_EVENT, handleSameTabOverride);
      window.addEventListener("storage", handleStorage);
    }
  } catch {
    // Ignore restricted window
  }

  return () => {
    cancelled = true;
    try {
      motionMql?.removeEventListener?.("change", callbacks.onSignalChange);
    } catch {
      // Ignore cleanup errors
    }
    try {
      pointerMql?.removeEventListener?.("change", callbacks.onSignalChange);
    } catch {
      // Ignore cleanup errors
    }
    try {
      batteryRef?.removeEventListener?.("chargingchange", handleBatteryUpdate);
      batteryRef?.removeEventListener?.("levelchange", handleBatteryUpdate);
    } catch {
      // Ignore cleanup errors
    }
    try {
      if (typeof window !== "undefined") {
        window.removeEventListener(UI_TIER_OVERRIDE_EVENT, handleSameTabOverride);
        window.removeEventListener("storage", handleStorage);
      }
    } catch {
      // Ignore cleanup errors
    }
  };
}

/**
 * Root-mounted single Visual Experience Engine provider.
 * Initializes to SSR-safe "light" / reducedMotion=false and promotes post-mount.
 */
export function VisualExperienceProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] =
    useState<ResolvedVisualExperienceSnapshot>(INITIAL_SSR_SNAPSHOT);

  useEffect(() => {
    let lowBatteryState = false;

    const recompute = (explicitOverride?: AdaptiveTierOverride) => {
      const next = resolveVisualExperienceState({
        signals: readBrowserAdaptiveSignals(),
        override: explicitOverride ?? readAdaptiveTierOverride(),
        lowBattery: lowBatteryState,
      });
      setSnapshot((prev) =>
        isSameVisualExperienceSnapshot(prev, next) ? prev : next
      );
    };

    recompute();

    return subscribeVisualExperienceListeners({
      onSignalChange: () => recompute(),
      onBatteryChange: (nextLowBattery) => {
        if (nextLowBattery === lowBatteryState) return;
        lowBatteryState = nextLowBattery;
        recompute();
      },
      onOverrideChange: (overrideFromEvent) => recompute(overrideFromEvent),
    });
  }, []);

  const setOverride = useCallback((next: AdaptiveTierOverride) => {
    setAdaptiveTierOverride(next);
  }, []);

  const setUiMode = useCallback((mode: UiExperienceMode) => {
    setAdaptiveTierOverride(fromUiExperienceMode(mode));
  }, []);

  const contextValue = useMemo<AdaptiveTierControlState>(
    () => ({
      ...snapshot,
      setOverride,
      setUiMode,
    }),
    [snapshot, setOverride, setUiMode]
  );

  return createElement(
    VisualExperienceContext.Provider,
    { value: contextValue },
    children
  );
}

/**
 * Shared consumer hook reading VisualExperienceProvider state.
 * Outside VisualExperienceProvider (SSR or standalone tests), returns a static,
 * side-effect-free constant fallback with zero state machines or listeners.
 */
export function useAdaptiveTierControl(): AdaptiveTierControlState {
  return useContext(VisualExperienceContext) ?? STATIC_OUTSIDE_PROVIDER_STATE;
}

/**
 * SSR-safe hook returning the active 4-Gear adaptive visual tier.
 */
export function useAdaptiveTier(): AdaptiveTier {
  return useAdaptiveTierControl().tier;
}
