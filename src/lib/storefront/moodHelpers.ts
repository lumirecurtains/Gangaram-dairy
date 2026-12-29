"use client";

// ============================================================
// TIME-OF-DAY STOREFRONT MOOD HELPERS
// Stage 5 — Batch 2B: Pure client-hour mood resolution
// ("morning" | "evening" | "night") with zero API calls and
// SSR-safe null initial state to avoid hydration mismatch.
// ============================================================

import { useEffect, useState } from "react";

export type StorefrontMood = "morning" | "evening" | "night";

/**
 * Pure deterministic time-of-day mood resolver.
 * Normalizes any finite hour into 0..23; non-finite inputs fall back to "morning".
 * - 05:00..15:59 -> "morning"
 * - 16:00..20:59 -> "evening"
 * - 21:00..04:59 -> "night"
 */
export function resolveStorefrontMood(hour: number): StorefrontMood {
  if (typeof hour !== "number" || !Number.isFinite(hour)) {
    return "morning";
  }
  const normalizedHour = ((Math.floor(hour) % 24) + 24) % 24;
  if (normalizedHour >= 5 && normalizedHour < 16) {
    return "morning";
  }
  if (normalizedHour >= 16 && normalizedHour < 21) {
    return "evening";
  }
  return "night";
}

/**
 * SSR-safe hook returning null during SSR & initial client render,
 * then resolving local client mood and syncing `data-mood` post-mount.
 */
export function useStorefrontMood(): StorefrontMood | null {
  const [mood, setMood] = useState<StorefrontMood | null>(null);

  useEffect(() => {
    const resolved = resolveStorefrontMood(new Date().getHours());
    try {
      if (typeof document !== "undefined" && document.documentElement) {
        if (typeof document.documentElement.setAttribute === "function") {
          document.documentElement.setAttribute("data-mood", resolved);
        } else if (document.documentElement.dataset) {
          document.documentElement.dataset.mood = resolved;
        }
      }
    } catch {
      // Non-fatal in restricted DOM environments
    }
    // Sync client-only local time mood after hydration to avoid SSR mismatch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMood(resolved);
  }, []);

  return mood;
}
