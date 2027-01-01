"use client";

import { useEffect, useRef, useState } from "react";
import { useCart } from "@/lib/contexts";
import { ShoppingBag, ChevronRight } from "lucide-react";
import { RollingNumber } from "@/lib/components/common/RollingNumber";
import { computeCartDirectSavings } from "@/lib/storefront/culinaryMetadata";

export function FloatingCartButton() {
  const { items, itemCount, subTotal, totalSavings, openCartDrawer } = useCart();
  const prevCountRef = useRef(itemCount);
  const [popping, setPopping] = useState(false);

  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = itemCount;
    if (itemCount > prev) {
      setPopping(true);
      const timer = setTimeout(() => setPopping(false), 390);
      return () => clearTimeout(timer);
    }
  }, [itemCount]);

  if (itemCount === 0) return null;

  const safeItems = Array.isArray(items) ? items : [];
  const directSavings =
    typeof totalSavings === "number" && Number.isFinite(totalSavings)
      ? totalSavings
      : computeCartDirectSavings(safeItems);
  const itemLabel = itemCount === 1 ? "item" : "items";

  return (
    <button
      type="button"
      onClick={openCartDrawer}
      aria-label={`Open cart, ${itemCount} ${itemLabel}, subtotal ₹${subTotal}`}
      className={`fixed bottom-[calc(82px+env(safe-area-inset-bottom))] md:bottom-6 left-1/2 -translate-x-1/2 md:left-auto md:translate-x-0 md:right-6 z-40 max-w-[calc(100vw-24px)] min-h-[48px] px-3 sm:px-4 py-2 rounded-full overflow-hidden bg-[#181512] text-white border border-white/15 shadow-xl flex items-center gap-2 sm:gap-3 transition-transform hover:scale-[1.02] active:scale-[0.98] ${
        popping ? "floating-bag-pop" : ""
      }`}
    >
      <span className="inline-flex items-center gap-1.5 flex-shrink-0">
        <span
          className="inline-flex items-center justify-center w-7 h-7 rounded-full text-white"
          style={{ background: "var(--primary-fill)" }}
          aria-hidden="true"
        >
          <ShoppingBag className="w-3.5 h-3.5" />
        </span>
        <span className="text-xs sm:text-sm font-bold tabular-nums whitespace-nowrap">
          <span className="min-[380px]:hidden">{itemCount}</span>
          <span className="hidden min-[380px]:inline">
            {itemCount} {itemLabel}
          </span>
        </span>
      </span>

      {directSavings > 0 && (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#146C32] text-white whitespace-nowrap flex-shrink-0">
          <RollingNumber value={directSavings} prefix="Saved ₹" />
        </span>
      )}

      <span className="inline-flex items-center gap-0.5 pl-1 border-l border-white/15 font-bold text-sm tabular-nums whitespace-nowrap flex-shrink-0">
        <RollingNumber value={subTotal} prefix="₹" />
        <ChevronRight className="w-4 h-4 opacity-80" aria-hidden="true" />
      </span>
    </button>
  );
}
