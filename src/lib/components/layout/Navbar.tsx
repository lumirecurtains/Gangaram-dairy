"use client";

import Link from "next/link";
import { NavLink } from "./NavLink";
import { useActiveOrder, useAuth, useTheme, useCart, useNotification } from "@/lib/contexts";
import { getAccessibleDashboards } from "@/lib/auth/tokenClaimsHelper";
import { shouldShowCustomerOrdersNav } from "@/lib/navigation/surfacePolicy";
import { showToast } from "@/lib/components/common/Toast";
import { usePathname } from "next/navigation";
import {
  ShoppingCart,
  Bell,
  User,
  Moon,
  Sun,
  LogOut,
  Menu,
  X,
  AlertTriangle,
  LayoutDashboard,
  Package,
} from "lucide-react";
import { useState, useEffect } from "react";

const MAINTENANCE_CLIENT_TTL_MS = 60_000;

interface CachedMaintenanceNotice {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  fetchedAtMs: number;
}

let cachedMaintenanceNotice: CachedMaintenanceNotice | null = null;
let inFlightMaintenanceNotice: Promise<CachedMaintenanceNotice | null> | null = null;

export function resetNavbarMaintenanceCacheForTests(): void {
  cachedMaintenanceNotice = null;
  inFlightMaintenanceNotice = null;
}

export async function loadMaintenanceNotice(): Promise<CachedMaintenanceNotice | null> {
  const now = Date.now();
  if (
    cachedMaintenanceNotice &&
    now - cachedMaintenanceNotice.fetchedAtMs < MAINTENANCE_CLIENT_TTL_MS
  ) {
    return cachedMaintenanceNotice;
  }

  if (inFlightMaintenanceNotice) {
    return inFlightMaintenanceNotice;
  }

  const request = fetch("/api/v1/health")
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (!data || typeof data !== "object") return null;
      const active = Boolean(data.maintenanceMode);
      const notice: CachedMaintenanceNotice = {
        maintenanceMode: active,
        maintenanceMessage: active
          ? data.maintenanceMessage ||
            "Platform is under scheduled maintenance. Ordering may be affected."
          : "",
        fetchedAtMs: Date.now(),
      };
      cachedMaintenanceNotice = notice;
      return notice;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightMaintenanceNotice === request) {
        inFlightMaintenanceNotice = null;
      }
    });

  inFlightMaintenanceNotice = request;
  return request;
}

