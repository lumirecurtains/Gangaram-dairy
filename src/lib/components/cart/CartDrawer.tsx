"use client";

import { useEffect, useRef } from "react";
import { useCart } from "@/lib/contexts";
import { ShoppingCart, X, IndianRupee } from "lucide-react";
import Link from "next/link";
import { CartItemRow } from "./CartItem";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";

interface CartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CartDrawer({ isOpen, onClose }: CartDrawerProps) {
  const { items, merchantName, subTotal, clearCart } = useCart();
  const drawerRef = useRef<HTMLDivElement>(null);
  useFocusTrap(drawerRef, isOpen);

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") onClose();
      };
      document.addEventListener("keydown", handleKeyDown);
      return () => { 
        document.body.style.overflow = ""; 
        document.removeEventListener("keydown", handleKeyDown);
      };
    }
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[60] flex justify-end">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cart-title"
        className="relative w-full max-w-sm h-full overflow-y-auto animate-slide-in"
        style={{ background: "var(--surface)" }}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between p-4 glass">
          <div className="flex items-center gap-2">
            <ShoppingCart className="w-5 h-5" />
            <h2 id="cart-title" className="font-bold">Cart ({items.length})</h2>
          </div>
          <div className="flex items-center gap-2">
            {items.length > 0 && (
              <button
                type="button"
                onClick={clearCart}
                className="inline-flex items-center justify-center min-h-[44px] text-xs font-medium px-3 rounded-lg"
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
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Items */}
        <div className="px-4">
          {merchantName && (
            <p className="text-sm font-medium py-3" style={{ color: "var(--text-secondary)" }}>
              From: <span className="font-semibold" style={{ color: "var(--text)" }}>{merchantName}</span>
            </p>
          )}

          {items.length === 0 ? (
            <div className="text-center py-16">
              <ShoppingCart className="w-12 h-12 mx-auto mb-3 opacity-30" style={{ color: "var(--text-secondary)" }} />
              <p className="font-medium">Your cart is empty</p>
              <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>Add items from a restaurant</p>
            </div>
          ) : (
            <div role="list">
              {items.map((item) => (
                <CartItemRow key={item.itemId} {...item} />
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        {items.length > 0 && (
          <div className="sticky bottom-0 p-4 glass border-t" style={{ borderColor: "var(--border)" }}>
            <div className="flex items-center justify-between mb-4">
              <span className="font-semibold">Subtotal</span>
              <span className="font-bold text-lg flex items-center">
                <IndianRupee className="w-4 h-4" />{subTotal}
              </span>
            </div>
            <Link
              href="/checkout"
              onClick={onClose}
              className="inline-flex items-center justify-center w-full min-h-[44px] text-center py-3.5 rounded-xl text-white font-semibold transition-all hover:scale-[1.02]"
              style={{ background: "var(--primary-fill)" }}
            >
              Proceed to Checkout
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
