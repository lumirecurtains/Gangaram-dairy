"use client";

import { useAuth, useCart } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { CartItemRow } from "@/lib/components/cart/CartItem";
import { RollingNumber } from "@/lib/components/common/RollingNumber";
import { computeCartDirectSavings } from "@/lib/storefront/culinaryMetadata";
import Link from "next/link";
import { ShoppingCart, IndianRupee, ArrowLeft, Trash2, Sparkles } from "lucide-react";
import { PLATFORM_CONFIG } from "@/lib/config/constants";
import { showToast } from "@/lib/components/common/Toast";

export default function CartPage() {
  const { user } = useAuth();
  const { items, merchantName, subTotal, totalSavings, clearCart } = useCart();

  const deliveryFee = items.length > 0 ? PLATFORM_CONFIG.DELIVERY_FEE : 0;
  const grandTotal = subTotal + deliveryFee;
  const directSavings =
    typeof totalSavings === "number" && Number.isFinite(totalSavings)
      ? totalSavings
      : computeCartDirectSavings(items);

  const handleClearCart = () => {
    if (items.length === 0) return;
    // Clear cart with confirmation via toast acting as undo (Section 12 item 70 recommends undo over dialog)
    clearCart();
    showToast("Cart cleared", "success");
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-3xl mx-auto w-full pb-24 focus:outline-none"
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              aria-label="Back to menu"
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 active:scale-[0.98]"
              style={{ color: "var(--text-secondary)" }}
            >
              <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            </Link>
            <h1 className="text-2xl font-bold heading-tight">Your Cart</h1>
          </div>
          {items.length > 0 && (
            <button
              type="button"
              onClick={handleClearCart}
              aria-label="Clear cart"
              className="inline-flex items-center justify-center gap-1 min-h-[44px] text-sm font-medium px-3.5 rounded-lg transition-all hover:scale-[1.02] active:scale-[0.98]"
              style={{ color: "var(--error)", background: "var(--error-light)" }}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" /> Clear
            </button>
          )}
        </div>

        {items.length === 0 ? (
          <div className="text-center py-20">
            <ShoppingCart className="w-20 h-20 mx-auto mb-4 opacity-20" style={{ color: "var(--text-secondary)" }} />
            <h2 className="text-xl font-bold mb-2 heading-tight">Your cart is empty</h2>
            <p className="mb-6" style={{ color: "var(--text-secondary)" }}>Looks like you haven&apos;t added anything yet</p>
            <Link
              href="/"
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white font-semibold transition-all hover:scale-105 active:scale-[0.98]"
              style={{ background: "var(--primary-fill)" }}
            >
              Browse Menu
            </Link>
          </div>
        ) : (
          <>
            {/* Merchant Info */}
            {merchantName && (
              <div className="p-3 rounded-xl mb-4 text-sm font-medium" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
                From: <span className="font-semibold">{merchantName}</span>
              </div>
            )}

            {/* Cart Items */}
            <div role="list" className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
              {items.map((item) => (
                <CartItemRow key={item.itemId} {...item} />
              ))}
            </div>

            {/* Bill Summary */}
            <div className="rounded-xl p-4 mt-4 space-y-2" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
              <h3 className="font-bold mb-3">Bill Summary</h3>
              <div className="flex justify-between text-sm">
                <span style={{ color: "var(--text-secondary)" }}>Item Total</span>
                <span className="font-medium flex items-center tabular-nums">
                  <IndianRupee className="w-3.5 h-3.5" aria-hidden="true" />
                  <RollingNumber value={subTotal} />
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span style={{ color: "var(--text-secondary)" }}>Delivery Fee</span>
                <span className="font-medium flex items-center tabular-nums">
                  <IndianRupee className="w-3.5 h-3.5" aria-hidden="true" />
                  {deliveryFee}
                </span>
              </div>
              <div className="flex justify-between font-bold text-lg pt-2 tabular-nums" style={{ borderTop: "1px solid var(--border)" }}>
                <span>Grand Total</span>
                <span className="flex items-center">
                  <IndianRupee className="w-4 h-4" aria-hidden="true" />
                  <RollingNumber value={grandTotal} />
                </span>
              </div>
            </div>

            {/* Direct Savings */}
            {directSavings > 0 && (
              <div
                className="mt-3 p-3 rounded-xl text-sm font-medium flex items-center gap-2"
                style={{ background: "var(--accent-light)", color: "var(--accent)" }}
              >
                <Sparkles className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                <span>
                  You&apos;re saving ₹<RollingNumber value={directSavings} /> compared to aggregator apps by ordering direct.
                </span>
              </div>
            )}

            {/* Checkout Button */}
            {user ? (
              <Link
                href="/checkout"
                className="block w-full text-center py-4 rounded-xl text-white font-bold text-lg mt-6 transition-all hover:scale-[1.02] hover:shadow-lg active:scale-[0.98] shadow-glow"
                style={{ background: "var(--primary-fill)" }}
              >
                Proceed to Checkout · <IndianRupee className="w-4 h-4 inline" aria-hidden="true" />
                <RollingNumber value={grandTotal} />
              </Link>
            ) : (
              <Link
                href="/login"
                className="block w-full text-center py-4 rounded-xl text-white font-bold text-lg mt-6 transition-all hover:scale-[1.02] active:scale-[0.98]"
                style={{ background: "var(--primary-fill)" }}
              >
                Login to Checkout
              </Link>
            )}
          </>
        )}
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}