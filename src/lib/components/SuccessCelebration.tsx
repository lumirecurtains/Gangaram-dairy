"use client";

import React, { useEffect, useState } from "react";
import { useAdaptiveTierControl } from "@/lib/hooks/useAdaptiveTier";

const CONFETTI_SPECS = [
  { left: 6, top: 8, color: "var(--primary)", delay: 0.05, duration: 1.7 },
  { left: 14, top: 18, color: "var(--accent)", delay: 0.2, duration: 2.0 },
  { left: 22, top: 6, color: "var(--warning)", delay: 0.1, duration: 1.6 },
  { left: 31, top: 22, color: "#ff6b6b", delay: 0.35, duration: 2.1 },
  { left: 40, top: 11, color: "#48dbfb", delay: 0.15, duration: 1.85 },
  { left: 49, top: 4, color: "var(--primary)", delay: 0.4, duration: 1.9 },
  { left: 58, top: 16, color: "var(--accent)", delay: 0.08, duration: 1.75 },
  { left: 67, top: 9, color: "var(--warning)", delay: 0.28, duration: 2.15 },
  { left: 76, top: 20, color: "#ff6b6b", delay: 0.12, duration: 1.65 },
  { left: 84, top: 7, color: "#48dbfb", delay: 0.32, duration: 1.95 },
  { left: 91, top: 14, color: "var(--primary)", delay: 0.18, duration: 2.05 },
  { left: 18, top: 25, color: "var(--accent)", delay: 0.26, duration: 1.8 },
  { left: 54, top: 24, color: "var(--warning)", delay: 0.42, duration: 1.9 },
  { left: 72, top: 3, color: "#48dbfb", delay: 0.06, duration: 2.2 },
];

export function SuccessCelebration() {
  const { tier, reducedMotion } = useAdaptiveTierControl();
  const [show, setShow] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => setShow(false), 2500);
    return () => clearTimeout(timer);
  }, []);

  if (!show || reducedMotion || tier === "light") return null;

  return (
    <div className="fixed inset-0 pointer-events-none z-50 overflow-hidden" aria-hidden="true">
      {CONFETTI_SPECS.map((spec, i) => (
        <div
          key={i}
          className="confetti-particle"
          style={{
            left: `${spec.left}%`,
            top: `${spec.top}%`,
            background: spec.color,
            animationDelay: `${spec.delay}s`,
            animationDuration: `${spec.duration}s`,
          }}
        />
      ))}
    </div>
  );
}
