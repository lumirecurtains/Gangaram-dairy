"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Modal } from "@/lib/components/common/Modal";
import { showToast } from "@/lib/components/common/Toast";
import { useAuth } from "@/lib/contexts";
import type {
  DeliveryZoneRecord,
  LegacyMigrationMerchantOutcome,
  ZoneBranchSummaryDTO,
} from "@/lib/location/types";
import {
  DEFAULT_ZONE_PRIORITY,
  MAX_GEOFENCE_RADIUS_KM,
  MAX_ZONE_PRIORITY,
  MIN_GEOFENCE_RADIUS_KM,
  MIN_ZONE_PRIORITY,
  hasUsableCoverage,
  normalizeIndianPincode,
  slugifyZoneId,
  validateAndNormalizePincodes,
  validateGeoFence,
} from "@/lib/location/zoneResolver";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Edit3,
  Loader2,
  MapPin,
  Plus,
  Power,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";

interface ZoneFormState {
  isEditing: boolean;
  zoneId: string;
  merchantId: string;
  name: string;
  city: string;
  priority: string;
  isActive: boolean;
  pincodes: string[];
  pincodeDraft: string;
  useGeoFence: boolean;
  lat: string;
  lng: string;
  radiusKm: string;
}

interface MigrationReport {
  dryRun: boolean;
  summary: {
    totalMerchantsScanned: number;
    createdCount: number;
    plannedCreateCount: number;
    migratedActive: number;
    migratedInactiveNonLive: number;
    needsConfiguration: number;
    skippedExisting: number;
  };
  outcomes: LegacyMigrationMerchantOutcome[];
}

function createEmptyForm(defaultBranch?: ZoneBranchSummaryDTO | null): ZoneFormState {
  return {
    isEditing: false,
    zoneId: "",
    merchantId: defaultBranch?.merchantId ?? "",
    name: "",
    city: defaultBranch?.city ?? "",
    priority: String(DEFAULT_ZONE_PRIORITY),
    isActive: false,
    pincodes: [],
    pincodeDraft: "",
    useGeoFence: false,
    lat: "",
    lng: "",
    radiusKm: "5",
  };
}

