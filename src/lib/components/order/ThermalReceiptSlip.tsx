"use client";

import { useState, useCallback, useEffect } from "react";
import { motion } from "framer-motion";
import { Check, IndianRupee, Scissors, Volume2, VolumeX, RotateCcw } from "lucide-react";
import { useAdaptiveTierControl } from "@/lib/hooks/useAdaptiveTier";
import {
  playReceiptPrintSound,
  playReceiptTearSound,
  readReceiptSoundMuted,
  writeReceiptSoundMuted,
} from "@/lib/audio/receiptAudio";

export interface ThermalReceiptItem {
  name: string;
  qty: number;
  ourPrice: number;
}

interface ThermalReceiptSlipProps {
  orderId: string;
  status: string;
  merchantName?: string;
  items: ThermalReceiptItem[];
  subTotal: number;
  deliveryFee: number;
  discount?: number;
  grandTotal: number;
  deliverySummary: string;
  createdAtMs?: number | null;
}

const POST_PAYMENT_STATUSES = new Set([
  "paid",
  "preparing",
  "ready",
  "out_for_delivery",
  "delivered",
]);

const BARCODE_WIDTHS = [2, 1, 3, 1, 2, 2, 1, 3, 1, 2, 1, 1, 3, 2, 1, 2, 1, 3, 1, 2, 2, 1];

export function isPostPaymentReceiptStatus(status: string): boolean {
  return POST_PAYMENT_STATUSES.has(status);
}

