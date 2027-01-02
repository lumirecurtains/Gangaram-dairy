"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  ChevronDown,
  LayoutDashboard,
  Moon,
  ShoppingBag,
  Sun,
  User,
} from "lucide-react";
import { useActiveOrder, useAuth, useCart, useNotification, useTheme } from "@/lib/contexts";
import { useNetworkDelivery } from "@/lib/hooks/useNetworkDelivery";
import { getAccessibleDashboards } from "@/lib/auth/tokenClaimsHelper";
import { shouldShowCustomerOrdersNav } from "@/lib/navigation/surfacePolicy";
import { loadMaintenanceNotice } from "@/lib/components/layout/Navbar";
import { formatGreetingName } from "@/lib/profile/profileHelpers";
import {
  PROFILE_AVATAR_CHANGE_EVENT,
  getProfileAvatarImageSrc,
  readProfileAvatarId,
  type ProfileAvatarId,
} from "@/lib/profile/profileAvatars";
import type {
  LocationResolutionStatus,
  ResolvedBranchDTO,
  SelectedLocation,
} from "@/lib/location/types";

export interface StorefrontTopBarProps {
  locationStatus?: LocationResolutionStatus;
  location?: SelectedLocation | null;
  resolvedBranch?: ResolvedBranchDTO | null;
  onOpenLocationPicker?: () => void;
  backHref?: string;
  branchSubtitle?: string;
}

