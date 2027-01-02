"use client";

import { Fragment, useEffect, useState } from "react";
import { WithRoleGuard } from "@/lib/components/auth/WithRoleGuard";
import { MerchantProvider, useMerchant } from "@/lib/contexts/MerchantContext";
import { useAuth } from "@/lib/contexts/AuthContext";
import {
  fetchSuperAdminBranches,
  formatSuperAdminBranchLabel,
  type SuperAdminBranchOption,
} from "@/lib/auth/superAdminBranches";
import {
  fetchKitchenBranchIdentity,
  type KitchenBranchIdentity,
} from "@/lib/api/kitchen";
import { AlertCircle, Building2, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import { showToast } from "@/lib/components/common/Toast";

function KitchenHeader({
  branches,
  branchesLoading,
  branchesError,
  onRetryBranches,
}: {
  branches: SuperAdminBranchOption[];
  branchesLoading: boolean;
  branchesError: string | null;
  onRetryBranches: () => void;
}) {
  const { user, claims, claimsReady, logout } = useAuth();
  const {
    merchantId,
    isSuperAdmin,
    selectBranchForSuperAdmin,
  } = useMerchant();
  const [branch, setBranch] = useState<KitchenBranchIdentity | null>(null);

  const showBranchSelector = isSuperAdmin;

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      showToast("Could not complete sign out. Please try again.", "error");
    }
  };

  useEffect(() => {
    let active = true;
    if (!claimsReady || !user || !merchantId) {
      setBranch(null);
      return;
    }

    const isSuper = Boolean(claims?.super_admin);
    user
      .getIdToken()
      .then((idToken) =>
        fetchKitchenBranchIdentity({
          idToken,
          // Non-super-admins rely solely on server-verified token claims (never client params)
          merchantId: isSuper ? merchantId : undefined,
        })
      )
      .then((identity) => {
        if (active) setBranch(identity);
      })
      .catch(() => {
        if (active) setBranch(null);
      });

    return () => {
      active = false;
    };
  }, [user, claimsReady, claims?.super_admin, merchantId]);

  const roleLabel =
    branch?.role === "super_admin"
      ? "Super Admin"
      : branch?.role === "hotel_admin"
        ? "Branch Manager"
        : isSuperAdmin
          ? "Super Admin"
          : "Kitchen Staff";

  const matchedBranchOption = merchantId
    ? branches.find((b) => b.merchantId === merchantId) ?? null
    : null;
  const displayBranch =
    branch ??
    (matchedBranchOption
      ? {
          merchantId: matchedBranchOption.merchantId,
          name: matchedBranchOption.name,
          city: matchedBranchOption.city,
          isOnline: matchedBranchOption.isOnline,
        }
      : null);

  return (
    <header
      className="px-4 md:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3"
      style={{ background: "var(--surface)", borderBottom: "1px solid var(--border)" }}
    >
      <div className="flex items-center gap-3 min-w-0 flex-wrap">
        <h1
          className="text-lg md:text-xl font-bold whitespace-nowrap"
          style={{ color: "var(--primary)" }}
        >
          Gangaram Kitchen
        </h1>

        {showBranchSelector && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs">
              <span className="sr-only">Select branch</span>
              <select
                aria-label="Select branch"
                value={merchantId ?? ""}
                onChange={(e) => selectBranchForSuperAdmin(e.target.value || null)}
                disabled={branchesLoading}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-semibold"
                style={{
                  background: "var(--bg)",
                  color: "var(--text)",
                  borderColor: "var(--border)",
                }}
              >
                <option value="">
                  {branchesLoading ? "Loading branches..." : "-- Select a branch --"}
                </option>
                {branches.map((b) => (
                  <option key={b.merchantId} value={b.merchantId}>
                    {formatSuperAdminBranchLabel(b)}
                  </option>
                ))}
              </select>
            </label>
            {branchesError && (
              <div role="alert" className="inline-flex items-center gap-1.5 text-xs" style={{ color: "var(--error)" }}>
                <span>{branchesError}</span>
                <button
                  type="button"
                  onClick={onRetryBranches}
                  className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg border font-semibold hover:opacity-85"
                  style={{
                    background: "var(--bg)",
                    borderColor: "var(--border)",
                    color: "var(--text)",
                  }}
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Retry
                </button>
              </div>
            )}
          </div>
        )}

        {displayBranch && (
          <div
            className="flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border min-w-0"
            style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
            title={`Authorized branch: ${displayBranch.merchantId}`}
          >
            <Building2
              className="w-3.5 h-3.5 flex-shrink-0"
              style={{ color: "var(--primary)" }}
            />
            <span className="truncate max-w-[180px] sm:max-w-[260px]">
              {displayBranch.name}
              {displayBranch.city ? ` • ${displayBranch.city}` : ""}
            </span>
            <span
              className={`w-2 h-2 rounded-full flex-shrink-0 ${
                displayBranch.isOnline ? "bg-emerald-500" : "bg-amber-500"
              }`}
              title={displayBranch.isOnline ? "Storefront Online" : "Storefront Offline"}
            />
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        {displayBranch && (
          <span
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold border"
            style={{
              background: "var(--bg)",
              borderColor: "var(--border)",
              color: "var(--text-secondary)",
            }}
          >
            <ShieldCheck className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
            {roleLabel}
          </span>
        )}
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border hover:opacity-80 transition-opacity"
          style={{
            background: "var(--bg)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
          aria-label="Sign out of Kitchen"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </header>
  );
}

function KitchenShell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { merchantId, isSuperAdmin } = useMerchant();
  const [branches, setBranches] = useState<SuperAdminBranchOption[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [branchesError, setBranchesError] = useState<string | null>(null);
  const [branchesReloadNonce, setBranchesReloadNonce] = useState(0);

  const showBranchSelector = isSuperAdmin;

  useEffect(() => {
    if (!showBranchSelector || !user) return;
    let active = true;
    const controller = new AbortController();
    setBranchesLoading(true);
    setBranchesError(null);

    void fetchSuperAdminBranches({
      getIdToken: () => user.getIdToken(),
      signal: controller.signal,
    }).then((result) => {
      if (!active || controller.signal.aborted) return;
      if (result.ok) {
        setBranches(result.branches);
        setBranchesError(null);
      } else {
        setBranches([]);
        setBranchesError(result.message);
      }
      setBranchesLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [showBranchSelector, user, branchesReloadNonce]);

  return (
    <div className="min-h-screen bg-[var(--bg)] flex flex-col">
      <KitchenHeader
        branches={branches}
        branchesLoading={branchesLoading}
        branchesError={branchesError}
        onRetryBranches={() => setBranchesReloadNonce((n) => n + 1)}
      />

      <main className="flex-1 p-4 md:p-6 overflow-hidden">
        {!merchantId ? (
          <div className="p-6 max-w-xl mx-auto">
            <div
              role="alert"
              className="p-6 rounded-2xl text-center space-y-3"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              <AlertCircle
                className="w-12 h-12 mx-auto"
                style={{ color: "var(--warning)" }}
                aria-hidden="true"
              />
              <h2 className="text-xl font-bold heading-tight">
                No branch assigned to your account
              </h2>
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                {showBranchSelector
                  ? "Select a branch from the header selector above to open its live Kitchen queue."
                  : "Your account does not have a valid branch assignment. Please ask an administrator to assign your merchant branch before operating the Kitchen display."}
              </p>
            </div>
          </div>
        ) : (
          <Fragment key={merchantId}>{children}</Fragment>
        )}
      </main>
    </div>
  );
}

export default function KitchenLayout({ children }: { children: React.ReactNode }) {
  return (
    <WithRoleGuard routeType="kitchen">
      <MerchantProvider>
        <KitchenShell>{children}</KitchenShell>
      </MerchantProvider>
    </WithRoleGuard>
  );
}
