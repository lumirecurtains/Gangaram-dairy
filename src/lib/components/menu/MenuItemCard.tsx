"use client";

import { memo, useState, useCallback, useEffect, useRef } from "react";
import { useCart } from "@/lib/contexts";
import { Plus, Minus } from "lucide-react";
import { DishCardShell, type DishCardVariant } from "./DishCardShell";
import {
  resolveItemMeasure,
  type PackingZone,
} from "@/lib/storefront/culinaryMetadata";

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
  cardStyle?: "video_minimal" | "standard";
  priority?: boolean;
  imageSizes?: string;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
  onInspect?: () => void;
}

export const MenuItemCard = memo(function MenuItemCard({
  itemId,
  name,
  description,
  ourPrice,
  aggregatorPrice,
  category,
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
  cardStyle = "standard",
  priority = false,
  imageSizes,
  orderingDisabled = false,
  onBlockedAdd,
  measureUnit,
  packingZone,
  onInspect,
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
        ...(category ? { category } : {}),
        ...(measureUnit !== undefined ? { measureUnit } : {}),
        ...(packingZone !== undefined ? { packingZone } : {}),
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
    category,
    baseCost,
    hotelProfit,
    imageUrl,
    veg,
    measureUnit,
    packingZone,
    merchantId,
    merchantName,
    addItem,
  ]);

  const measure = resolveItemMeasure({ name, measureUnit });
  const qtyLabel = qty > 0 ? measure.formatForQty(qty) : "";

  if (cardStyle === "video_minimal") {
    return (
      <DishCardShell
        id={`product-${itemId}`}
        name={name}
        ourPrice={ourPrice}
        imageUrl={imageUrl}
        veg={veg}
        isAvailable={isAvailable}
        isHighlighted={isHighlighted}
        metaLabel={category || null}
        inCartQtyLabel={qty > 0 ? qtyLabel : null}
        onInspect={onInspect}
        variant="minimal"
        priority={priority}
        imageSizes={imageSizes}
      />
    );
  }

  const actionSlot =
    qty === 0 || orderingDisabled ? (
      <button
        type="button"
        onClick={handleAdd}
        disabled={!isAvailable}
        className={`inline-flex items-center justify-center min-h-[44px] min-w-[44px] px-4 rounded-full text-xs sm:text-sm font-semibold bg-[#181512] dark:bg-[var(--primary-fill)] text-white transition-transform ${
          animating ? "animate-scale-bounce" : "hover:scale-105 active:scale-95"
        } disabled:opacity-40 disabled:cursor-not-allowed`}
        aria-label={
          orderingDisabled
            ? `Select delivery location to add ${name}`
            : `Add ${name} to cart`
        }
      >
        {!isAvailable ? "Unavailable" : "Add"}
      </button>
    ) : (
      <div
        className="inline-flex items-center gap-0.5 rounded-full border p-0.5"
        style={{
          background: "var(--surface)",
          borderColor: "var(--border)",
        }}
      >
        <button
          type="button"
          onClick={() => (qty === 1 ? removeItem(itemId) : updateQty(itemId, qty - 1))}
          className="min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center bg-[#181512] dark:bg-[var(--primary-fill)] text-white transition-transform hover:scale-105 active:scale-95"
          aria-label={`Decrease quantity of ${name}`}
        >
          <Minus className="w-4 h-4" aria-hidden="true" />
        </button>
        <span
          className="font-bold min-w-[28px] px-1.5 text-center text-xs sm:text-sm tabular-nums whitespace-nowrap animate-count-up"
          key={`${qty}-${qtyLabel}`}
        >
          {qtyLabel}
        </span>
        <button
          type="button"
          onClick={() => {
            if (!isAvailable) return;
            updateQty(itemId, qty + 1);
          }}
          disabled={!isAvailable}
          className="min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center bg-[#181512] dark:bg-[var(--primary-fill)] text-white transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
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
      onInspect={onInspect}
      variant={variant}
      priority={priority}
      imageSizes={imageSizes}
      actionSlot={actionSlot}
    />
  );
});
