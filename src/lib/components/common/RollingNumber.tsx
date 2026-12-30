"use client";

import { useEffect, useRef, useState } from "react";
import { useAdaptiveTierControl } from "@/lib/hooks/useAdaptiveTier";

export interface RollingNumberProps {
  value: number;
  prefix?: string;
  className?: string;
  ariaLabel?: string;
}

/**
 * Gear-aware vertical numeric odometer (`tabular-nums`).
 * Renders plain static text on SSR, Gear 1 ("light"), and whenever
 * OS `prefers-reduced-motion: reduce` is active (even under developer override).
 */
export function RollingNumber({
  value,
  prefix = "",
  className = "",
  ariaLabel,
}: RollingNumberProps) {
  const { tier, reducedMotion } = useAdaptiveTierControl();
  const safeValue = Number.isFinite(value) ? value : 0;
  const formatted = `${prefix}${safeValue}`;

  const prevValueRef = useRef<number>(safeValue);
  const [motionState, setMotionState] = useState<{
    direction: "up" | "down" | null;
    tick: number;
  }>({ direction: null, tick: 0 });

  const allowMotion = tier !== "light" && !reducedMotion;

  useEffect(() => {
    const prev = prevValueRef.current;
    prevValueRef.current = safeValue;
    if (!allowMotion || prev === safeValue) {
      return;
    }
    const direction: "up" | "down" = safeValue > prev ? "up" : "down";
    const trigger = () => {
      setMotionState((cur) => ({ direction, tick: cur.tick + 1 }));
    };
    trigger();
  }, [safeValue, allowMotion]);

  if (!allowMotion || motionState.direction === null) {
    return (
      <span
        className={`inline-block tabular-nums ${className}`.trim()}
        aria-label={ariaLabel}
      >
        {formatted}
      </span>
    );
  }

  const animClass =
    motionState.direction === "up" ? "rolling-num-up" : "rolling-num-down";

  return (
    <span
      className={`inline-block overflow-hidden align-bottom tabular-nums ${className}`.trim()}
      aria-label={ariaLabel}
    >
      <span key={motionState.tick} className={`inline-block ${animClass}`}>
        {formatted}
      </span>
    </span>
  );
}
