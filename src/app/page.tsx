"use client";

import { useEffect, useState, useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Bell,
  Heart,
  MapPin,
  Package,
  Store,
} from "lucide-react";
import { useAuth, useLocation } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { FloatingCartButton } from "@/lib/components/cart/FloatingCartButton";
import { MenuItemSkeleton } from "@/lib/components/common/Skeleton";
import { BranchMenuExperience } from "@/lib/components/storefront/BranchMenuExperience";
import { LocationPickerBar } from "@/lib/components/location/LocationPickerBar";
import { showToast } from "@/lib/components/common/Toast";

const LocationPickerModal = dynamic(
  () =>
    import("@/lib/components/location/LocationPickerModal").then(
      (m) => m.LocationPickerModal
    ),
  { ssr: false }
);

interface PreviewBranchSummary {
  merchantId: string;
  branchName: string;
  slug: string;
  city: string;
  isOnline: boolean;
}

export default function HomePage() {
  const { user, loading: authLoading } = useAuth();
  const {
    status: locationStatus,
    location,
    resolvedBranch,
    errorMessage,
    hydrated: locationHydrated,
    retryResolution,
  } = useLocation();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewBranch, setPreviewBranch] = useState<PreviewBranchSummary | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // D3 browse-only preview: load flagship LIVE storefront via server API when location is unset.
  // Wait for LocationContext storage hydration so returning users with a saved location do not
  // fire a redundant preview request, and guard against stale responses if locationStatus changes.
  // Security: NEVER reads merchants/{id} or deliveryZones directly from Client SDK.
  useEffect(() => {
    if (!locationHydrated || locationStatus !== "unset") {
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);

    void (async () => {
      try {
        const res = await fetch("/api/v1/location/preview-branch", {
          method: "GET",
          headers: { Accept: "application/json" },
        });
        if (cancelled) return;
        if (!res.ok) {
          setPreviewBranch(null);
          return;
        }
        const data = (await res.json()) as { branch?: PreviewBranchSummary | null };
        if (cancelled) return;
        setPreviewBranch(data.branch ?? null);
      } catch {
        if (!cancelled) setPreviewBranch(null);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [locationHydrated, locationStatus]);

  const handleBlockedAdd = useCallback(() => {
    if (locationStatus === "branch_offline") {
      showToast("This branch is currently closed. Try another delivery location.", "info");
    } else if (locationStatus === "unserviceable") {
      showToast("Select a serviceable delivery location to order.", "info");
    } else {
      showToast("Select your delivery location to add items and order.", "info");
    }
    setPickerOpen(true);
  }, [locationStatus]);

  // Strict ordering guard: Add-to-Cart enabled ONLY when LocationContext.status === "serviceable"
  const isOrderable = locationStatus === "serviceable" && resolvedBranch !== null;
  const showSignedInStrip = !authLoading && Boolean(user);

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-7xl 2xl:max-w-[1440px] mx-auto w-full pb-24 md:pb-12 space-y-6 focus:outline-none"
      >
        {/* Global Delivery Location Bar */}
        <LocationPickerBar
          status={locationStatus}
          location={location}
          resolvedBranch={resolvedBranch}
          errorMessage={errorMessage}
          onOpenPicker={() => setPickerOpen(true)}
          onRetry={() => void retryResolution()}
        />

        {/* Hero / Quick Actions Strip */}
        {!showSignedInStrip ? (
          <section
            className="text-center py-8 px-6 rounded-2xl relative overflow-hidden"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <div
              className="absolute inset-0 opacity-5"
              style={{
                background:
                  "radial-gradient(circle at 50% 50%, var(--primary) 0%, transparent 70%)",
              }}
            />
            <div className="relative">
              <div
                className="w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-3"
                style={{ background: "var(--primary-light)" }}
              >
                <Store className="w-6 h-6" style={{ color: "var(--primary)" }} aria-hidden="true" />
              </div>
              <h1 className="text-2xl md:text-3xl font-extrabold mb-2 leading-tight heading-tight">
                Gangaram Dairy ·{" "}
                <span className="inline-block" style={{ color: "var(--primary)" }}>
                  Order Direct. Save Big.
                </span>
              </h1>
              <p className="mb-4 text-sm md:text-base" style={{ color: "var(--text-secondary)" }}>
                Fresh sweets, dairy, and meals direct from your nearest Gangaram branch — zero
                aggregator markups.
              </p>
              <Link
                href="/login"
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-xl text-white text-sm font-bold transition-all hover:scale-105 hover:shadow-lg shadow-glow"
                style={{ background: "var(--primary-fill)" }}
              >
                Login to Order
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Link>
            </div>
          </section>
        ) : (
          <section className="space-y-4">
            <div>
              <h1 className="text-2xl md:text-3xl font-extrabold heading-tight">
                Gangaram Menu
              </h1>
              <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
                Fresh from your local Gangaram branch — direct prices, zero markups.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Link
                href="/orders"
                className="flex items-center gap-3 p-4 rounded-xl transition-all hover:scale-[1.02] hover:shadow-md active:scale-[0.98]"
                style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
              >
                <div
                  className="w-10 h-10 rounded-xl flex items-center justify-center"
                  style={{ background: "var(--primary-light)" }}
                >
                  <Package className="w-5 h-5" style={{ color: "var(--primary)" }} aria-hidden="true" />
                </div>
                <div>
                  <p className="font-semibold text-sm">My Orders</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    View history
                  </p>
                </div>
              </Link>
              <Link
                href="/settings/notifications"
                className="flex items-center gap-3 p-4 rounded-xl transition-all hover:scale-[1.02] hover:shadow-md active:scale-[0.98]"
                style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
              >
                <div
                  className="w-10 h-10 rounded-xl flex items-center justify-center"
                  style={{ background: "var(--accent-light)" }}
                >
                  <Bell className="w-5 h-5" style={{ color: "var(--accent)" }} aria-hidden="true" />
                </div>
                <div>
                  <p className="font-semibold text-sm">Notification Settings</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Manage alerts
                  </p>
                </div>
              </Link>
            </div>
          </section>
        )}

        {/* Couples & Friends (/together) Discovery Banner — Protected Area Preserved */}
        <section>
          <Link
            href="/together"
            className="flex items-center justify-between gap-4 p-4 md:p-5 rounded-2xl border transition-all hover:scale-[1.01] hover:shadow-md"
            style={{
              background:
                "linear-gradient(135deg, rgba(255,87,34,0.10) 0%, rgba(236,72,153,0.12) 100%)",
              borderColor: "var(--border)",
            }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 bg-pink-500/15 text-pink-500">
                <Heart className="w-5 h-5 fill-current" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="font-extrabold text-sm md:text-base truncate">
                  Couples &amp; Friends · Date Boxes &amp; Spin-the-Wheel
                </p>
                <p className="text-xs truncate" style={{ color: "var(--text-secondary)" }}>
                  Opposite cravings, ₹299/₹499 combos, Replay Our Date &amp; 50/50 Split Share
                </p>
              </div>
            </div>
            <span
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold text-white flex-shrink-0"
              style={{ background: "var(--primary-fill)" }}
            >
              Explore <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
          </Link>
        </section>

        {/* Unified Gangaram Menu — D3 State Machine */}
        <section aria-label="Unified Gangaram Menu">
          {/* State: resolving */}
          {locationStatus === "resolving" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 lg:gap-5">
              {Array.from({ length: 6 }).map((_, i) => (
                <MenuItemSkeleton key={i} variant="vertical" />
              ))}
            </div>
          )}

          {/* State: serviceable -> Live resolved branch menu with ordering enabled */}
          {isOrderable && resolvedBranch && (
            <BranchMenuExperience
              merchantId={resolvedBranch.merchantId}
              fallbackBranchName={resolvedBranch.branchName}
              fallbackCity={resolvedBranch.city}
              orderingDisabled={false}
            />
          )}

          {/* State: branch_offline -> Explicit non-orderable notice + browse-only preview */}
          {locationStatus === "branch_offline" && resolvedBranch && (
            <div className="space-y-4">
              <div
                role="status"
                className="p-5 rounded-2xl text-center space-y-2"
                style={{ background: "var(--surface)", border: "1px solid var(--warning)" }}
              >
                <AlertCircle
                  className="w-10 h-10 mx-auto"
                  style={{ color: "var(--warning)" }}
                  aria-hidden="true"
                />
                <h2 className="text-lg font-bold heading-tight">
                  {resolvedBranch.branchName} is currently closed
                </h2>
                <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  You can preview the menu below, or pick another delivery location to order now.
                </p>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold text-white mt-2"
                  style={{ background: "var(--primary-fill)" }}
                >
                  <MapPin className="w-4 h-4" aria-hidden="true" />
                  Change Location
                </button>
              </div>
              <BranchMenuExperience
                merchantId={resolvedBranch.merchantId}
                fallbackBranchName={resolvedBranch.branchName}
                fallbackCity={resolvedBranch.city}
                orderingDisabled={true}
                onBlockedAdd={handleBlockedAdd}
              />
            </div>
          )}

          {/* State: unserviceable -> Explicit non-orderable card (zero orderable dishes) */}
          {locationStatus === "unserviceable" && (
            <div
              role="alert"
              className="p-8 rounded-2xl text-center space-y-3"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              <MapPin
                className="w-12 h-12 mx-auto"
                style={{ color: "var(--error)" }}
                aria-hidden="true"
              />
              <h2 className="text-xl font-bold heading-tight">
                We don&apos;t deliver to {location?.label || location?.pincode || "this location"}{" "}
                yet
              </h2>
              <p className="text-sm max-w-md mx-auto" style={{ color: "var(--text-secondary)" }}>
                We&apos;re expanding our delivery zones quickly. Try another 6-digit pincode, GPS
                location, or saved address to check nearby branch coverage.
              </p>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-3 rounded-xl text-sm font-bold text-white mt-2"
                style={{ background: "var(--primary-fill)" }}
              >
                <MapPin className="w-4 h-4" aria-hidden="true" />
                Try Another Pincode or Address
              </button>
            </div>
          )}

          {/* State: error -> Retryable error card */}
          {locationStatus === "error" && (
            <div
              role="alert"
              className="p-8 rounded-2xl text-center space-y-3"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              <AlertCircle
                className="w-12 h-12 mx-auto"
                style={{ color: "var(--error)" }}
                aria-hidden="true"
              />
              <h2 className="text-lg font-bold heading-tight">
                Unable to check delivery availability
              </h2>
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                {errorMessage || "Please retry or select another delivery location."}
              </p>
              <div className="flex items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => void retryResolution()}
                  className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-xl text-sm font-bold"
                  style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-xl text-sm font-bold text-white"
                  style={{ background: "var(--primary-fill)" }}
                >
                  Change Location
                </button>
              </div>
            </div>
          )}

          {/* State: unset -> D3 Browse-Only Flagship Menu Preview (ordering blocked) */}
          {locationStatus === "unset" && (
            <div className="space-y-4">
              <div
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl"
                style={{
                  background: "var(--primary-light)",
                  border: "1px solid var(--border)",
                }}
              >
                <div>
                  <p className="text-sm font-bold" style={{ color: "var(--primary)" }}>
                    Browse-only menu preview
                  </p>
                  <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                    Select your delivery location to see live branch availability and add items to
                    cart.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl text-xs font-bold text-white flex-shrink-0"
                  style={{ background: "var(--primary-fill)" }}
                >
                  <MapPin className="w-4 h-4" aria-hidden="true" />
                  Select Location to Order
                </button>
              </div>

              {previewLoading ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 lg:gap-5">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <MenuItemSkeleton key={i} variant="vertical" />
                  ))}
                </div>
              ) : previewBranch ? (
                <BranchMenuExperience
                  merchantId={previewBranch.merchantId}
                  fallbackBranchName={previewBranch.branchName}
                  fallbackCity={previewBranch.city}
                  orderingDisabled={true}
                  onBlockedAdd={handleBlockedAdd}
                />
              ) : (
                <div
                  className="p-8 rounded-2xl text-center space-y-3"
                  style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
                >
                  <Store
                    className="w-12 h-12 mx-auto opacity-30"
                    style={{ color: "var(--text-secondary)" }}
                    aria-hidden="true"
                  />
                  <h2 className="text-lg font-bold heading-tight">
                    Select your location to explore the Gangaram menu
                  </h2>
                  <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                    Enter your 6-digit pincode, use GPS, or pick a saved address to view dishes from
                    your nearest branch.
                  </p>
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-3 rounded-xl text-sm font-bold text-white"
                    style={{ background: "var(--primary-fill)" }}
                  >
                    <MapPin className="w-4 h-4" aria-hidden="true" />
                    Choose Location
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {pickerOpen && (
        <LocationPickerModal isOpen={pickerOpen} onClose={() => setPickerOpen(false)} />
      )}

      <Footer />
      <BottomNav />
      <FloatingCartButton />
    </div>
  );
}
