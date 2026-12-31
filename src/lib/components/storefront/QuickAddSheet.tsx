"use client";

// ============================================================
// GEAR 1 ("light") INSTANT 0-MS QUICK-ADD SHEET
// Inline lightweight sheet rendered ONLY when activeAdaptiveTier === "light"
// (2G / 3G / Save-Data / <= 2GB RAM / prefers-reduced-motion / low battery).
// Zero lazy chunk download, zero backdrop-blur, zero heavy keyframes —
// keeps home cards 100% video_1.mp4 clean with ZERO "+" button clutter!
// ============================================================

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { useCart } from "@/lib/contexts";
import type { CartItem } from "@/lib/contexts/CartContext";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { VegIndicator } from "@/lib/components/menu/DishCardShell";
import {
  formatDisplayNameWithMeasure,
  getPackingModeMeta,
  resolveCartPackingMode,
  resolveItemMeasure,
  type PackingZone,
} from "@/lib/storefront/culinaryMetadata";
import { buildPackStepOptions } from "@/lib/storefront/plateComposerHelpers";
import type { PlateSealConfirmPayload } from "@/lib/components/storefront/PlateStudioComposer";

export interface QuickAddSheetItem {
  id: string;
  name: string;
  description?: string;
  ourPrice: number;
  aggregatorPrice?: number | null;
  category?: string;
  imageUrl?: string;
  veg?: boolean;
  isAvailable?: boolean;
  baseCost?: number;
  hotelProfit?: number;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
}

export interface QuickAddSheetProps {
  item: QuickAddSheetItem;
  merchantId: string;
  merchantName: string;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
  onClose: () => void;
  onConfirmAdded: (payload: PlateSealConfirmPayload) => void;
}

