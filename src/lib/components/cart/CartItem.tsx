"use client";

import { memo, useState, useCallback, useEffect, useRef } from "react";
import { useCart } from "@/lib/contexts";
import { Minus, Plus, Trash2, IndianRupee } from "lucide-react";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { RollingNumber } from "@/lib/components/common/RollingNumber";
import {
  formatDisplayNameWithMeasure,
  resolveItemMeasure,
} from "@/lib/storefront/culinaryMetadata";

interface CartItemProps {
  itemId: string;
  name: string;
  ourPrice: number;
  qty: number;
  veg?: boolean;
  imageUrl?: string;
  measureUnit?: string | null;
}

export const CartItemRow = memo(function CartItemRow({
  itemId,
  name,
  ourPrice,
  qty,
  veg,
  imageUrl,
  measureUnit,
}: CartItemProps) {
  const { updateQty, removeItem } = useCart();
  const [animatingId, setAnimatingId] = useState<string | null>(null);
  const animTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (animTimerRef.current !== null) {
        clearTimeout(animTimerRef.current);
      }
    };
  }, []);

  const triggerAnimation = useCallback((tag: string) => {
    setAnimatingId(tag);
    if (animTimerRef.current !== null) {
      clearTimeout(animTimerRef.current);
    }
    animTimerRef.current = setTimeout(() => {
      setAnimatingId(null);
      animTimerRef.current = null;
    }, 300);
  }, []);

  const handleDecrement = useCallback(() => {
    if (qty === 1) {
      removeItem(itemId);
    } else {
      triggerAnimation("dec");
      updateQty(itemId, qty - 1);
    }
  }, [itemId, qty, removeItem, triggerAnimation, updateQty]);

  const handleIncrement = useCallback(() => {
    triggerAnimation("inc");
    updateQty(itemId, qty + 1);
  }, [itemId, qty, triggerAnimation, updateQty]);

  const fallbackVariant =
    veg === true ? "veg" : veg === false ? "non_veg" : "neutral";

  const measure = resolveItemMeasure({ name, measureUnit });
  const { cleanName, measureLabel } = formatDisplayNameWithMeasure(
    name,
    measure,
    qty
  );

  return (
    <div
      className="flex items-center gap-3 py-3 animate-fade-in"
      style={{ borderBottom: "1px solid var(--border)" }}
      role="listitem"
    >
      {/* Image — strictly contained inside 56x56px */}
      <div
        className="relative w-14 h-14 rounded-xl flex-shrink-0 overflow-hidden"
        style={{ background: "var(--bg)" }}
      >
        <SafeFoodImage
          src={imageUrl}
          alt={cleanName}
          sizes="56px"
          fallbackVariant={fallbackVariant}
          className="object-cover"
        />
      </div>

      {/* Details */}
      <div className="flex-1 min-w-0">
        <h4 className="font-medium text-sm truncate">{cleanName}</h4>
        <p className="flex items-center text-sm font-semibold mt-0.5 tabular-nums">
          <IndianRupee className="w-3.5 h-3.5" aria-hidden="true" />
          {ourPrice}
        </p>
      </div>

      {/* Quantity Controls (Single-Measure Rule) */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={handleDecrement}
          className={`min-w-[44px] min-h-[44px] w-11 h-11 rounded-lg flex items-center justify-center text-white transition-all hover:scale-110 active:scale-95 ${
            animatingId === "dec" ? "animate-scale-bounce" : ""
          }`}
          style={{ background: "var(--primary-fill)" }}
          aria-label={`Remove one ${name}`}
        >
          {qty === 1 ? (
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <Minus className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
        <span
          className="font-bold min-w-[36px] px-1 text-center text-xs sm:text-sm tabular-nums whitespace-nowrap animate-count-up"
          key={`${itemId}-${qty}-${measureLabel}`}
        >
          {measureLabel}
        </span>
        <button
          type="button"
          onClick={handleIncrement}
          className={`min-w-[44px] min-h-[44px] w-11 h-11 rounded-lg flex items-center justify-center text-white transition-all hover:scale-110 active:scale-95 ${
            animatingId === "inc" ? "animate-scale-bounce" : ""
          }`}
          style={{ background: "var(--primary-fill)" }}
          aria-label={`Add one more ${name}`}
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Total */}
      <div className="text-right min-w-[60px]">
        <p className="font-bold text-sm tabular-nums">
          <IndianRupee className="w-3 h-3 inline" aria-hidden="true" />
          <RollingNumber value={ourPrice * qty} />
        </p>
      </div>
    </div>
  );
});