export default function AdminDeliveryZonesPage() {
  const { user, claims, claimsReady, loading: authLoading } = useAuth();
  const isSuperAdmin = claimsReady && claims?.super_admin === true;

  const [zones, setZones] = useState<DeliveryZoneRecord[]>([]);
  const [branches, setBranches] = useState<ZoneBranchSummaryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [branchFilter, setBranchFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive" | "needs_config">(
    "all"
  );
  const [search, setSearch] = useState("");

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<ZoneFormState>(() => createEmptyForm());
  const [pincodeError, setPincodeError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Per-row action state
  const [busyZoneId, setBusyZoneId] = useState<string | null>(null);

  // Legacy migration panel state
  const [migrating, setMigrating] = useState(false);
  const [migrationReport, setMigrationReport] = useState<MigrationReport | null>(null);

  const loadData = useCallback(async () => {
    if (!user || !isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/admin/delivery-zones", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load delivery zones");
      }
      setZones(Array.isArray(data.zones) ? data.zones : []);
      setBranches(Array.isArray(data.branches) ? data.branches : []);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load delivery zones";
      setLoadError(msg);
      showToast(msg, "error");
    } finally {
      setLoading(false);
    }
  }, [user, isSuperAdmin]);

  useEffect(() => {
    if (!authLoading && claimsReady) {
      void loadData();
    }
  }, [authLoading, claimsReady, loadData]);

  const branchNameMap = useMemo(() => {
    const map = new Map<string, ZoneBranchSummaryDTO>();
    for (const b of branches) map.set(b.merchantId, b);
    return map;
  }, [branches]);

  const unconfiguredLiveBranches = useMemo(
    () => branches.filter((b) => b.onboardingStatus === "LIVE" && b.activeZones === 0),
    [branches]
  );

  const branchesNeedingAttention = useMemo(
    () => branches.filter((b) => b.requiresConfiguration),
    [branches]
  );

  const filteredZones = useMemo(() => {
    const q = search.trim().toLowerCase();
    return zones.filter((z) => {
      if (branchFilter !== "all" && z.merchantId !== branchFilter) return false;
      if (statusFilter === "active" && !z.isActive) return false;
      if (statusFilter === "inactive" && z.isActive) return false;
      if (statusFilter === "needs_config" && z.configurationStatus !== "NEEDS_CONFIGURATION") {
        return false;
      }
      if (!q) return true;
      const branchName = branchNameMap.get(z.merchantId)?.name ?? "";
      return (
        z.name.toLowerCase().includes(q) ||
        z.zoneId.toLowerCase().includes(q) ||
        z.city.toLowerCase().includes(q) ||
        z.merchantId.toLowerCase().includes(q) ||
        branchName.toLowerCase().includes(q) ||
        z.serviceablePincodes.some((p) => p.includes(q))
      );
    });
  }, [zones, branchFilter, statusFilter, search, branchNameMap]);

  const groupedZones = useMemo(() => {
    const groups = new Map<string, DeliveryZoneRecord[]>();
    for (const z of filteredZones) {
      const list = groups.get(z.merchantId) ?? [];
      list.push(z);
      groups.set(z.merchantId, list);
    }
    return Array.from(groups.entries());
  }, [filteredZones]);

  const openCreateModal = (presetBranch?: ZoneBranchSummaryDTO) => {
    setFormError(null);
    setPincodeError(null);
    setForm(createEmptyForm(presetBranch ?? branches[0] ?? null));
    setModalOpen(true);
  };

  const openEditModal = (zone: DeliveryZoneRecord) => {
    setFormError(null);
    setPincodeError(null);
    setForm({
      isEditing: true,
      zoneId: zone.zoneId,
      merchantId: zone.merchantId,
      name: zone.name,
      city: zone.city,
      priority: String(zone.priority),
      isActive: zone.isActive,
      pincodes: [...zone.serviceablePincodes],
      pincodeDraft: "",
      useGeoFence: zone.geoFence !== null,
      lat: zone.geoFence ? String(zone.geoFence.lat) : "",
      lng: zone.geoFence ? String(zone.geoFence.lng) : "",
      radiusKm: zone.geoFence ? String(zone.geoFence.radiusKm) : "5",
    });
    setModalOpen(true);
  };

  const handleAddPincodes = () => {
    setPincodeError(null);
    const raw = form.pincodeDraft.trim();
    if (!raw) return;

    const parsed = validateAndNormalizePincodes(raw);
    if (!parsed.ok) {
      setPincodeError(parsed.error);
      return;
    }

    const merged = Array.from(new Set([...form.pincodes, ...parsed.pincodes])).sort();
    setForm((prev) => ({ ...prev, pincodes: merged, pincodeDraft: "" }));
  };

  const handleRemovePincode = (pin: string) => {
    setForm((prev) => {
      const nextPins = prev.pincodes.filter((p) => p !== pin);
      const geoCandidate = prev.useGeoFence
        ? { lat: Number(prev.lat), lng: Number(prev.lng), radiusKm: Number(prev.radiusKm) }
        : null;
      const stillUsable = hasUsableCoverage(geoCandidate, nextPins);
      return {
        ...prev,
        pincodes: nextPins,
        isActive: stillUsable ? prev.isActive : false,
      };
    });
  };

  const formGeoValidation = useMemo(() => {
    if (!form.useGeoFence) return { ok: true as const, value: null };
    return validateGeoFence({
      lat: form.lat,
      lng: form.lng,
      radiusKm: form.radiusKm,
    });
  }, [form.useGeoFence, form.lat, form.lng, form.radiusKm]);

  const formHasUsableCoverage = useMemo(() => {
    const geo = formGeoValidation.ok ? formGeoValidation.value : null;
    return hasUsableCoverage(geo, form.pincodes);
  }, [formGeoValidation, form.pincodes]);

  const handleSaveZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setFormError(null);
    setPincodeError(null);

    // If user typed a pincode in the draft box without clicking Add, validate & merge it
    let finalPincodes = [...form.pincodes];
    if (form.pincodeDraft.trim()) {
      const parsed = validateAndNormalizePincodes(form.pincodeDraft);
      if (!parsed.ok) {
        setPincodeError(parsed.error);
        return;
      }
      finalPincodes = Array.from(new Set([...finalPincodes, ...parsed.pincodes])).sort();
    }

    if (form.useGeoFence && !formGeoValidation.ok) {
      setFormError(formGeoValidation.error);
      return;
    }

    const geoFence = form.useGeoFence && formGeoValidation.ok ? formGeoValidation.value : null;
    const usable = hasUsableCoverage(geoFence, finalPincodes);
    if (form.isActive && !usable) {
      setFormError(
        "Cannot activate a zone without valid coverage. Add at least one valid 6-digit pincode or a valid GeoFence."
      );
      return;
    }

    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/admin/delivery-zones", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "upsert_zone",
          zone: {
            zoneId: form.zoneId.trim(),
            merchantId: form.merchantId.trim(),
            name: form.name.trim(),
            city: form.city.trim(),
            priority: Number(form.priority),
            isActive: form.isActive,
            serviceablePincodes: finalPincodes,
            geoFence,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save delivery zone");
      }

      showToast(
        form.isEditing ? "Delivery zone updated" : "Delivery zone created",
        "success"
      );
      setModalOpen(false);
      await loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to save delivery zone";
      setFormError(msg);
      showToast(msg, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (zone: DeliveryZoneRecord) => {
    if (!user) return;
    setBusyZoneId(zone.zoneId);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/admin/delivery-zones", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "toggle_active",
          zoneId: zone.zoneId,
          isActive: !zone.isActive,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update zone status");
      }
      showToast(
        `Zone ${!zone.isActive ? "activated" : "deactivated"}`,
        "success"
      );
      await loadData();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to toggle zone", "error");
    } finally {
      setBusyZoneId(null);
    }
  };

  const handleDeleteZone = async (zone: DeliveryZoneRecord) => {
    if (!user) return;
    const confirmed = window.confirm(
      `Delete delivery zone "${zone.name}" (${zone.zoneId})? Customers in this area may become unserviceable if no other active zone covers them.`
    );
    if (!confirmed) return;

    setBusyZoneId(zone.zoneId);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/admin/delivery-zones", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "delete_zone",
          zoneId: zone.zoneId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete zone");
      }
      showToast(`Deleted zone ${zone.zoneId}`, "success");
      await loadData();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to delete zone", "error");
    } finally {
      setBusyZoneId(null);
    }
  };

  const handleRunLegacyMigration = async (dryRun: boolean) => {
    if (!user) return;
    if (!dryRun) {
      const ok = window.confirm(
        "Apply safe legacy migration? Existing delivery zones will NOT be overwritten. LIVE branches without valid legacy GeoFence or designated serviceable pincodes will be created INACTIVE and flagged NEEDS_CONFIGURATION."
      );
      if (!ok) return;
    }

    setMigrating(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/admin/delivery-zones", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "import_legacy_geofences",
          dryRun,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Legacy migration failed");
      }
      setMigrationReport({
        dryRun: Boolean(data.dryRun),
        summary: data.summary,
        outcomes: Array.isArray(data.outcomes) ? data.outcomes : [],
      });
      showToast(
        dryRun
          ? `Dry run complete (${data.summary?.totalMerchantsScanned ?? 0} branches scanned)`
          : `Migration applied (${data.summary?.createdCount ?? 0} zones created)`,
        "success"
      );
      if (!dryRun) {
        await loadData();
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Legacy migration failed", "error");
    } finally {
      setMigrating(false);
    }
  };

  if (authLoading || !claimsReady) {
    return (
      <>
        <Navbar />
        <main className="flex-1 flex items-center justify-center p-12">
          <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
        </main>
      </>
    );
  }

  if (!isSuperAdmin) {
    return (
      <>
        <Navbar />
        <main className="flex-1 px-4 py-12 max-w-2xl mx-auto w-full text-center">
          <ShieldAlert className="w-12 h-12 mx-auto mb-3 text-red-500" />
          <h1 className="text-xl font-bold mb-2">Super Admin Access Required</h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Only platform Super Admins can view and configure delivery zones.
          </p>
        </main>
      </>
    );
  }

  return (
    <>
      <Navbar />
      <main className="flex-1 px-4 py-6 max-w-6xl mx-auto w-full pb-16 space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <MapPin className="w-6 h-6" style={{ color: "var(--primary)" }} />
              Delivery Zones
            </h1>
            <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
              Manage customer delivery coverage (GeoFence &amp; serviceable pincodes) per branch.
              Strictly separate from Rider Dispatch Groups.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border transition-all hover:opacity-85 disabled:opacity-50"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-xl text-xs font-bold text-white transition-all hover:opacity-95"
              style={{ background: "var(--primary-fill)" }}
            >
              <Plus className="w-4 h-4" /> Create Delivery Zone
            </button>
          </div>
        </div>

        {/* Unconfigured LIVE Branches Warning */}
        {!loading && unconfiguredLiveBranches.length > 0 && (
          <section
            role="alert"
            className="p-4 rounded-xl border space-y-3"
            style={{
              background: "rgba(245, 158, 11, 0.08)",
              borderColor: "rgba(245, 158, 11, 0.4)",
            }}
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <h2 className="font-bold text-sm">
                  {unconfiguredLiveBranches.length} LIVE branch
                  {unconfiguredLiveBranches.length === 1 ? "" : "es"} missing active delivery
                  coverage
                </h2>
                <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                  Branches without an active configured delivery zone are excluded from customer
                  branch resolution and will fail closed once order zone validation is active.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {unconfiguredLiveBranches.map((b) => (
                <button
                  key={b.merchantId}
                  type="button"
                  onClick={() => openCreateModal(b)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all hover:opacity-85"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  <Plus className="w-3.5 h-3.5" style={{ color: "var(--primary)" }} />
                  Configure {b.name} ({b.merchantId})
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Branch Configuration Status Overview */}
        {!loading && branches.length > 0 && (
          <section
            className="p-4 rounded-xl border space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h2 className="font-bold text-sm">
                Branch Coverage Status ({branches.length} branches ·{" "}
                {branchesNeedingAttention.length} needing attention)
              </h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {branches.map((b) => {
                const isLiveUnconfigured =
                  b.onboardingStatus === "LIVE" && b.activeZones === 0;
                return (
                  <div
                    key={b.merchantId}
                    className="p-3 rounded-xl border flex flex-col justify-between gap-2"
                    style={{
                      background: "var(--bg)",
                      borderColor: isLiveUnconfigured
                        ? "rgba(245, 158, 11, 0.55)"
                        : "var(--border)",
                    }}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-sm truncate">{b.name}</p>
                          <p
                            className="text-xs font-mono truncate"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {b.merchantId} {b.city ? `· ${b.city}` : ""}
                          </p>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold flex-shrink-0 ${
                            b.onboardingStatus === "LIVE"
                              ? "bg-emerald-500/15 text-emerald-600"
                              : "bg-gray-500/15 text-gray-500"
                          }`}
                        >
                          {b.onboardingStatus}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span
                          className="px-2 py-0.5 rounded-full font-semibold"
                          style={{
                            background:
                              b.activeZones > 0
                                ? "rgba(0,200,83,0.12)"
                                : "rgba(244,67,54,0.12)",
                            color: b.activeZones > 0 ? "var(--accent)" : "var(--error)",
                          }}
                        >
                          {b.activeZones} active / {b.totalZones} total
                        </span>
                        {b.requiresConfiguration && (
                          <span className="px-2 py-0.5 rounded-full font-bold bg-amber-500/15 text-amber-600">
                            NEEDS CONFIGURATION
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t text-xs" style={{ borderColor: "var(--border)" }}>
                      <button
                        type="button"
                        onClick={() =>
                          setBranchFilter((prev) =>
                            prev === b.merchantId ? "all" : b.merchantId
                          )
                        }
                        className="font-semibold hover:underline"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {branchFilter === b.merchantId ? "Show all branches" : "Filter zones"}
                      </button>
                      <button
                        type="button"
                        onClick={() => openCreateModal(b)}
                        className="font-semibold hover:underline"
                        style={{ color: "var(--primary)" }}
                      >
                        + Add Zone
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Safe Legacy Migration Controls */}
        <section
          className="p-4 rounded-xl border space-y-3"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-bold text-sm flex items-center gap-2">
                <Database className="w-4 h-4" style={{ color: "var(--primary)" }} />
                Safe Legacy Geo-Fence Migration
              </h2>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                Imports verified legacy <code>merchants.geoFence</code> coverage without overwriting
                existing zones. Never infers coverage from <code>billing.pincode</code> or LIVE
                status alone.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={migrating}
                onClick={() => void handleRunLegacyMigration(true)}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-semibold border transition-all hover:opacity-85 disabled:opacity-50"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              >
                {migrating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Preview Migration (Dry Run)
              </button>
              <button
                type="button"
                disabled={migrating}
                onClick={() => void handleRunLegacyMigration(false)}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-bold text-white transition-all hover:opacity-95 disabled:opacity-50"
                style={{ background: "var(--primary-fill)" }}
              >
                Apply Safe Migration
              </button>
            </div>
          </div>

          {migrationReport && (
            <div className="pt-3 border-t space-y-3" style={{ borderColor: "var(--border)" }}>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="px-2.5 py-1 rounded-full font-bold bg-blue-500/15 text-blue-600">
                  {migrationReport.dryRun ? "DRY RUN PREVIEW" : "APPLIED"}
                </span>
                <span className="px-2.5 py-1 rounded-full font-semibold" style={{ background: "var(--bg)" }}>
                  Scanned: {migrationReport.summary.totalMerchantsScanned}
                </span>
                <span className="px-2.5 py-1 rounded-full font-semibold bg-emerald-500/15 text-emerald-600">
                  Active: {migrationReport.summary.migratedActive}
                </span>
                <span className="px-2.5 py-1 rounded-full font-semibold bg-amber-500/15 text-amber-600">
                  Needs Config: {migrationReport.summary.needsConfiguration}
                </span>
                <span className="px-2.5 py-1 rounded-full font-semibold" style={{ background: "var(--bg)" }}>
                  Skipped Existing: {migrationReport.summary.skippedExisting}
                </span>
              </div>
              {migrationReport.outcomes.length > 0 && (
                <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--border)" }}>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b" style={{ borderColor: "var(--border)", background: "var(--bg)" }}>
                        <th className="p-2.5 font-semibold">Branch</th>
                        <th className="p-2.5 font-semibold">Status</th>
                        <th className="p-2.5 font-semibold">Outcome</th>
                        <th className="p-2.5 font-semibold">Zone Active?</th>
                        <th className="p-2.5 font-semibold">Audit Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {migrationReport.outcomes.map((o) => (
                        <tr key={o.merchantId} className="border-b last:border-0" style={{ borderColor: "var(--border)" }}>
                          <td className="p-2.5 font-mono">{o.merchantId}</td>
                          <td className="p-2.5">{o.onboardingStatus}</td>
                          <td className="p-2.5 font-semibold">{o.outcome}</td>
                          <td className="p-2.5">{o.isActive ? "Yes" : "No"}</td>
                          <td className="p-2.5" style={{ color: "var(--text-secondary)" }}>
                            {o.notes.join(" ")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Filters */}
        <div className="flex flex-wrap gap-3">
          <select
            aria-label="Filter by branch"
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            className="min-h-[40px] px-3 rounded-lg border text-xs font-semibold"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <option value="all">All Branches</option>
            {branches.map((b) => (
              <option key={b.merchantId} value={b.merchantId}>
                {b.name} ({b.merchantId})
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as "all" | "active" | "inactive" | "needs_config")
            }
            className="min-h-[40px] px-3 rounded-lg border text-xs font-semibold"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <option value="all">All Statuses</option>
            <option value="active">Active Only</option>
            <option value="inactive">Inactive Only</option>
            <option value="needs_config">Needs Configuration</option>
          </select>

          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search zone, city, merchantId, or pincode..."
            className="flex-1 min-w-[220px] min-h-[40px] px-3 rounded-lg border text-xs"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          />
        </div>

        {/* Zones List */}
        {loading ? (
          <div className="flex justify-center py-16">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
          </div>
        ) : loadError ? (
          <div
            className="p-8 rounded-xl border text-center space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <AlertTriangle className="w-10 h-10 mx-auto text-red-500" />
            <p className="font-semibold text-sm">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadData()}
              className="px-4 py-2 rounded-lg text-xs font-bold text-white"
              style={{ background: "var(--primary-fill)" }}
            >
              Retry
            </button>
          </div>
        ) : groupedZones.length === 0 ? (
          <div
            className="p-12 rounded-xl border text-center space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <MapPin className="w-12 h-12 mx-auto opacity-30" style={{ color: "var(--text-secondary)" }} />
            <h3 className="font-bold text-base">No delivery zones found</h3>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Create a delivery zone or run the Safe Legacy Migration dry run above.
            </p>
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold text-white"
              style={{ background: "var(--primary-fill)" }}
            >
              <Plus className="w-4 h-4" /> Create First Delivery Zone
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {groupedZones.map(([merchantId, branchZones]) => {
              const branch = branchNameMap.get(merchantId);
              return (
                <section key={merchantId} className="space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <h2 className="font-bold text-base flex items-center gap-2">
                      <span>{branch?.name ?? merchantId}</span>
                      <span
                        className="text-xs font-mono font-normal"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        ({merchantId})
                      </span>
                    </h2>
                    <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      {branchZones.length} zone{branchZones.length === 1 ? "" : "s"}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {branchZones.map((zone) => {
                      const isBusy = busyZoneId === zone.zoneId;
                      return (
                        <article
                          key={zone.zoneId}
                          className="p-4 rounded-xl border flex flex-col justify-between gap-3"
                          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h3 className="font-bold text-sm truncate">{zone.name}</h3>
                                <p
                                  className="text-xs font-mono truncate"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  {zone.zoneId} · {zone.city} · Priority {zone.priority}
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-1 justify-end flex-shrink-0">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    zone.isActive
                                      ? "bg-emerald-500/15 text-emerald-600"
                                      : "bg-gray-500/15 text-gray-500"
                                  }`}
                                >
                                  {zone.isActive ? "ACTIVE" : "INACTIVE"}
                                </span>
                                {zone.configurationStatus === "NEEDS_CONFIGURATION" ? (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-600">
                                    NEEDS CONFIG
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/10 text-blue-600 inline-flex items-center gap-0.5">
                                    <CheckCircle2 className="w-3 h-3" /> Configured
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Coverage details */}
                            <div className="space-y-1.5 text-xs">
                              <div>
                                <span className="font-semibold">Pincodes: </span>
                                {zone.serviceablePincodes.length === 0 ? (
                                  <span style={{ color: "var(--text-secondary)" }}>None</span>
                                ) : (
                                  <div className="flex flex-wrap gap-1 mt-1">
                                    {zone.serviceablePincodes.map((pin) => (
                                      <span
                                        key={pin}
                                        className="px-2 py-0.5 rounded-md font-mono text-[11px] border"
                                        style={{
                                          background: "var(--bg)",
                                          borderColor: "var(--border)",
                                        }}
                                      >
                                        {pin}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div>
                                <span className="font-semibold">GeoFence: </span>
                                {zone.geoFence ? (
                                  <span className="font-mono" style={{ color: "var(--text-secondary)" }}>
                                    {zone.geoFence.lat}, {zone.geoFence.lng} · {zone.geoFence.radiusKm} km
                                  </span>
                                ) : (
                                  <span style={{ color: "var(--text-secondary)" }}>Not set</span>
                                )}
                              </div>
                              {zone.migrationNotes && zone.migrationNotes.length > 0 && (
                                <p className="text-[11px] p-2 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-300">
                                  {zone.migrationNotes.join(" ")}
                                </p>
                              )}
                            </div>
                          </div>

                          <div
                            className="flex items-center justify-between gap-2 pt-3 border-t"
                            style={{ borderColor: "var(--border)" }}
                          >
                            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                              Source: {zone.source}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleActive(zone)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all hover:opacity-85 disabled:opacity-50"
                                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                                title={zone.isActive ? "Deactivate zone" : "Activate zone"}
                              >
                                {isBusy ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Power className="w-3.5 h-3.5" />
                                )}
                                {zone.isActive ? "Deactivate" : "Activate"}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openEditModal(zone)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all hover:opacity-85 disabled:opacity-50"
                                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                              >
                                <Edit3 className="w-3.5 h-3.5" /> Edit
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDeleteZone(zone)}
                                className="inline-flex items-center justify-center p-1.5 rounded-lg text-red-500 border hover:bg-red-500/10 disabled:opacity-50"
                                style={{ borderColor: "var(--border)" }}
                                aria-label={`Delete zone ${zone.name}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </main>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <Modal
          isOpen={true}
          onClose={() => {
            if (!saving) setModalOpen(false);
          }}
          title={form.isEditing ? `Edit Zone: ${form.zoneId}` : "Create Delivery Zone"}
        >
          <form onSubmit={handleSaveZone} className="space-y-4">
            {/* Branch selector */}
            <div>
              <label htmlFor="zone-merchant" className="block text-xs font-semibold mb-1">
                Branch (Merchant) *
              </label>
              <select
                id="zone-merchant"
                required
                disabled={form.isEditing}
                value={form.merchantId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  const branch = branchNameMap.get(nextId);
                  setForm((prev) => ({
                    ...prev,
                    merchantId: nextId,
                    city: prev.city || branch?.city || "",
                  }));
                }}
                className="w-full min-h-[42px] px-3 rounded-lg border text-sm disabled:opacity-60"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              >
                <option value="">Select a branch...</option>
                {branches.map((b) => (
                  <option key={b.merchantId} value={b.merchantId}>
                    {b.name} ({b.merchantId}) — {b.onboardingStatus}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="zone-name" className="block text-xs font-semibold mb-1">
                  Zone Name *
                </label>
                <input
                  id="zone-name"
                  type="text"
                  required
                  maxLength={80}
                  value={form.name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setForm((prev) => ({
                      ...prev,
                      name: val,
                      zoneId: prev.isEditing ? prev.zoneId : slugifyZoneId(val),
                    }));
                  }}
                  placeholder="e.g. Begusarai Town Central"
                  className="w-full min-h-[42px] px-3 rounded-lg border text-sm"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                />
              </div>
              <div>
                <label htmlFor="zone-id" className="block text-xs font-semibold mb-1">
                  Zone ID *
                </label>
                <input
                  id="zone-id"
                  type="text"
                  required
                  disabled={form.isEditing}
                  value={form.zoneId}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, zoneId: slugifyZoneId(e.target.value) }))
                  }
                  placeholder="begusarai-central"
                  className="w-full min-h-[42px] px-3 rounded-lg border text-sm font-mono disabled:opacity-60"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="zone-city" className="block text-xs font-semibold mb-1">
                  City *
                </label>
                <input
                  id="zone-city"
                  type="text"
                  required
                  maxLength={80}
                  value={form.city}
                  onChange={(e) => setForm((prev) => ({ ...prev, city: e.target.value }))}
                  placeholder="e.g. Begusarai"
                  className="w-full min-h-[42px] px-3 rounded-lg border text-sm"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                />
              </div>
              <div>
                <label htmlFor="zone-priority" className="block text-xs font-semibold mb-1">
                  Priority ({MIN_ZONE_PRIORITY}–{MAX_ZONE_PRIORITY})
                </label>
                <input
                  id="zone-priority"
                  type="number"
                  min={MIN_ZONE_PRIORITY}
                  max={MAX_ZONE_PRIORITY}
                  step={1}
                  value={form.priority}
                  onChange={(e) => setForm((prev) => ({ ...prev, priority: e.target.value }))}
                  className="w-full min-h-[42px] px-3 rounded-lg border text-sm"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                />
              </div>
            </div>

            {/* Pincode Chip Input */}
            <div className="space-y-2">
              <label htmlFor="zone-pincode-input" className="block text-xs font-semibold">
                Serviceable Pincodes (6-digit Indian pincodes)
              </label>
              <div className="flex gap-2">
                <input
                  id="zone-pincode-input"
                  type="text"
                  inputMode="numeric"
                  value={form.pincodeDraft}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, pincodeDraft: e.target.value }));
                    if (pincodeError) setPincodeError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddPincodes();
                    }
                  }}
                  placeholder="e.g. 851101 or 851101, 851112"
                  className="flex-1 min-h-[42px] px-3 rounded-lg border text-sm font-mono"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                />
                <button
                  type="button"
                  onClick={handleAddPincodes}
                  className="min-h-[42px] px-4 rounded-lg text-xs font-bold border"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  Add
                </button>
              </div>
              {pincodeError && (
                <p role="alert" className="text-xs text-red-500">
                  {pincodeError}
                </p>
              )}
              {form.pincodes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {form.pincodes.map((pin) => (
                    <span
                      key={pin}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-mono border"
                      style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                    >
                      {pin}
                      <button
                        type="button"
                        onClick={() => handleRemovePincode(pin)}
                        aria-label={`Remove pincode ${pin}`}
                        className="hover:text-red-500"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Optional GeoFence */}
            <div
              className="p-3 rounded-xl border space-y-3"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.useGeoFence}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, useGeoFence: e.target.checked }))
                  }
                />
                Configure GeoFence Radius Coverage
              </label>

              {form.useGeoFence && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="zone-lat" className="block text-[11px] font-semibold mb-1">
                      Latitude
                    </label>
                    <input
                      id="zone-lat"
                      type="number"
                      step="any"
                      value={form.lat}
                      onChange={(e) => setForm((prev) => ({ ...prev, lat: e.target.value }))}
                      placeholder="25.4182"
                      className="w-full min-h-[38px] px-2.5 rounded-lg border text-xs font-mono"
                      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                    />
                  </div>
                  <div>
                    <label htmlFor="zone-lng" className="block text-[11px] font-semibold mb-1">
                      Longitude
                    </label>
                    <input
                      id="zone-lng"
                      type="number"
                      step="any"
                      value={form.lng}
                      onChange={(e) => setForm((prev) => ({ ...prev, lng: e.target.value }))}
                      placeholder="86.1272"
                      className="w-full min-h-[38px] px-2.5 rounded-lg border text-xs font-mono"
                      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                    />
                  </div>
                  <div>
                    <label htmlFor="zone-radius" className="block text-[11px] font-semibold mb-1">
                      Radius ({MIN_GEOFENCE_RADIUS_KM}–{MAX_GEOFENCE_RADIUS_KM} km)
                    </label>
                    <input
                      id="zone-radius"
                      type="number"
                      step="0.5"
                      min={MIN_GEOFENCE_RADIUS_KM}
                      max={MAX_GEOFENCE_RADIUS_KM}
                      value={form.radiusKm}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, radiusKm: e.target.value }))
                      }
                      placeholder="8"
                      className="w-full min-h-[38px] px-2.5 rounded-lg border text-xs font-mono"
                      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                    />
                  </div>
                </div>
              )}
              {form.useGeoFence && !formGeoValidation.ok && (
                <p className="text-xs text-red-500">{formGeoValidation.error}</p>
              )}
            </div>

            {/* Active toggle */}
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  disabled={!formHasUsableCoverage && !normalizeIndianPincode(form.pincodeDraft)}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, isActive: e.target.checked }))
                  }
                />
                Zone Active (enabled for customer branch resolution)
              </label>
              {!formHasUsableCoverage && (
                <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Add at least one valid 6-digit pincode or valid GeoFence to activate this zone.
                </p>
              )}
            </div>

            {formError && (
              <p role="alert" className="text-xs font-medium text-red-500">
                {formError}
              </p>
            )}

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalOpen(false)}
                className="flex-1 min-h-[44px] rounded-xl text-sm font-semibold border"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex-1 min-h-[44px] rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50"
                style={{ background: "var(--primary-fill)" }}
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save Zone"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
