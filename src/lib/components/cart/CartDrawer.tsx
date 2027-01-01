"use client";

import { useEffect, useRef } from "react";
import { useCart } from "@/lib/contexts";
import { ShoppingBag, X, ArrowRight } from "lucide-react";
import Link from "next/link";
import { CartItemRow } from "./CartItem";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import { RollingNumber } from "@/lib/components/common/RollingNumber";
import { computeCartDirectSavings } from "@/lib/storefront/culinaryMetadata";

interface CartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CartDrawer({ isOpen, onClose }: CartDrawerProps) {
  const { items, merchantName, subTotal, totalSavings, clearCart } = useCart();
  const drawerRef = useRef<HTMLDivElement>(null);
  useFocusTrap(drawerRef, isOpen);

  useEffect(() => {
    if (isOpen) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") onClose();
      };
      document.addEventListener("keydown", handleKeyDown);
      return () => {
        if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
          document.body.style.overflow = prevOverflow === "hidden" ? "" : prevOverflow;
        }
        document.removeEventListener("keydown", handleKeyDown);
      };
    }
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const safeItems = Array.isArray(items) ? items : [];
  const directSavings =
    typeof totalSavings === "number" && Number.isFinite(totalSavings)
      ? totalSavings
      : computeCartDirectSavings(safeItems);

  return (
    <div className="fixed inset-0 z-[60] flex justify-end overflow-hidden">
      <div
        className="absolute inset-0 cart-drawer-backdrop transition-opacity"
        onClick={onClose}
      />
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cart-title"
        className="relative w-full max-w-md h-full flex flex-col cart-drawer-shell shadow-2xl"
        style={{ background: "var(--surface)" }}
      >
        {/* Pinned Header (solid surface prevents iOS Safari nested-transform backdrop glitch) */}
        <div
          className="flex-shrink-0 flex items-center justify-between px-4 py-3 border-b"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-8 h-8 rounded-full flex items-center justify-center text-white flex-shrink-0"
              style={{ background: "var(--primary-fill)" }}
              aria-hidden="true"
            >
              <ShoppingBag className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 id="cart-title" className="font-bold text-base heading-tight">
                Your Bag ({safeItems.length})
              </h2>
              {merchantName && (
                <p className="text-xs truncate" style={{ color: "var(--text-secondary)" }}>
                  {merchantName}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {safeItems.length > 0 && (
              <button
                type="button"
                onClick={clearCart}
                className="inline-flex items-center justify-center min-h-[44px] text-xs font-semibold px-3 rounded-xl hover:opacity-80"
                style={{ color: "var(--error)" }}
                aria-label="Clear cart"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close cart"
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full hover:opacity-80"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable Items Area (fills vertical space cleanly) */}
        <div className="flex-1 overflow-y-auto px-4 py-2">
          {safeItems.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-12">
              <div
                className="w-16 h-16 rounded-full flex items-center justify-center mb-3"
                style={{ background: "var(--bg)" }}
              >
                <ShoppingBag
                  className="w-7 h-7 opacity-40"
                  style={{ color: "var(--text-secondary)" }}
                  aria-hidden="true"
                />
              </div>
              <p className="font-semibold text-base">Your bag is empty</p>
              <p className="text-sm mt-1 max-w-[220px]" style={{ color: "var(--text-secondary)" }}>
                Add fresh sweets or hot dishes from the menu to get started.
              </p>
            </div>
          ) : (
            <div role="list" className="divide-y" style={{ borderColor: "var(--border)" }}>
              {safeItems.map((item, idx) => (
                <CartItemRow key={item.itemId} {...item} index={idx} />
              ))}
            </div>
          )}
        </div>

        {/* Pinned Bottom Checkout Dock (always anchored at bottom) */}
        {safeItems.length > 0 && (
          <div
            className="flex-shrink-0 p-4 border-t space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            {directSavings > 0 && (
              <div className="flex items-center justify-between text-xs px-3 py-1.5 rounded-xl bg-[#146C32] text-white font-semibold">
                <span>Direct order savings</span>
                <span>
                  <RollingNumber value={directSavings} prefix="₹" /> saved
                </span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium" style={{ color: "var(--text-secondary)" }}>
                Subtotal
              </span>
              <span className="font-extrabold text-xl tabular-nums">
                <RollingNumber value={subTotal} prefix="₹" />
              </span>
            </div>
            <Link
              href="/checkout"
              onClick={onClose}
              className="inline-flex items-center justify-center gap-2 w-full min-h-[48px] text-center py-3 rounded-full text-white font-semibold text-sm transition-transform hover:scale-[1.015] active:scale-[0.98] shadow-md"
              style={{ background: "var(--primary-fill)" }}
            >
              <span>Proceed to Checkout</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
