"use client";

import Link from "next/link";
import { NavLink } from "./NavLink";
import { useAuth, useCart, useNotification } from "@/lib/contexts";
import { usePathname } from "next/navigation";
import { Store, ShoppingCart, Bell, User, LogIn, Package, Heart } from "lucide-react";

export function BottomNav() {
  const { user } = useAuth();
  const { itemCount, openCartDrawer } = useCart();
  const { unreadCount, loading } = useNotification();
  const pathname = usePathname() || "/";

  const baseClass =
    "flex flex-col items-center justify-center min-w-[44px] min-h-[44px] px-1 gap-0.5 text-[11px] font-medium rounded-full transition-opacity";
  const activeClass = "text-[var(--primary)] opacity-100";
  const inactiveClass = "opacity-75 hover:opacity-100";
  const isAlertsActive =
    pathname === "/notifications" || pathname.startsWith("/notifications/");

  return (
    <nav
      aria-label="Bottom navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pointer-events-none"
    >
      <div
        className="pointer-events-auto mx-auto max-w-md h-16 rounded-full border shadow-lg glass flex items-center justify-around px-2"
        style={{ borderColor: "var(--border)" }}
      >
        <NavLink href="/" className={baseClass} activeClassName={activeClass} inactiveClassName={inactiveClass}>
          <Store className="w-5 h-5" aria-hidden="true" />
          <span>Home</span>
        </NavLink>

        <NavLink href="/together" className={baseClass} activeClassName={activeClass} inactiveClassName={inactiveClass}>
          <Heart className="w-5 h-5" style={{ color: "var(--primary)" }} aria-hidden="true" />
          <span>Together</span>
        </NavLink>

        <button
          type="button"
          onClick={openCartDrawer}
          className={`relative ${baseClass} ${inactiveClass}`}
          style={{ color: "var(--text)" }}
          aria-label={`Open cart, ${itemCount} items`}
        >
          <ShoppingCart className="w-5 h-5" aria-hidden="true" />
          <span aria-hidden="true">Cart</span>
          <span
            aria-hidden="true"
            className={`absolute top-0.5 right-1 min-w-[18px] h-[18px] px-1 rounded-full text-white text-[11px] flex items-center justify-center transition-all duration-300 ${
              itemCount > 0 ? "scale-100 opacity-100" : "scale-0 opacity-0"
            }`}
            style={{ background: "var(--primary-fill)" }}
          >
            {itemCount > 9 ? "9+" : itemCount}
          </span>
          <span className="sr-only" aria-live="polite" aria-atomic="true">
            {itemCount} items in cart
          </span>
        </button>

        <NavLink href="/orders" className={baseClass} activeClassName={activeClass} inactiveClassName={inactiveClass}>
          <Package className="w-5 h-5" aria-hidden="true" />
          <span>Orders</span>
        </NavLink>

        <Link
          href="/notifications"
          className={`${baseClass} ${isAlertsActive ? activeClass : inactiveClass}`}
          aria-label={`Alerts, ${unreadCount} unread`}
          aria-current={isAlertsActive ? "page" : undefined}
        >
          <div className="relative">
            <Bell className="w-5 h-5" aria-hidden="true" />
            <span
              aria-hidden="true"
              className={`absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full transition-all duration-300 ${
                !loading && unreadCount > 0 ? "scale-100 opacity-100" : "scale-0 opacity-0"
              }`}
              style={{ background: "var(--primary)" }}
            />
          </div>
          <span aria-hidden="true">Alerts</span>
          <span className="sr-only" aria-live="polite" aria-atomic="true">
            {unreadCount} unread alerts
          </span>
        </Link>

        {user ? (
          <NavLink href="/profile" className={baseClass} activeClassName={activeClass} inactiveClassName={inactiveClass}>
            <User className="w-5 h-5" aria-hidden="true" />
            <span>Profile</span>
          </NavLink>
        ) : (
          <NavLink href="/login" className={baseClass} activeClassName={activeClass} inactiveClassName={inactiveClass}>
            <LogIn className="w-5 h-5" aria-hidden="true" />
            <span>Login</span>
          </NavLink>
        )}
      </div>
    </nav>
  );
}