export function Navbar() {
  const { user, claims, claimsReady, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { itemCount, openCartDrawer } = useCart();
  const { unreadCount, loading: notifLoading } = useNotification();
  const {
    status: activeOrderStatus,
    presence: activeOrderPresence,
    targetHref: activeOrderHref,
  } = useActiveOrder();
  const pathname = usePathname() || "/";
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogout = async () => {
    try {
      await logout();
      setMobileOpen(false);
    } catch {
      showToast("Could not complete logout. Please try again.", "error");
    }
  };

  // Module D2 Refinement: Maintenance Mode Notice Banner State (deduplicated with 60s TTL)
  const [maintenanceMode, setMaintenanceMode] = useState(
    () => cachedMaintenanceNotice?.maintenanceMode ?? false
  );
  const [maintenanceMessage, setMaintenanceMessage] = useState(
    () => cachedMaintenanceNotice?.maintenanceMessage ?? ""
  );

  useEffect(() => {
    let isMounted = true;
    void loadMaintenanceNotice().then((notice) => {
      if (!isMounted || !notice) return;
      setMaintenanceMode(notice.maintenanceMode);
      setMaintenanceMessage(notice.maintenanceMessage);
    });
    return () => {
      isMounted = false;
    };
  }, []);

  const showBadge = !notifLoading && unreadCount > 0;
  const accessibleDashboards =
    user && claimsReady ? getAccessibleDashboards(claims) : [];
  const primaryDashboard = accessibleDashboards[0] ?? null;

  const showCustomerOrders = shouldShowCustomerOrdersNav(pathname);
  const hasActiveOrder =
    activeOrderStatus === "ready" && activeOrderPresence !== "none";
  const ordersHref = hasActiveOrder ? activeOrderHref : "/orders";
  const ordersBadgeLabel =
    activeOrderPresence === "single" ? "Live" : "Active";

  const isOrdersActive =
    pathname === "/orders" ||
    pathname.startsWith("/order/") ||
    pathname.startsWith("/track/");
  const isNotificationsActive =
    pathname === "/notifications" || pathname.startsWith("/notifications/");
  const isProfileActive =
    pathname === "/profile" || pathname.startsWith("/profile/");
  const isDashboardActive = primaryDashboard
    ? pathname === primaryDashboard.href || pathname.startsWith(`${primaryDashboard.href}/`)
    : false;

  return (
    <>
      {/* Top Storefront Maintenance Notice Banner (Module D2 Refinement) */}
      {maintenanceMode && (
        <div className="bg-amber-500 text-black px-4 py-2 text-xs md:text-sm font-bold flex items-center justify-center gap-2 text-center shadow-md">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 animate-bounce" aria-hidden="true" />
          <span>{maintenanceMessage}</span>
        </div>
      )}

      <nav
        aria-label="Primary navigation"
        className="glass sticky top-0 z-50 border-b"
        style={{ borderColor: "var(--border)" }}
      >
        <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between">
          {/* Logo */}
          <Link
            href="/"
            className="inline-flex items-center gap-2 font-bold text-xl min-h-[44px] rounded-lg"
          >
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center text-white text-sm font-bold"
              style={{ background: "var(--primary-fill)" }}
              aria-hidden="true"
            >
              G
            </div>
            <span>Gangaram</span>
          </Link>

          {/* Desktop Nav */}
          <div className="hidden md:flex items-center gap-3 lg:gap-4">
            <NavLink
              href="/"
              className="inline-flex items-center min-h-[44px] px-2 text-sm font-medium transition-opacity rounded-lg"
              activeClassName="text-[var(--primary)]"
              inactiveClassName="text-[var(--text-secondary)] hover:text-[var(--text)]"
            >
              Menu
            </NavLink>

            {showCustomerOrders && (
              <Link
                href={ordersHref}
                aria-current={isOrdersActive ? "page" : undefined}
                aria-label={
                  hasActiveOrder
                    ? `Orders, ${activeOrderPresence === "single" ? "live order in progress" : "multiple active orders"}`
                    : "Orders"
                }
                className={`inline-flex items-center gap-1.5 min-h-[44px] px-2 text-sm font-medium transition-opacity rounded-lg ${
                  isOrdersActive
                    ? "text-[var(--primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text)]"
                }`}
              >
                <span>Orders</span>
                {hasActiveOrder && (
                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#146C32] text-white"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-white" aria-hidden="true" />
                    {ordersBadgeLabel}
                  </span>
                )}
              </Link>
            )}

            {/* Notifications */}
            <Link
              href="/notifications"
              className={`relative inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 transition-opacity ${
                isNotificationsActive ? "text-[var(--primary)]" : "text-[var(--text-secondary)]"
              }`}
              aria-label={`Notifications, ${unreadCount} unread`}
              aria-current={isNotificationsActive ? "page" : undefined}
            >
              <Bell className="w-5 h-5" aria-hidden="true" />
              <span
                aria-hidden="true"
                className={`absolute top-1 right-1 w-5 h-5 rounded-full text-white text-xs flex items-center justify-center transition-all duration-300 ${
                  showBadge ? "scale-100 opacity-100" : "scale-0 opacity-0"
                }`}
                style={{ background: "var(--primary-fill)" }}
              >
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
              <span className="sr-only" aria-live="polite" aria-atomic="true">
                {unreadCount} unread notifications
              </span>
            </Link>

            {/* Cart */}
            <button
              type="button"
              onClick={openCartDrawer}
              className="relative inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 transition-opacity"
              aria-label={`Open cart, ${itemCount} items`}
            >
              <ShoppingCart className="w-5 h-5" aria-hidden="true" />
              <span
                aria-hidden="true"
                className={`absolute top-1 right-1 w-5 h-5 rounded-full text-white text-xs flex items-center justify-center transition-all duration-300 ${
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

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 transition-opacity"
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              {theme === "dark" ? (
                <Sun className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Moon className="w-5 h-5" aria-hidden="true" />
              )}
            </button>

            {/* User & Authorized Dashboard Shortcut */}
            {user ? (
              <div className="flex items-center gap-2">
                {primaryDashboard && (
                  <Link
                    href={primaryDashboard.href}
                    aria-label={primaryDashboard.label}
                    aria-current={isDashboardActive ? "page" : undefined}
                    className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-sm font-semibold border transition-colors ${
                      isDashboardActive
                        ? "text-[var(--primary)] border-[var(--primary)] bg-[var(--primary-light)]"
                        : "text-[var(--text)] border-[var(--border)] bg-[var(--surface)] hover:border-[var(--primary)]"
                    }`}
                  >
                    <LayoutDashboard className="w-4 h-4" aria-hidden="true" />
                    <span>Dashboard</span>
                  </Link>
                )}
                <Link
                  href="/profile"
                  aria-label="Profile"
                  aria-current={isProfileActive ? "page" : undefined}
                  className={`inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 transition-opacity ${
                    isProfileActive ? "text-[var(--primary)]" : "text-[var(--text-secondary)]"
                  }`}
                >
                  <User className="w-5 h-5" aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  aria-label="Log out"
                  className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 transition-opacity"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <LogOut className="w-5 h-5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <Link
                href="/login"
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl text-white text-sm font-bold transition-all hover:scale-[1.02]"
                style={{ background: "var(--primary-fill)" }}
              >
                Login
              </Link>
            )}
          </div>

          {/* Mobile Nav */}
          <div className="md:hidden flex items-center gap-1">
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80"
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              {theme === "dark" ? (
                <Sun className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Moon className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setMobileOpen(!mobileOpen)}
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80"
              aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? (
                <X className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Menu className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Mobile Menu Panel */}
        {mobileOpen && (
          <div className="md:hidden px-4 pb-4 pt-2 space-y-1 border-t" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
            <Link
              href="/notifications"
              className="flex items-center gap-2 min-h-[44px] px-2 rounded-lg text-sm font-medium"
              onClick={() => setMobileOpen(false)}
            >
              <Bell className="w-4 h-4" aria-hidden="true" /> Notifications
              {showBadge && (
                <span className="px-1.5 py-0.5 rounded-full text-xs text-white font-bold" style={{ background: "var(--primary-fill)" }}>
                  {unreadCount}
                </span>
              )}
            </Link>
            {showCustomerOrders && (
              <Link
                href={ordersHref}
                aria-current={isOrdersActive ? "page" : undefined}
                className="flex items-center justify-between gap-2 min-h-[44px] px-2 rounded-lg text-sm font-medium"
                onClick={() => setMobileOpen(false)}
              >
                <span className="inline-flex items-center gap-2">
                  <Package className="w-4 h-4" aria-hidden="true" /> Orders
                </span>
                {hasActiveOrder && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#146C32] text-white">
                    <span className="w-1.5 h-1.5 rounded-full bg-white" aria-hidden="true" />
                    {ordersBadgeLabel}
                  </span>
                )}
              </Link>
            )}
            <button
              type="button"
              onClick={() => {
                openCartDrawer();
                setMobileOpen(false);
              }}
              className="w-full flex items-center gap-2 min-h-[44px] px-2 rounded-lg text-sm font-medium text-left"
            >
              <ShoppingCart className="w-4 h-4" aria-hidden="true" /> Cart
              {itemCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-xs text-white font-bold" style={{ background: "var(--primary-fill)" }}>
                  {itemCount}
                </span>
              )}
            </button>
            <Link
              href="/profile"
              className="flex items-center gap-2 min-h-[44px] px-2 rounded-lg text-sm font-medium"
              onClick={() => setMobileOpen(false)}
            >
              <User className="w-4 h-4" aria-hidden="true" /> Profile
            </Link>
            {accessibleDashboards.map((dashboard) => (
              <Link
                key={dashboard.id}
                href={dashboard.href}
                className="flex items-center gap-2 min-h-[44px] px-2 rounded-lg text-sm font-semibold"
                style={{ color: "var(--primary)" }}
                onClick={() => setMobileOpen(false)}
              >
                <LayoutDashboard className="w-4 h-4" aria-hidden="true" /> {dashboard.label}
              </Link>
            ))}
            <Link
              href="/settings/notifications"
              className="flex items-center gap-2 min-h-[44px] px-2 rounded-lg text-sm font-medium"
              style={{ color: "var(--text-secondary)" }}
              onClick={() => setMobileOpen(false)}
            >
              <Bell className="w-4 h-4" aria-hidden="true" /> Notification Settings
            </Link>
            {user ? (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full flex items-center gap-2 min-h-[44px] px-2 rounded-lg text-sm font-medium text-left"
                style={{ color: "var(--error)" }}
              >
                <LogOut className="w-4 h-4" aria-hidden="true" /> Logout
              </button>
            ) : (
              <Link
                href="/login"
                className="flex items-center justify-center min-h-[44px] px-4 rounded-xl text-white text-sm font-bold"
                style={{ background: "var(--primary-fill)" }}
                onClick={() => setMobileOpen(false)}
              >
                Login
              </Link>
            )}
          </div>
        )}
      </nav>
    </>
  );
}