"use client";

import { useEffect, useState, useCallback } from "react";
import dynamic from "next/dynamic";
import { AlertCircle, MapPin, RefreshCw, Store } from "lucide-react";
import { useLocation } from "@/lib/contexts";
import { StorefrontTopBar } from "@/lib/components/storefront/StorefrontTopBar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { FloatingCartButton } from "@/lib/components/cart/FloatingCartButton";
import { MenuItemSkeleton } from "@/lib/components/common/Skeleton";
import { BranchMenuExperience } from "@/lib/components/storefront/BranchMenuExperience";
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

  return (
    <div className="min-h-screen flex flex-col">
      <StorefrontTopBar
        locationStatus={locationStatus}
        location={location}
        resolvedBranch={resolvedBranch}
        onOpenLocationPicker={() => setPickerOpen(true)}
      />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 pt-2 pb-28 md:pb-12 max-w-5xl 2xl:max-w-6xl mx-auto w-full space-y-5 focus:outline-none"
      >
        {/* Unified Gangaram Menu — D3 State Machine (Zero Legacy Clutter) */}
        <section aria-label="Unified Gangaram Menu" className="space-y-4">
          {/* State: resolving */}
          {locationStatus === "resolving" && (
            <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5 sm:gap-5 pt-2">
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

          {/* State: branch_offline -> Slim non-orderable notice + browse-only preview */}
          {locationStatus === "branch_offline" && resolvedBranch && (
            <div className="space-y-4">
              <div
                role="status"
                className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl border"
                style={{
                  background: "var(--warning-light)",
                  borderColor: "var(--warning)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle
                    className="w-4 h-4 flex-shrink-0"
                    style={{ color: "var(--warning)" }}
                    aria-hidden="true"
                  />
                  <p className="text-xs sm:text-sm font-semibold truncate">
                    {resolvedBranch.branchName} is currently closed
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-full text-xs font-bold bg-[#181512] dark:bg-[var(--primary-fill)] text-white flex-shrink-0"
                >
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

          {/* State: unserviceable -> Explicit non-orderable card */}
          {locationStatus === "unserviceable" && (
            <div
              role="alert"
              className="p-7 rounded-3xl text-center space-y-3 border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <MapPin
                className="w-10 h-10 mx-auto"
                style={{ color: "var(--error)" }}
                aria-hidden="true"
              />
              <h1 className="text-lg font-bold heading-tight">
                We don&apos;t deliver to {location?.label || location?.pincode || "this location"}{" "}
                yet
              </h1>
              <p className="text-sm max-w-md mx-auto" style={{ color: "var(--text-secondary)" }}>
                Try another 6-digit pincode, GPS location, or saved address to check nearby branch
                coverage.
              </p>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-full text-xs sm:text-sm font-bold bg-[#181512] dark:bg-[var(--primary-fill)] text-white mt-1"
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
              className="p-7 rounded-3xl text-center space-y-3 border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <AlertCircle
                className="w-10 h-10 mx-auto"
                style={{ color: "var(--error)" }}
                aria-hidden="true"
              />
              <h1 className="text-lg font-bold heading-tight">
                Unable to check delivery availability
              </h1>
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                {errorMessage || "Please retry or select another delivery location."}
              </p>
              <div className="flex items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => void retryResolution()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-full text-xs sm:text-sm font-bold border"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-full text-xs sm:text-sm font-bold bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
                >
                  Change Location
                </button>
              </div>
            </div>
          )}

          {/* State: unset -> D3 Browse-Only Flagship Menu Preview (slim 1-line bar) */}
          {locationStatus === "unset" && (
            <div className="space-y-4">
              <div
                className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-full border"
                style={{
                  background: "var(--surface)",
                  borderColor: "var(--border)",
                }}
              >
                <span
                  className="text-xs font-medium truncate pl-1"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Browse-only menu preview
                </span>
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center justify-center gap-1 min-h-[44px] px-3.5 -my-1.5 -mr-1.5 rounded-full text-xs font-semibold bg-[#181512] dark:bg-[var(--primary-fill)] text-white flex-shrink-0"
                >
                  <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                  Select Location
                </button>
              </div>

              {previewLoading ? (
                <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5 sm:gap-5">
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
                  className="p-7 rounded-3xl text-center space-y-3 border"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  <Store
                    className="w-10 h-10 mx-auto opacity-30"
                    style={{ color: "var(--text-secondary)" }}
                    aria-hidden="true"
                  />
                  <h2 className="text-base font-bold heading-tight">
                    Select your location to explore the menu
                  </h2>
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-full text-xs sm:text-sm font-bold bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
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

      <Footer hasFloatingCart />
      <BottomNav />
      <FloatingCartButton />
    </div>
  );
}