export function ThermalReceiptSlip({
  orderId,
  status,
  merchantName = "Gangaram",
  items,
  subTotal,
  deliveryFee,
  discount = 0,
  grandTotal,
  deliverySummary,
  createdAtMs,
}: ThermalReceiptSlipProps) {
  const { tier, reducedMotion } = useAdaptiveTierControl();
  const [torn, setTorn] = useState(false);
  const [pullProgress, setPullProgress] = useState(0);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    setMuted(readReceiptSoundMuted());
  }, []);

  const handleTearOff = useCallback(() => {
    setTorn(true);
    setPullProgress(0);
    try {
      if (!reducedMotion && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(14);
      }
    } catch {
      // Ignore blocked vibrate calls
    }
    if (tier !== "light") {
      playReceiptTearSound({ muted, reducedMotion });
    }
  }, [muted, reducedMotion, tier]);

  if (!isPostPaymentReceiptStatus(status)) {
    return null;
  }

  const isStudioPhysics = (tier === "cinema" || tier === "flagship") && !reducedMotion;
  const isSmooth2d = tier === "signature" && !reducedMotion;
  const shortCode = orderId.slice(-6).toUpperCase();

  const formattedDate =
    typeof createdAtMs === "number" && Number.isFinite(createdAtMs)
      ? new Date(createdAtMs).toLocaleString("en-IN", {
          day: "2-digit",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "Confirmed";

  const handleToggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    writeReceiptSoundMuted(nextMuted);
    if (!nextMuted && !reducedMotion && tier !== "light") {
      playReceiptPrintSound({ muted: false, reducedMotion });
    }
  };

  const handleRestore = () => {
    setTorn(false);
    setPullProgress(0);
    if (tier !== "light") {
      playReceiptPrintSound({ muted, reducedMotion });
    }
  };

  const paperContent = (
    <div
      className="relative overflow-hidden rounded-b-xl shadow-lg"
      style={{
        background: "#FFFDF8",
        color: "#1E1916",
        border: "1px solid #E4DBD0",
      }}
    >
      <div className="p-4 sm:p-5 space-y-3">
        {/* Store & Timestamp Header */}
        <div className="flex items-center justify-between gap-2 text-xs" style={{ color: "#5A5049" }}>
          <span className="font-semibold truncate">{merchantName}</span>
          <span className="tabular-nums flex-shrink-0">{formattedDate}</span>
        </div>

        {/* Big bold order token like hotel kitchen printer slip */}
        <div className="text-center py-2 border-y border-dashed" style={{ borderColor: "#D8CEC1" }}>
          <p className="text-xs uppercase tracking-widest font-semibold" style={{ color: "#5A5049" }}>
            Order Token
          </p>
          <p
            className="text-3xl sm:text-4xl font-black tracking-wider tabular-nums mt-0.5"
            style={{ color: "#1E1916" }}
          >
            #{shortCode}
          </p>
        </div>

        {/* Itemized thermal rows */}
        <div className="space-y-1.5">
          {items.map((item, idx) => (
            <div key={`${item.name}-${idx}`} className="flex justify-between gap-2 text-sm">
              <span className="min-w-0 truncate" style={{ color: "#1E1916" }}>
                {item.qty}× {item.name}
              </span>
              <span className="font-semibold tabular-nums flex-shrink-0" style={{ color: "#1E1916" }}>
                ₹{item.ourPrice * item.qty}
              </span>
            </div>
          ))}
        </div>

        {/* Sub-charges */}
        <div className="pt-2 border-t border-dashed space-y-1 text-xs" style={{ borderColor: "#D8CEC1", color: "#5A5049" }}>
          <div className="flex justify-between tabular-nums">
            <span>Item Total</span>
            <span>₹{subTotal}</span>
          </div>
          {discount > 0 && (
            <div className="flex justify-between font-semibold tabular-nums" style={{ color: "#146C32" }}>
              <span>Discount</span>
              <span>-₹{discount}</span>
            </div>
          )}
          <div className="flex justify-between tabular-nums">
            <span>Delivery Fee</span>
            <span>₹{deliveryFee}</span>
          </div>
          <div className="flex justify-between">
            <span>Taxes &amp; Charges</span>
            <span className="font-semibold" style={{ color: "#146C32" }}>
              Included
            </span>
          </div>
        </div>

        {/* Grand Total + PAID Badge */}
        <div
          className="pt-2.5 border-t border-dashed flex items-center justify-between gap-2"
          style={{ borderColor: "#D8CEC1" }}
        >
          <div>
            <p className="text-xs font-semibold" style={{ color: "#5A5049" }}>
              Total Paid
            </p>
            <p className="text-xl font-black flex items-center tabular-nums" style={{ color: "#1E1916" }}>
              <IndianRupee className="w-4 h-4" aria-hidden="true" />
              {grandTotal}
            </p>
          </div>
          <span
            className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider"
            style={{ background: "#E5F6EB", color: "#146C32", border: "1px solid #9AD9B0" }}
          >
            <Check className="w-3.5 h-3.5" aria-hidden="true" />
            Paid
          </span>
        </div>

        <p className="text-xs truncate pt-1" style={{ color: "#5A5049" }}>
          Delivering to: {deliverySummary}
        </p>

        {/* Visual Barcode */}
        <div
          className="pt-2 flex items-center justify-center gap-[3px] h-9"
          aria-hidden="true"
        >
          {BARCODE_WIDTHS.map((w, i) => (
            <span
              key={i}
              className="h-full inline-block rounded-[1px]"
              style={{ width: `${w}px`, background: "#1E1916", opacity: i % 3 === 0 ? 0.9 : 0.72 }}
            />
          ))}
        </div>
      </div>

      {/* Serrated bottom edge */}
      <div className="h-3 w-full receipt-paper-edge" aria-hidden="true" />
    </div>
  );

  return (
    <section
      aria-label="Order thermal receipt"
      className="rounded-2xl overflow-hidden shadow-md"
      style={{ background: "#181512", border: "1px solid rgba(255,255,255,0.12)" }}
    >
      {/* Top printer slot bar */}
      <div className="px-4 py-2.5 flex items-center justify-between gap-2 text-white">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-block w-2 h-2 rounded-full bg-[#22C55E]" aria-hidden="true" />
          <span className="text-xs font-semibold tracking-wide truncate">
            {torn ? "Receipt Collected" : "Payment Approved · Kitchen Slip"}
          </span>
        </div>
        {tier !== "light" && (
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? "Unmute receipt sound" : "Mute receipt sound"}
            className="inline-flex items-center gap-1 min-w-[44px] min-h-[44px] px-2.5 rounded-xl text-xs font-medium text-white/90 hover:bg-white/10"
          >
            {muted ? (
              <VolumeX className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Volume2 className="w-4 h-4" aria-hidden="true" />
            )}
            <span className="sr-only sm:not-sr-only">{muted ? "Muted" : "Sound"}</span>
          </button>
        )}
      </div>

      {/* Printer slot recess */}
      <div className="px-3 sm:px-5 pb-4">
        <div className="h-2 rounded-full bg-black/70 mb-0 mx-1" aria-hidden="true" />

        {torn ? (
          <div
            className="rounded-b-xl p-5 text-center space-y-3"
            style={{ background: "#FFFDF8", color: "#1E1916" }}
          >
            <div
              className="w-11 h-11 rounded-full mx-auto flex items-center justify-center"
              style={{ background: "#E5F6EB", color: "#146C32" }}
            >
              <Check className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <p className="font-bold text-sm" style={{ color: "#1E1916" }}>
                Slip #{shortCode} saved to your order
              </p>
              <p className="text-xs mt-0.5" style={{ color: "#5A5049" }}>
                Show token #{shortCode} if you contact support · Total ₹{grandTotal}
              </p>
            </div>
            <button
              type="button"
              onClick={handleRestore}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl text-xs font-bold"
              style={{ background: "#1E1916", color: "#FFFFFF" }}
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              View Receipt Again
            </button>
          </div>
        ) : isStudioPhysics ? (
          <>
            <motion.div
              drag="y"
              dragConstraints={{ top: 0, bottom: 92 }}
              dragElastic={{ top: 0, bottom: 0.18 }}
              dragSnapToOrigin
              initial={{ y: -26, opacity: 0.45 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ type: "spring", stiffness: 280, damping: 26 }}
              onDrag={(_, info) => {
                setPullProgress(Math.max(0, Math.min(1, info.offset.y / 60)));
              }}
              onDragEnd={(_, info) => {
                if (info.offset.y > 56) {
                  handleTearOff();
                } else {
                  setPullProgress(0);
                }
              }}
              className="cursor-grab active:cursor-grabbing touch-pan-x"
            >
              {paperContent}
            </motion.div>

            <div className="mt-3 flex flex-col items-center gap-2">
              <p className="text-xs text-white/80">
                {pullProgress > 0.72 ? "Release to tear off receipt" : "Pull receipt down or tap below"}
              </p>
              <button
                type="button"
                onClick={handleTearOff}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2 rounded-full font-bold text-xs bg-white text-[#181512] shadow-md transition-transform active:scale-95"
              >
                <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                Tear off receipt
              </button>
            </div>
          </>
        ) : (
          <div className={isSmooth2d ? "receipt-feed-in" : ""}>
            {paperContent}
            {tier !== "light" && (
              <div className="mt-3 flex justify-center">
                <button
                  type="button"
                  onClick={handleTearOff}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2 rounded-full font-bold text-xs bg-white text-[#181512] shadow-md"
                >
                  <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                  Tear off receipt
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