export function QuickAddSheet({
  item,
  merchantId,
  merchantName,
  orderingDisabled = false,
  onBlockedAdd,
  onClose,
  onConfirmAdded,
}: QuickAddSheetProps) {
  const { addItems, merchantId: cartMerchantId, items: cartItems } = useCart();
  const [selectedQty, setSelectedQty] = useState(1);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, true);

  const measure = useMemo(
    () => resolveItemMeasure({ name: item.name, measureUnit: item.measureUnit }),
    [item.name, item.measureUnit]
  );

  const packSteps = useMemo(
    () =>
      buildPackStepOptions({
        name: item.name,
        ourPrice: item.ourPrice,
        measureUnit: item.measureUnit,
      }),
    [item.measureUnit, item.name, item.ourPrice]
  );

  const { cleanName } = useMemo(
    () => formatDisplayNameWithMeasure(item.name, measure, selectedQty),
    [item.name, measure, selectedQty]
  );

  const totalPrice = Math.round(item.ourPrice * selectedQty * 100) / 100;
  const directSavings =
    typeof item.aggregatorPrice === "number" && item.aggregatorPrice > item.ourPrice
      ? Math.round((item.aggregatorPrice - item.ourPrice) * selectedQty)
      : 0;

  const packingMode = useMemo(
    () =>
      resolveCartPackingMode([
        {
          name: item.name,
          category: item.category,
          packingZone: item.packingZone,
        },
      ]),
    [item.category, item.name, item.packingZone]
  );
  const packingMeta = useMemo(() => getPackingModeMeta(packingMode), [packingMode]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
        document.body.style.overflow = prevOverflow === "hidden" ? "" : prevOverflow;
      }
    };
  }, [onClose]);

  const isCrossBranchCart =
    Boolean(cartMerchantId) && cartItems.length > 0 && cartMerchantId !== merchantId;

  const handleConfirm = () => {
    if (item.isAvailable === false) return;
    if (orderingDisabled) {
      onClose();
      onBlockedAdd?.();
      return;
    }

    const cartEntry: CartItem = {
      itemId: item.id,
      name: item.name,
      ourPrice: item.ourPrice,
      aggregatorPrice:
        typeof item.aggregatorPrice === "number" ? item.aggregatorPrice : null,
      baseCost:
        typeof item.baseCost === "number" && Number.isFinite(item.baseCost)
          ? item.baseCost
          : 0,
      hotelProfit:
        typeof item.hotelProfit === "number" && Number.isFinite(item.hotelProfit)
          ? item.hotelProfit
          : 0,
      qty: selectedQty,
      imageUrl: item.imageUrl || "",
      veg: item.veg !== false,
      ...(item.category ? { category: item.category } : {}),
      ...(item.measureUnit !== undefined ? { measureUnit: item.measureUnit } : {}),
      ...(item.packingZone !== undefined ? { packingZone: item.packingZone } : {}),
    };

    addItems([cartEntry], merchantId, merchantName, "single_item");

    if (!isCrossBranchCart) {
      onConfirmAdded({
        heroName: cleanName,
        extraCount: 0,
        modeLabel: packingMeta.shortLabel,
      });
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Quick add ${cleanName}`}
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 pb-[max(20px,env(safe-area-inset-bottom))] space-y-4 shadow-2xl border"
        style={{
          background: "var(--surface)",
          borderColor: "var(--border)",
          color: "var(--text)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start gap-3">
          <div
            className="relative w-16 h-16 rounded-2xl overflow-hidden flex-shrink-0 border"
            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
          >
            <SafeFoodImage
              src={item.imageUrl}
              alt={cleanName}
              sizes="64px"
              fallbackVariant={item.veg === false ? "non_veg" : "veg"}
              className="object-cover"
            />
          </div>

          <div className="flex-1 min-w-0 pt-0.5">
            <div className="flex items-center gap-1.5">
              <VegIndicator veg={item.veg !== false} />
              {item.category && (
                <span
                  className="text-xs font-medium truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {item.category}
                </span>
              )}
            </div>
            <h2 className="text-lg font-bold leading-snug mt-0.5 truncate">
              {cleanName}
            </h2>
            {item.description && (
              <p
                className="text-xs line-clamp-2 mt-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                {item.description}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick add"
            className="inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] -mt-1 -mr-1 rounded-full"
            style={{ color: "var(--text)" }}
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Single-Measure Pack / Qty Selector */}
        <div className="space-y-2">
          <p
            className="text-xs font-semibold uppercase tracking-wide"
            style={{ color: "var(--text-secondary)" }}
          >
            Choose {measure.kind === "weight_g" ? "pack" : "quantity"}
          </p>
          <div className="grid grid-cols-4 gap-2">
            {packSteps.map((step) => {
              const selected = step.qty === selectedQty;
              return (
                <button
                  key={step.qty}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setSelectedQty(step.qty)}
                  className={`min-h-[48px] px-2 py-2 rounded-2xl border flex flex-col items-center justify-center ${
                    selected
                      ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white border-[#181512] dark:border-[var(--primary-fill)]"
                      : ""
                  }`}
                  style={
                    !selected
                      ? {
                          background: "var(--bg)",
                          borderColor: "var(--border)",
                          color: "var(--text)",
                        }
                      : undefined
                  }
                >
                  <span className="text-xs font-bold tabular-nums leading-tight">
                    {step.label}
                  </span>
                  <span
                    className={`text-[11px] tabular-nums ${
                      selected ? "text-white/85" : ""
                    }`}
                    style={!selected ? { color: "var(--text-secondary)" } : undefined}
                  >
                    ₹{step.totalPrice}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {directSavings > 0 && (
          <p
            className="text-center text-xs font-semibold tabular-nums"
            style={{ color: "var(--accent)" }}
          >
            Direct savings ₹{directSavings}
          </p>
        )}

        {/* Solid Obsidian Pill CTA */}
        <button
          type="button"
          disabled={item.isAvailable === false}
          onClick={handleConfirm}
          className="w-full min-h-[52px] px-5 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-45"
        >
          <span>
            {item.isAvailable === false
              ? "Currently Unavailable"
              : orderingDisabled
                ? "Select Location to Order"
                : "Add to cart"}
          </span>
          {!orderingDisabled && item.isAvailable !== false && (
            <span className="text-white/90 tabular-nums">₹{totalPrice}</span>
          )}
        </button>
      </div>
    </div>
  );
}
