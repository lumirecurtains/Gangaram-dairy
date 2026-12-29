"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  ExternalLink,
  Loader2,
  RefreshCw,
  Save,
  Settings,
  Store,
} from "lucide-react";
import { useAuth } from "@/lib/contexts";
import { useMerchant } from "@/lib/contexts/MerchantContext";
import { showToast } from "@/lib/components/common/Toast";
import {
  LAYOUT_CONFIG_FIELDS,
  normalizeBranchLayoutConfig,
  type LayoutConfigKey,
} from "@/lib/hotel/settingsHelpers";
import type { StorefrontLayoutConfig } from "@/lib/storefront/storefrontHelpers";

interface BranchSettingsSnapshot {
  merchantId: string;
  name: string;
  slug: string;
  city: string;
  onboardingStatus: string;
  isOnline: boolean;
  isFrozen: boolean;
  layoutConfig: Required<StorefrontLayoutConfig>;
}

export default function HotelSettingsPage() {
  const { user } = useAuth();
  const { merchantId } = useMerchant();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [branch, setBranch] = useState<BranchSettingsSnapshot | null>(null);
  const [layoutConfig, setLayoutConfig] = useState<Required<StorefrontLayoutConfig>>(() =>
    normalizeBranchLayoutConfig(null)
  );
  const [savedLayoutConfig, setSavedLayoutConfig] = useState<Required<StorefrontLayoutConfig>>(() =>
    normalizeBranchLayoutConfig(null)
  );

  const loadSettings = useCallback(async () => {
    if (!user || !merchantId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/v1/hotel/branch?merchantId=${encodeURIComponent(merchantId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }
      );
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to load branch settings"
        );
      }

      const normalizedLayout = normalizeBranchLayoutConfig(data.layoutConfig);
      const snapshot: BranchSettingsSnapshot = {
        merchantId: typeof data.merchantId === "string" ? data.merchantId : merchantId,
        name: typeof data.name === "string" ? data.name : "",
        slug: typeof data.slug === "string" ? data.slug : "",
        city: typeof data.city === "string" ? data.city : "",
        onboardingStatus:
          typeof data.onboardingStatus === "string" ? data.onboardingStatus : "UNKNOWN",
        isOnline: data.isOnline === true,
        isFrozen: data.isFrozen === true,
        layoutConfig: normalizedLayout,
      };
      setBranch(snapshot);
      setLayoutConfig(normalizedLayout);
      setSavedLayoutConfig(normalizedLayout);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : "Failed to load branch settings");
    } finally {
      setLoading(false);
    }
  }, [user, merchantId]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const hasUnsavedChanges = LAYOUT_CONFIG_FIELDS.some(
    (f) => layoutConfig[f.key] !== savedLayoutConfig[f.key]
  );

  const handleToggle = (key: LayoutConfigKey) => {
    setLayoutConfig((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const handleSave = async () => {
    if (!user || !merchantId || saving) return;
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/hotel/branch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          merchantId,
          layoutConfig,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save storefront settings"
        );
      }
      const persisted = normalizeBranchLayoutConfig(data.layoutConfig ?? layoutConfig);
      setLayoutConfig(persisted);
      setSavedLayoutConfig(persisted);
      setBranch((prev) => (prev ? { ...prev, layoutConfig: persisted } : prev));
      showToast("Storefront settings saved", "success");
    } catch (err: unknown) {
      showToast(
        err instanceof Error ? err.message : "Failed to save storefront settings",
        "error"
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[320px]">
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="p-4 md:p-6 max-w-3xl mx-auto w-full">
        <div
          role="alert"
          className="p-6 rounded-2xl border text-center space-y-4"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <AlertCircle
            className="w-10 h-10 mx-auto"
            style={{ color: "var(--error)" }}
            aria-hidden="true"
          />
          <div>
            <h1 className="text-lg font-bold">Unable to load Hotel Settings</h1>
            <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
              {loadError}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadSettings()}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold text-white"
            style={{ background: "var(--primary-fill)" }}
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto w-full pb-24 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2 heading-tight">
            <Settings className="w-6 h-6" style={{ color: "var(--primary)" }} aria-hidden="true" />
            Hotel Settings
          </h1>
          <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
            Configure which storefront sections are visible to customers and inspect branch status.
          </p>
        </div>

        <Link
          href="/hotel/branch"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold border transition-all hover:opacity-85"
          style={{ background: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
        >
          <Store className="w-4 h-4" aria-hidden="true" />
          Branch Profile &amp; Hours
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
        </Link>
      </div>

      {/* Read-only Branch Status */}
      {branch && (
        <section
          aria-label="Branch Status"
          className="rounded-2xl border p-5 space-y-4"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold heading-tight">
                {branch.name || branch.merchantId}
              </h2>
              <p className="text-xs mt-0.5 font-mono" style={{ color: "var(--text-secondary)" }}>
                Merchant ID: {branch.merchantId}
                {branch.city ? ` · ${branch.city}` : ""}
              </p>
            </div>
            {branch.slug && (
              <Link
                href={`/h/${branch.slug}`}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold border"
                style={{
                  background: "var(--bg)",
                  borderColor: "var(--border)",
                  color: "var(--primary)",
                }}
              >
                View Storefront
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div
              className="p-3.5 rounded-xl border"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Onboarding Status
              </p>
              <p className="text-sm font-bold mt-1">{branch.onboardingStatus}</p>
            </div>
            <div
              className="p-3.5 rounded-xl border"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Storefront Availability
              </p>
              <p
                className="text-sm font-bold mt-1"
                style={{ color: branch.isOnline ? "var(--accent)" : "var(--warning)" }}
              >
                {branch.isOnline ? "Online (Accepting Orders)" : "Offline (Paused)"}
              </p>
            </div>
            <div
              className="p-3.5 rounded-xl border"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Account Standing
              </p>
              <p
                className="text-sm font-bold mt-1"
                style={{ color: branch.isFrozen ? "var(--error)" : "var(--accent)" }}
              >
                {branch.isFrozen ? "Frozen by Admin" : "Active"}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Storefront Layout Toggles */}
      <section
        aria-label="Storefront Layout Sections"
        className="rounded-2xl border p-5 space-y-4"
        style={{ background: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold heading-tight">Storefront Sections</h2>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
              Toggle individual storefront sections for your branch page. Changes take effect after
              saving.
            </p>
          </div>
          {hasUnsavedChanges && (
            <span
              className="px-2.5 py-1 rounded-full text-xs font-semibold"
              style={{ background: "var(--warning-light)", color: "var(--warning)" }}
            >
              Unsaved changes
            </span>
          )}
        </div>

        <div className="divide-y" style={{ borderColor: "var(--border)" }}>
          {LAYOUT_CONFIG_FIELDS.map((field) => {
            const enabled = layoutConfig[field.key];
            return (
              <div
                key={field.key}
                className="py-3.5 first:pt-1 last:pb-1 flex items-center justify-between gap-4"
                style={{ borderColor: "var(--border)" }}
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{field.label}</p>
                  <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                    {field.description}
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={`Toggle ${field.label}`}
                  disabled={saving}
                  onClick={() => handleToggle(field.key)}
                  className="flex-shrink-0 inline-flex items-center justify-center min-w-[56px] min-h-[44px] px-1 rounded-xl focus:outline-none disabled:opacity-50"
                >
                  <span
                    className="relative inline-flex h-7 w-12 items-center rounded-full transition-colors"
                    style={{
                      background: enabled ? "var(--accent)" : "var(--border)",
                    }}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        enabled ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        <div className="pt-3 flex flex-wrap items-center justify-end gap-3 border-t" style={{ borderColor: "var(--border)" }}>
          <button
            type="button"
            disabled={!hasUnsavedChanges || saving}
            onClick={() => setLayoutConfig(savedLayoutConfig)}
            className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold border disabled:opacity-40"
            style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            Reset
          </button>
          <button
            type="button"
            disabled={!hasUnsavedChanges || saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-xl text-sm font-bold text-white transition-all hover:opacity-95 disabled:opacity-50"
            style={{ background: "var(--primary-fill)" }}
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Saving...
              </>
            ) : (
              <>
                <Save className="w-4 h-4" aria-hidden="true" />
                Save Settings
              </>
            )}
          </button>
        </div>
      </section>
    </div>
  );
}
