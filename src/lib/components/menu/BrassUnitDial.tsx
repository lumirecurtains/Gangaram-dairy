"use client";

import { useCallback, useState, type PointerEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { useAdaptiveTierControl } from "@/lib/hooks/useAdaptiveTier";
import { resolveItemMeasure } from "@/lib/storefront/culinaryMetadata";

export interface BrassUnitDialProps {
  name: string;
  qty: number;
  measureUnit?: string | null;
  isAvailable?: boolean;
  onDecrement: () => void;
  onIncrement: () => void;
}

/**
 * Weapon 1 — Smart Auto-Unit Brass Weight Dial.
 * Single-Measure Rule: renders ONLY ONE clean readout (`500g`, `1kg`, `4 pcs`,
 * `2 plates`, or honest `2`) over a calibrated brass vernier hairline rail.
 * Preserves 44px accessible decrement/increment controls and disables haptics
 * and flagship sheen strictly whenever `tier === "light"` or `reducedMotion`.
 */
export function BrassUnitDial({
  name,
  qty,
  measureUnit,
  isAvailable = true,
  onDecrement,
  onIncrement,
}: BrassUnitDialProps) {
  const { tier, reducedMotion } = useAdaptiveTierControl();
  const [sheenX, setSheenX] = useState<number>(0);
  const [sheenActive, setSheenActive] = useState<boolean>(false);

  const measure = resolveItemMeasure({ name, measureUnit });
  const label = measure.formatForQty(qty);
  const allowMotion = tier !== "light" && !reducedMotion;
  const allowFlagshipSheen = tier === "flagship" && !reducedMotion;

  const triggerHaptic = useCallback(() => {
    if (!allowMotion) return;
    try {
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(8);
      }
    } catch {
      // Ignore unsupported/blocked vibration
    }
  }, [allowMotion]);

  const handleDecrement = useCallback(() => {
    triggerHaptic();
    onDecrement();
  }, [onDecrement, triggerHaptic]);

  const handleIncrement = useCallback(() => {
    if (!isAvailable) return;
    triggerHaptic();
    onIncrement();
  }, [isAvailable, onIncrement, triggerHaptic]);

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!allowFlagshipSheen) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) return;
      const nextX = Math.max(
        -20,
        Math.min(Math.round(rect.width - 20), Math.round(e.clientX - rect.left - 20))
      );
      setSheenX(nextX);
      if (!sheenActive) setSheenActive(true);
    },
    [allowFlagshipSheen, sheenActive]
  );

  const handlePointerLeave = useCallback(() => {
    if (sheenActive) setSheenActive(false);
  }, [sheenActive]);

  return (
    <div
      className="relative inline-flex items-center gap-1 rounded-xl p-0.5 border overflow-hidden brass-dial-rail"
      style={{
        background: "var(--brass-rail)",
        borderColor: "var(--brass-border)",
      }}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      data-measure-kind={measure.kind}
    >
      {allowFlagshipSheen && sheenActive && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-10 opacity-45"
          style={{
            background:
              "linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.75), transparent)",
            transform: `translate3d(${sheenX}px, 0, 0)`,
          }}
        />
      )}

      <button
        type="button"
        onClick={handleDecrement}
        className="relative z-10 min-w-[44px] min-h-[44px] w-11 h-11 rounded-lg flex items-center justify-center text-white transition-transform hover:scale-105 active:scale-95"
        style={{ background: "var(--primary-fill)" }}
        aria-label={`Decrease quantity of ${name}`}
      >
        <Minus className="w-4 h-4" aria-hidden="true" />
      </button>

      <div
        className="relative z-10 flex flex-col items-center justify-center min-w-[52px] px-1.5 select-none"
        style={{ color: "var(--brass-text)" }}
      >
        <span
          className={`font-bold text-xs sm:text-sm leading-none tabular-nums whitespace-nowrap ${
            allowMotion ? "animate-count-up" : ""
          }`}
          key={`${qty}-${label}`}
        >
          {label}
        </span>
        <span
          aria-hidden="true"
          className="mt-1 flex items-end gap-[3px] opacity-65"
        >
          <span className="w-[1px] h-1 bg-current rounded-full" />
          <span className="w-[1px] h-1.5 bg-current rounded-full" />
          <span className="w-[1.5px] h-2 bg-current rounded-full" />
          <span className="w-[1px] h-1.5 bg-current rounded-full" />
          <span className="w-[1px] h-1 bg-current rounded-full" />
        </span>
      </div>

      <button
        type="button"
        onClick={handleIncrement}
        disabled={!isAvailable}
        className="relative z-10 min-w-[44px] min-h-[44px] w-11 h-11 rounded-lg flex items-center justify-center text-white transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
        style={{ background: "var(--primary-fill)" }}
        aria-label={`Increase quantity of ${name}`}
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}
