"use client";

import Link from "next/link";
import { NavLink } from "./NavLink";
import { useAuth, useTheme, useCart, useNotification } from "@/lib/contexts";
import { usePathname } from "next/navigation";
import { Store, ShoppingCart, Bell, User, Moon, Sun, LogOut, Menu, X, AlertTriangle, Heart } from "lucide-react";
import { useState, useEffect } from "react";

export function Navbar() {
  const { user, claims, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { itemCount, openCartDrawer } = useCart();
  const { unreadCount, loading: notifLoading } = useNotification();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  // Module D2 Refinement: Maintenance Mode Notice Banner State
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState("");

  useEffect(() => {
    let isMounted = true;
    fetch("/api/v1/health", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!isMounted) return;
        const active = Boolean(data.maintenanceMode);
        setMaintenanceMode(active);
        setMaintenanceMessage(
          active
            ? data.maintenanceMessage || "Platform is under scheduled maintenance. Ordering may be affected."
            : ""
        );
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, []);

  const showBadge = !notifLoading && unreadCount > 0;

  return (
    <>
      {/* Top Storefront Maintenance Notice Banner (Module D2 Refinement) */}
      {maintenanceMode && (
        <div className="bg-amber-500 text-black px-4 py-2 text-xs md:text-sm font-bold flex items-center justify-center gap-2 text-center shadow-md">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 animate-bounce" />
          <span>{maintenanceMessage}</span>
        </div>
      )}

      <nav className="glass sticky top-0 z-50 border-b" style={{ borderColor: "var(--border)" }}>
      <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 font-bold text-xl">
          <div className="w-9 h-9 rounded-lg flex items-center justify-center text-white text-sm font-bold" style={{ background: "var(--primary)" }}>
            G
          </div>
          <span>Gangaram</span>
        </Link>

        {/* Desktop Nav */}
        <div className="hidden md:flex items-center gap-6">
          <NavLink href="/" className="text-sm font-medium transition-opacity" activeClassName="text-[var(--primary)]" inactiveClassName="text-[var(--text-secondary)]">
            Restaurants
          </NavLink>

          <NavLink href="/together" className="inline-flex items-center gap-1.5 text-sm font-semibold transition-opacity" activeClassName="text-[var(--primary)]" inactiveClassName="text-[var(--text-secondary)]">
            <Heart className="w-4 h-4 text-pink-500" />
            Together
          </NavLink>

          {/* Notifications */}
          <NavLink href="/notifications" className="relative p-2 rounded-lg hover:opacity-80 transition-opacity" activeClassName="text-[var(--primary)]" inactiveClassName="text-[var(--text-secondary)]" aria-label={`Notifications, ${unreadCount} unread`}>
            <Bell className="w-5 h-5" />
            <span aria-hidden="true" className={`absolute -top-1 -right-1 w-5 h-5 rounded-full text-white text-xs flex items-center justify-center transition-all duration-300 ${showBadge ? "scale-100 opacity-100" : "scale-0 opacity-0"}`} style={{ background: "var(--primary)" }}>
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
            <span className="sr-only" aria-live="polite" aria-atomic="true">
              {unreadCount} unread notifications
            </span>
          </NavLink>

          {/* Cart */}
          <button onClick={openCartDrawer} className="relative p-2 rounded-lg hover:opacity-80 transition-opacity" aria-label={`Open cart, ${itemCount} items`}>
            <ShoppingCart className="w-5 h-5" />
            <span aria-hidden="true" className={`absolute -top-1 -right-1 w-5 h-5 rounded-full text-white text-xs flex items-center justify-center transition-all duration-300 ${itemCount > 0 ? "scale-100 opacity-100" : "scale-0 opacity-0"}`} style={{ background: "var(--primary)" }}>
              {itemCount > 9 ? "9+" : itemCount}
            </span>
            <span className="sr-only" aria-live="polite" aria-atomic="true">
              {itemCount} items in cart
            </span>
          </button>

          {/* Theme Toggle */}
          <button onClick={toggleTheme} className="p-2 rounded-lg hover:opacity-80 transition-opacity">
            {theme === "dark" ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>

          {/* User */}
          {user ? (
            <div className="flex items-center gap-2">
              <NavLink 
                href={
                  claims?.super_admin || claims?.support_agent ? "/admin" :
                  claims?.hotel_admin ? "/hotel" :
                  claims?.merchant_staff ? "/kitchen" :
                  claims?.rider ? "/driver" :
                  "/profile"
                } 
                className="p-2 rounded-lg hover:opacity-80 transition-opacity" 
                activeClassName="text-[var(--primary)]" 
                inactiveClassName="text-[var(--text-secondary)]"
              >
                <User className="w-5 h-5" />
              </NavLink>
              <button onClick={logout} className="p-2 rounded-lg hover:opacity-80 transition-opacity" style={{ color: "var(--text-secondary)" }}>
                <LogOut className="w-5 h-5" />
              </button>
            </div>
          ) : (
            <Link href="/login" className="px-4 py-2 rounded-lg text-white text-sm font-bold transition-all hover:scale-[1.02]" style={{ background: "var(--primary)" }}>
              Login
            </Link>
          )}

        </div>

        {/* Mobile Nav */}
        <div className="md:hidden">
          <button onClick={() => setMobileOpen(!mobileOpen)} className="p-2 rounded-lg hover:opacity-80">
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Menu Panel */}
      {mobileOpen && (
        <div className="md:hidden px-4 pb-4 pt-2 space-y-2" style={{ background: "var(--surface)" }}>
          <Link href="/together" className="flex items-center gap-2 py-2 text-sm font-semibold" onClick={() => setMobileOpen(false)}>
            <Heart className="w-4 h-4 text-pink-500" /> Together (Couples &amp; Friends)
          </Link>
          <Link href="/notifications" className="flex items-center gap-2 py-2 text-sm font-medium" onClick={() => setMobileOpen(false)}>
            <Bell className="w-4 h-4" /> Notifications
            {showBadge && <span className="px-1.5 py-0.5 rounded-full text-xs text-white font-bold" style={{ background: "var(--primary)" }}>{unreadCount}</span>}
          </Link>
          <button onClick={() => { openCartDrawer(); setMobileOpen(false); }} className="flex items-center gap-2 py-2 text-sm font-medium">
            <ShoppingCart className="w-4 h-4" /> Cart
            {itemCount > 0 && <span className="px-1.5 py-0.5 rounded-full text-xs text-white font-bold" style={{ background: "var(--primary)" }}>{itemCount}</span>}
          </button>
          <Link 
            href={
              claims?.super_admin || claims?.support_agent ? "/admin" :
              claims?.hotel_admin ? "/hotel" :
              claims?.merchant_staff ? "/kitchen" :
              claims?.rider ? "/driver" :
              "/profile"
            } 
            className="flex items-center gap-2 py-2 text-sm font-medium" 
            onClick={() => setMobileOpen(false)}
          >
            <User className="w-4 h-4" /> Profile
          </Link>
          <Link href="/settings/notifications" className="flex items-center gap-2 py-2 text-sm font-medium" style={{ color: "var(--text-secondary)" }} onClick={() => setMobileOpen(false)}>
            <Bell className="w-4 h-4" /> Notification Settings
          </Link>
          {user && (
            <button onClick={() => { logout(); setMobileOpen(false); }} className="flex items-center gap-2 py-2 text-sm font-medium" style={{ color: "var(--error)" }}>
              <LogOut className="w-4 h-4" /> Logout
            </button>
          )}
        </div>
      )}
    </nav>
    </>
  );
}