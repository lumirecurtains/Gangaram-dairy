"use client";

import { memo, useState, useCallback, useEffect, useRef } from "react";
import { useCart } from "@/lib/contexts";
import { Minus, Plus, Trash2, IndianRupee } from "lucide-react";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";

interface CartItemProps {
  itemId: string;
  name: string;
  ourPrice: number;
  qty: number;
  veg?: boolean;
  imageUrl?: string;
  index?: number;
}

export const CartItemRow = memo(function CartItemRow({
  itemId,
  name,
  ourPrice,
  qty,
  veg,
  imageUrl,
  index = 0,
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

  return (
    <div
      className="cart-item-3d-enter flex items-center gap-3 py-3"
      style={{
        borderColor: "var(--border)",
        animationDelay: `${Math.min(index, 6) * 35}ms`,
      }}
      role="listitem"
    >
      {/* Image — strictly contained inside 56x56px porcelain frame */}
      <div
        className="relative w-14 h-14 rounded-2xl flex-shrink-0 overflow-hidden border"
        style={{ background: "var(--bg)", borderColor: "var(--border)" }}
      >
        <SafeFoodImage
          src={imageUrl}
          alt={name}
          sizes="56px"
          fallbackVariant={fallbackVariant}
          className="object-cover"
        />
      </div>

      {/* Details — generous readable title without aggressive truncation */}
      <div className="flex-1 min-w-0">
        <h4 className="font-semibold text-sm leading-snug line-clamp-2">{name}</h4>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-xs tabular-nums">
          <span className="font-bold" style={{ color: "var(--text)" }}>
            <IndianRupee className="w-3 h-3 inline" aria-hidden="true" />
            {ourPrice * qty}
          </span>
          {qty > 1 && (
            <span style={{ color: "var(--text-secondary)" }}>
              (₹{ourPrice} each)
            </span>
          )}
        </div>
      </div>

      {/* Sleek Pill Stepper (preserves 44x44px hit targets without bulky solid orange blocks) */}
      <div
        className="inline-flex items-center rounded-full border flex-shrink-0 overflow-hidden"
        style={{ background: "var(--bg)", borderColor: "var(--border)" }}
      >
        <button
          type="button"
          onClick={handleDecrement}
          className={`min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center transition-transform hover:opacity-80 active:scale-90 ${
            animatingId === "dec" ? "animate-scale-bounce" : ""
          }`}
          style={{ color: qty === 1 ? "var(--error)" : "var(--text)" }}
          aria-label={`Remove one ${name}`}
        >
          {qty === 1 ? (
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Minus className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
        <span
          className="font-bold min-w-[20px] text-center text-sm tabular-nums animate-count-up"
          key={`${itemId}-${qty}`}
        >
          {qty}
        </span>
        <button
          type="button"
          onClick={handleIncrement}
          className={`min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center transition-transform hover:opacity-80 active:scale-90 ${
            animatingId === "inc" ? "animate-scale-bounce" : ""
          }`}
          style={{ color: "var(--primary)" }}
          aria-label={`Add one more ${name}`}
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});