export function StorefrontTopBar({
  locationStatus,
  location,
  resolvedBranch,
  onOpenLocationPicker,
  backHref,
  branchSubtitle,
}: StorefrontTopBarProps) {
  const { user, claims, claimsReady } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { itemCount, openCartDrawer } = useCart();
  const { unreadCount, loading: notifLoading } = useNotification();
  const {
    status: activeOrderStatus,
    presence: activeOrderPresence,
    targetHref: activeOrderHref,
  } = useActiveOrder();
  const { allowNonCriticalPrefetch, imageQuality } = useNetworkDelivery();
  const linkPrefetch = allowNonCriticalPrefetch ? undefined : false;
  const pathname = usePathname() || "/";

  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState("");
  const [avatarId, setAvatarId] = useState<ProfileAvatarId>("initial");

  useEffect(() => {
    const syncAvatar = () => {
      setAvatarId(readProfileAvatarId(user?.uid));
    };
    syncAvatar();
    if (typeof window === "undefined") return;
    window.addEventListener(PROFILE_AVATAR_CHANGE_EVENT, syncAvatar);
    window.addEventListener("storage", syncAvatar);
    return () => {
      window.removeEventListener(PROFILE_AVATAR_CHANGE_EVENT, syncAvatar);
      window.removeEventListener("storage", syncAvatar);
    };
  }, [user?.uid]);

  useEffect(() => {
    let mounted = true;
    void loadMaintenanceNotice().then((notice) => {
      if (!mounted || !notice) return;
      setMaintenanceMode(notice.maintenanceMode);
      setMaintenanceMessage(notice.maintenanceMessage);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const firstName = user
    ? formatGreetingName(user.displayName, user.phoneNumber)
    : null;
  const greetingText = firstName ? `Hi, ${firstName}` : "Gangaram";
  const avatarInitial = firstName ? firstName.charAt(0).toUpperCase() : "G";
  const avatarImageSrc = user ? getProfileAvatarImageSrc(avatarId) : null;

  const accessibleDashboards =
    user && claimsReady ? getAccessibleDashboards(claims) : [];
  const primaryDashboard = accessibleDashboards[0] ?? null;
  const showUnreadDot = !notifLoading && unreadCount > 0;
  const showCustomerOrders = shouldShowCustomerOrdersNav(pathname);
  const hasActiveOrder =
    activeOrderStatus === "ready" && activeOrderPresence !== "none";
  const ordersHref = hasActiveOrder ? activeOrderHref : "/orders";

  let locationText = branchSubtitle || "Select delivery location";
  let locationAriaPrefix = "Select delivery location";
  if (locationStatus === "resolving") {
    locationText = location?.label || "Checking delivery area...";
    locationAriaPrefix = "Checking delivery area";
  } else if (locationStatus === "serviceable" && resolvedBranch) {
    locationText = location?.label || resolvedBranch.branchName || resolvedBranch.city;
    locationAriaPrefix = `Delivering to ${locationText}, ${resolvedBranch.branchName}`;
  } else if (locationStatus === "branch_offline" && resolvedBranch) {
    locationText = `${resolvedBranch.branchName} · Closed`;
    locationAriaPrefix = `${resolvedBranch.branchName} is currently closed`;
  } else if (locationStatus === "unserviceable") {
    locationText = location?.label || location?.pincode || "Outside delivery zone";
    locationAriaPrefix = `Outside delivery zone: ${locationText}`;
  } else if (locationStatus === "error") {
    locationText = "Could not verify location";
    locationAriaPrefix = "Location error, tap to change";
  } else if (locationStatus === "unset") {
    locationText = "Select location";
    locationAriaPrefix = "Select delivery location";
  }

  const desktopLinks = [
    { href: "/", label: "Home", isOrders: false },
    ...(showCustomerOrders
      ? [{ href: ordersHref, label: "Orders", isOrders: true }]
      : []),
  ];

  return (
    <>
      {maintenanceMode && (
        <div className="bg-amber-500 text-black px-4 py-2 text-xs md:text-sm font-bold flex items-center justify-center gap-2 text-center">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
          <span>{maintenanceMessage}</span>
        </div>
      )}

      <header
        aria-label="Storefront header"
        className="sticky top-0 z-40 transition-colors"
        style={{ background: "var(--bg)" }}
      >
        <div className="max-w-5xl 2xl:max-w-6xl mx-auto px-4 pt-3 pb-2 flex items-center justify-between gap-3">
          {/* Left: Back (on /h/[slug]) or Avatar + Greeting + 1-line clickable Location */}
          <div className="flex items-center gap-2.5 min-w-0">
            {backHref ? (
              <Link
                href={backHref}
                prefetch={linkPrefetch}
                aria-label="Back to home"
                className="inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full shadow-sm border flex-shrink-0 transition-transform active:scale-95"
                style={{
                  background: "var(--surface)",
                  borderColor: "var(--border)",
                  color: "var(--text)",
                }}
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              </Link>
            ) : (
              <Link
                href={user ? "/profile" : "/login"}
                prefetch={linkPrefetch}
                aria-label={user ? "Profile" : "Login"}
                className="relative overflow-hidden inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full text-sm font-bold flex-shrink-0 border shadow-xs transition-transform active:scale-95"
                style={{
                  background: "var(--surface)",
                  borderColor: "var(--border)",
                  color: "var(--text)",
                }}
              >
                {avatarImageSrc ? (
                  <Image
                    src={avatarImageSrc}
                    alt=""
                    width={256}
                    height={256}
                    sizes="44px"
                    quality={imageQuality}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  avatarInitial
                )}
              </Link>
            )}

            <div className="min-w-0 flex flex-col justify-center">
              <p
                className="text-[15px] sm:text-base font-bold leading-tight truncate"
                style={{ color: "var(--text)" }}
              >
                {greetingText}
              </p>

              {onOpenLocationPicker ? (
                <button
                  type="button"
                  onClick={onOpenLocationPicker}
                  aria-label={`${locationAriaPrefix}. Change location`}
                  className="inline-flex items-center gap-1 min-h-[44px] -my-2.5 py-2.5 text-xs font-medium text-left truncate max-w-[205px] sm:max-w-[300px] hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] rounded"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="truncate">{locationText}</span>
                  <ChevronDown className="w-3.5 h-3.5 flex-shrink-0 opacity-75" aria-hidden="true" />
                </button>
              ) : (
                <p
                  className="text-xs font-medium truncate max-w-[210px] sm:max-w-[320px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {locationText}
                </p>
              )}

              {locationStatus === "serviceable" && resolvedBranch && (
                <span className="sr-only">
                  Delivering to {resolvedBranch.branchName}
                </span>
              )}
            </div>
          </div>

          {/* Center: Clean minimal desktop links (hidden on mobile where obsidian BottomNav lives) */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-1 rounded-full p-1 border"
            style={{
              background: "var(--surface)",
              borderColor: "var(--border)",
            }}
          >
            {desktopLinks.map((item) => {
              const isActive =
                item.href === "/"
                  ? pathname === "/"
                  : item.isOrders
                    ? pathname === "/orders" ||
                      pathname.startsWith("/order/") ||
                      pathname.startsWith("/track/")
                    : pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.label}
                  href={item.href}
                  prefetch={linkPrefetch}
                  aria-current={isActive ? "page" : undefined}
                  aria-label={
                    item.isOrders && hasActiveOrder
                      ? `Orders, ${activeOrderPresence === "single" ? "live order in progress" : "multiple active orders"}`
                      : item.label
                  }
                  className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-full text-sm font-semibold transition-colors ${
                    isActive
                      ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
                      : "hover:opacity-80"
                  }`}
                  style={!isActive ? { color: "var(--text-secondary)" } : undefined}
                >
                  <span>{item.label}</span>
                  {item.isOrders && hasActiveOrder && (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-[#146C32] text-white"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-white" aria-hidden="true" />
                      {activeOrderPresence === "single" ? "Live" : "Active"}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Right: Exact video_1.mp4 circular icon controls (Bell + Bag, plus desktop Theme/Profile & Staff Dashboard) */}
          <div className="flex items-center gap-2 flex-shrink-0">
            {primaryDashboard && (
              <Link
                href={primaryDashboard.href}
                prefetch={linkPrefetch}
                aria-label={primaryDashboard.label}
                className="inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border shadow-xs transition-transform active:scale-95"
                style={{
                  background: "var(--surface)",
                  borderColor: "var(--border)",
                  color: "var(--primary)",
                }}
              >
                <LayoutDashboard className="w-[18px] h-[18px]" aria-hidden="true" />
              </Link>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              className="hidden sm:inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border shadow-xs transition-transform active:scale-95"
              style={{
                background: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
            >
              {theme === "dark" ? (
                <Sun className="w-[18px] h-[18px]" aria-hidden="true" />
              ) : (
                <Moon className="w-[18px] h-[18px]" aria-hidden="true" />
              )}
            </button>

            <Link
              href="/notifications"
              prefetch={linkPrefetch}
              aria-label={`Notifications, ${unreadCount} unread`}
              className="relative inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border shadow-xs transition-transform active:scale-95"
              style={{
                background: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
            >
              <Bell className="w-[18px] h-[18px]" aria-hidden="true" />
              <span
                aria-hidden="true"
                className={`absolute -top-0.5 -right-0.5 min-w-[20px] h-5 px-1 rounded-full text-white text-[11px] font-bold tabular-nums flex items-center justify-center transition-transform duration-200 ${
                  showUnreadDot ? "scale-100 opacity-100" : "scale-0 opacity-0"
                }`}
                style={{ background: "var(--primary-fill)" }}
              >
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
              <span className="sr-only" aria-live="polite" aria-atomic="true">
                {unreadCount} unread notifications
              </span>
            </Link>

            <button
              type="button"
              onClick={openCartDrawer}
              aria-label={`Open cart, ${itemCount} items`}
              className="relative inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border shadow-xs transition-transform active:scale-95"
              style={{
                background: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
            >
              <ShoppingBag className="w-[18px] h-[18px]" aria-hidden="true" />
              <span
                aria-hidden="true"
                className={`absolute -top-0.5 -right-0.5 min-w-[20px] h-5 px-1 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white text-[11px] font-bold tabular-nums flex items-center justify-center transition-transform duration-200 ${
                  itemCount > 0 ? "scale-100 opacity-100" : "scale-0 opacity-0"
                }`}
              >
                {itemCount > 9 ? "9+" : itemCount}
              </span>
              <span className="sr-only" aria-live="polite" aria-atomic="true">
                {itemCount} items in cart
              </span>
            </button>

            <Link
              href={user ? "/profile" : "/login"}
              prefetch={linkPrefetch}
              aria-label={user ? "Profile" : "Login"}
              className="hidden md:inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border shadow-xs transition-transform active:scale-95"
              style={{
                background: "var(--surface)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
            >
              <User className="w-[18px] h-[18px]" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>
    </>
  );
}
