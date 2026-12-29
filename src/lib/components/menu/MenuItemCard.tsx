"use client";

import { memo, useState, useCallback, useEffect, useRef } from "react";
import { useCart } from "@/lib/contexts";
import { Plus, Minus } from "lucide-react";
import { DishCardShell, type DishCardVariant } from "./DishCardShell";

export interface MenuItemCardProps {
  itemId: string;
  name: string;
  description: string;
  ourPrice: number;
  aggregatorPrice: number | null;
  category: string;
  imageUrl: string;
  veg: boolean;
  merchantId: string;
  merchantName: string;
  baseCost?: number;
  hotelProfit?: number;
  isAvailable?: boolean;
  isHighlighted?: boolean;
  badgeLabel?: string | null;
  variant?: DishCardVariant;
  priority?: boolean;
  imageSizes?: string;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
}

export const MenuItemCard = memo(function MenuItemCard({
  itemId,
  name,
  description,
  ourPrice,
  aggregatorPrice,
  imageUrl,
  veg,
  merchantId,
  merchantName,
  baseCost,
  hotelProfit,
  isAvailable = true,
  isHighlighted = false,
  badgeLabel = null,
  variant = "compact",
  priority = false,
  imageSizes,
  orderingDisabled = false,
  onBlockedAdd,
}: MenuItemCardProps) {
  const { items, addItem, removeItem, updateQty } = useCart();
  const cartItem = items.find((i) => i.itemId === itemId);
  const qty = cartItem?.qty || 0;
  const [animating, setAnimating] = useState(false);
  const animationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (animationTimerRef.current !== null) {
        clearTimeout(animationTimerRef.current);
      }
    };
  }, []);

  const handleAdd = useCallback(() => {
    if (!isAvailable) return;
    if (orderingDisabled) {
      onBlockedAdd?.();
      return;
    }
    setAnimating(true);
    const safeBaseCost =
      typeof baseCost === "number" && Number.isFinite(baseCost) ? baseCost : 0;
    const safeHotelProfit =
      typeof hotelProfit === "number" && Number.isFinite(hotelProfit)
        ? hotelProfit
        : 0;
    addItem(
      {
        itemId,
        name,
        ourPrice,
        aggregatorPrice,
        baseCost: safeBaseCost,
        hotelProfit: safeHotelProfit,
        qty: 1,
        imageUrl,
        veg,
      },
      merchantId,
      merchantName
    );
    if (animationTimerRef.current !== null) {
      clearTimeout(animationTimerRef.current);
    }
    animationTimerRef.current = setTimeout(() => {
      setAnimating(false);
      animationTimerRef.current = null;
    }, 350);
  }, [
    isAvailable,
    orderingDisabled,
    onBlockedAdd,
    itemId,
    name,
    ourPrice,
    aggregatorPrice,
    baseCost,
    hotelProfit,
    imageUrl,
    veg,
    merchantId,
    merchantName,
    addItem,
  ]);

  const actionSlot =
    qty === 0 || orderingDisabled ? (
      <button
        type="button"
        onClick={handleAdd}
        disabled={!isAvailable}
        className={`inline-flex items-center justify-center min-h-[44px] px-5 rounded-xl text-sm font-semibold text-white transition-transform ${
          animating ? "animate-scale-bounce" : "hover:scale-105"
        } disabled:opacity-40 disabled:cursor-not-allowed`}
        style={{ background: "var(--primary-fill)" }}
        aria-label={
          orderingDisabled
            ? `Select delivery location to add ${name}`
            : `Add ${name} to cart`
        }
      >
        {!isAvailable ? "Unavailable" : "Add"}
      </button>
    ) : (
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => (qty === 1 ? removeItem(itemId) : updateQty(itemId, qty - 1))}
          className="min-w-[44px] min-h-[44px] w-11 h-11 rounded-xl flex items-center justify-center text-white transition-transform hover:scale-105 active:scale-95"
          style={{ background: "var(--primary-fill)" }}
          aria-label={`Decrease quantity of ${name}`}
        >
          <Minus className="w-4 h-4" aria-hidden="true" />
        </button>
        <span className="font-bold w-6 text-center tabular-nums animate-count-up" key={qty}>
          {qty}
        </span>
        <button
          type="button"
          onClick={() => {
            if (!isAvailable) return;
            updateQty(itemId, qty + 1);
          }}
          disabled={!isAvailable}
          className="min-w-[44px] min-h-[44px] w-11 h-11 rounded-xl flex items-center justify-center text-white transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
          style={{ background: "var(--primary-fill)" }}
          aria-label={`Increase quantity of ${name}`}
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    );

  return (
    <DishCardShell
      id={`product-${itemId}`}
      name={name}
      description={description}
      ourPrice={ourPrice}
      aggregatorPrice={aggregatorPrice}
      imageUrl={imageUrl}
      veg={veg}
      isAvailable={isAvailable}
      isHighlighted={isHighlighted}
      badgeLabel={badgeLabel}
      variant={variant}
      priority={priority}
      imageSizes={imageSizes}
      actionSlot={actionSlot}
    />
  );
});
