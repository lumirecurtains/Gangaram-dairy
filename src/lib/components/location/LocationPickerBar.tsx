"use client";

import { AlertCircle, ChevronDown, Loader2, MapPin, RefreshCw } from "lucide-react";
import type {
  LocationResolutionStatus,
  ResolvedBranchDTO,
  SelectedLocation,
} from "@/lib/location/types";

export interface LocationPickerBarProps {
  status: LocationResolutionStatus;
  location: SelectedLocation | null;
  resolvedBranch: ResolvedBranchDTO | null;
  errorMessage?: string | null;
  onOpenPicker: () => void;
  onRetry?: () => void;
}

export function LocationPickerBar({
  status,
  location,
  resolvedBranch,
  errorMessage,
  onOpenPicker,
  onRetry,
}: LocationPickerBarProps) {
  if (status === "resolving") {
    return (
      <section
        aria-label="Delivery location status"
        role="status"
        className="flex items-center justify-between gap-3 p-3.5 md:p-4 rounded-2xl"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
            style={{ background: "var(--primary-light)", color: "var(--primary)" }}
          >
            <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold truncate">Checking delivery availability...</p>
            {location?.label && (
              <p className="text-xs truncate" style={{ color: "var(--text-secondary)" }}>
                {location.label}
              </p>
            )}
          </div>
        </div>
      </section>
    );
  }

  if (status === "serviceable" && resolvedBranch) {
    return (
      <section
        aria-label="Delivery location"
        className="flex items-center justify-between gap-3 p-3.5 md:p-4 rounded-2xl"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
            style={{ background: "var(--accent-light)", color: "var(--accent)" }}
          >
            <MapPin className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Delivering to
            </p>
            <p className="text-sm font-bold truncate">
              {location?.label || resolvedBranch.city} · {resolvedBranch.branchName}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenPicker}
          className="inline-flex items-center gap-1 min-h-[44px] px-3.5 rounded-xl text-xs font-bold flex-shrink-0"
          style={{ background: "var(--primary-light)", color: "var(--primary)" }}
        >
          Change
          <ChevronDown className="w-4 h-4" aria-hidden="true" />
        </button>
      </section>
    );
  }

  if (status === "branch_offline" && resolvedBranch) {
    return (
      <section
        aria-label="Branch currently closed"
        role="status"
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl"
        style={{
          background: "var(--warning-light)",
          border: "1px solid var(--warning)",
        }}
      >
        <div className="flex items-start gap-3 min-w-0">
          <AlertCircle
            className="w-5 h-5 mt-0.5 flex-shrink-0"
            style={{ color: "var(--warning)" }}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <p className="text-sm font-bold" style={{ color: "var(--text)" }}>
              {resolvedBranch.branchName} is currently closed
            </p>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
              {location?.label ? `Selected area: ${location.label}. ` : ""}
              Ordering is paused while this branch is offline.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenPicker}
          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl text-xs font-bold text-white flex-shrink-0"
          style={{ background: "var(--primary-fill)" }}
        >
          Change Location
        </button>
      </section>
    );
  }

  if (status === "unserviceable") {
    return (
      <section
        aria-label="Area not serviceable"
        role="alert"
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl"
        style={{
          background: "var(--error-light, var(--surface))",
          border: "1px solid var(--error)",
        }}
      >
        <div className="flex items-start gap-3 min-w-0">
          <AlertCircle
            className="w-5 h-5 mt-0.5 flex-shrink-0"
            style={{ color: "var(--error)" }}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <p className="text-sm font-bold" style={{ color: "var(--error)" }}>
              We don&apos;t deliver to {location?.label || location?.pincode || "this area"} yet
            </p>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
              Try another 6-digit pincode, GPS location, or saved address.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenPicker}
          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl text-xs font-bold text-white flex-shrink-0"
          style={{ background: "var(--primary-fill)" }}
        >
          Change Location
        </button>
      </section>
    );
  }

  if (status === "error") {
    return (
      <section
        aria-label="Location resolution error"
        role="alert"
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl"
        style={{ background: "var(--surface)", border: "1px solid var(--error)" }}
      >
        <div className="flex items-start gap-3 min-w-0">
          <AlertCircle
            className="w-5 h-5 mt-0.5 flex-shrink-0"
            style={{ color: "var(--error)" }}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <p className="text-sm font-bold">Could not verify delivery area</p>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
              {errorMessage || "Please retry or select another delivery location."}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl text-xs font-bold"
              style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Retry
            </button>
          )}
          <button
            type="button"
            onClick={onOpenPicker}
            className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl text-xs font-bold text-white"
            style={{ background: "var(--primary-fill)" }}
          >
            Change Location
          </button>
        </div>
      </section>
    );
  }

  // Default: unset (D3 browse-only prompt)
  return (
    <section
      aria-label="Set delivery location"
      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div
          className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ background: "var(--primary-light)", color: "var(--primary)" }}
        >
          <MapPin className="w-5 h-5" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-bold">Set delivery location</p>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            Choose GPS, pincode, or a saved address to see your local Gangaram branch menu and order.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onOpenPicker}
        className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl text-xs font-bold text-white flex-shrink-0"
        style={{ background: "var(--primary-fill)" }}
      >
        <MapPin className="w-4 h-4" aria-hidden="true" />
        Select Location
      </button>
    </section>
  );
}
