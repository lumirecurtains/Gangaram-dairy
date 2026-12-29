"use client";

// ============================================================
// 3-GEAR ADAPTIVE UI ENGINE
// Stage 5 — Batch 2B: Deterministic device/network tiering
// ("light" | "signature" | "cinema") with SSR-safe "light"
// default to guarantee zero hydration mismatch.
// ============================================================

import { useEffect, useState } from "react";

export type AdaptiveTier = "light" | "signature" | "cinema";

export interface AdaptiveSignals {
  reducedMotion: boolean;
  saveData: boolean;
  effectiveType: string | null;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
}

interface NavigatorWithCapabilities extends Navigator {
  connection?: NetworkInformationLike;
  deviceMemory?: number;
}

const SLOW_EFFECTIVE_TYPES: ReadonlySet<string> = new Set([
  "slow-2g",
  "2g",
  "3g",
]);

/**
 * Pure deterministic 3-Gear tier resolver:
 * - Gear 1 ("light"): reduced motion, Save-Data, slow network (<= 3g),
 *   low RAM (<= 2 GB), or low CPU (<= 2 cores when deviceMemory unavailable).
 * - Gear 3 ("cinema"): fast/unknown-desktop network (4g or null) AND
 *   high RAM (>= 6 GB) OR high CPU (>= 8 cores when deviceMemory unavailable).
 * - Gear 2 ("signature"): balanced default for mid-range & Safari/Firefox devices.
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

  // Gear 1 ("light")
  if (
    signals.reducedMotion ||
    signals.saveData ||
    (normalizedEffectiveType !== null &&
      SLOW_EFFECTIVE_TYPES.has(normalizedEffectiveType)) ||
    (memory !== null && memory <= 2) ||
    (memory === null && cores !== null && cores <= 2)
  ) {
    return "light";
  }

  // Gear 3 ("cinema")
  const networkAllowsCinema =
    normalizedEffectiveType === "4g" || normalizedEffectiveType === null;
  const hardwareAllowsCinema =
    (memory !== null && memory >= 6) ||
    (memory === null && cores !== null && cores >= 8);

  if (networkAllowsCinema && hardwareAllowsCinema) {
    return "cinema";
  }

  // Gear 2 ("signature")
  return "signature";
}

/**
 * Safely reads browser capability signals without throwing on Safari,
 * Firefox, SSR, or restricted/private browsing environments.
 */
export function readBrowserAdaptiveSignals(): AdaptiveSignals {
  if (typeof window === "undefined") {
    return {
      reducedMotion: false,
      saveData: false,
      effectiveType: null,
      deviceMemoryGb: null,
      hardwareConcurrency: null,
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
  };
}

/**
 * SSR-safe hook returning the active 3-Gear adaptive UI tier.
 * Always initializes to "light" on SSR and first client render to prevent
 * hydration mismatches, then promotes post-mount and reacts to live changes.
 */
export function useAdaptiveTier(): AdaptiveTier {
  const [tier, setTier] = useState<AdaptiveTier>("light");

  useEffect(() => {
    const updateTier = () => {
      setTier(resolveAdaptiveTier(readBrowserAdaptiveSignals()));
    };

    updateTier();

    let mql: MediaQueryList | null = null;
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        mql = window.matchMedia("(prefers-reduced-motion: reduce)");
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", updateTier);
        }
      }
    } catch {
      mql = null;
    }

    let conn: NetworkInformationLike | null = null;
    try {
      const nav =
        typeof navigator !== "undefined"
          ? (navigator as NavigatorWithCapabilities)
          : null;
      if (nav?.connection && typeof nav.connection.addEventListener === "function") {
        conn = nav.connection;
        conn.addEventListener?.("change", updateTier);
      }
    } catch {
      conn = null;
    }

    return () => {
      try {
        if (mql && typeof mql.removeEventListener === "function") {
          mql.removeEventListener("change", updateTier);
        }
      } catch {
        // Ignore cleanup errors
      }
      try {
        if (conn && typeof conn.removeEventListener === "function") {
          conn.removeEventListener("change", updateTier);
        }
      } catch {
        // Ignore cleanup errors
      }
    };
  }, []);

  return tier;
}
