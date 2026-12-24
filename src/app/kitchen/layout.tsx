"use client";

import { useEffect, useState } from "react";
import { collection, getDocs, limit, query } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { WithRoleGuard } from "@/lib/components/auth/WithRoleGuard";
import { MerchantProvider, useMerchant } from "@/lib/contexts/MerchantContext";
import { useAuth } from "@/lib/contexts/AuthContext";
import {
  fetchKitchenBranchIdentity,
  type KitchenBranchIdentity,
} from "@/lib/api/kitchen";
import { AlertCircle, Building2, LogOut, ShieldCheck } from "lucide-react";

interface BranchOption {
  merchantId: string;
  name: string;
  city: string;
}

function KitchenHeader({
  branches,
  branchesLoading,
}: {
  branches: BranchOption[];
  branchesLoading: boolean;
}) {
  const { user, claims, logout } = useAuth();
  const {
    merchantId,
    isSuperAdmin,
    hasFixedMerchantClaim,
    selectBranchForSuperAdmin,
  } = useMerchant();
  const [branch, setBranch] = useState<KitchenBranchIdentity | null>(null);

  const showBranchSelector = isSuperAdmin && !hasFixedMerchantClaim;

  useEffect(() => {
    let active = true;
    if (!user || !merchantId) {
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
  }, [user, claims?.super_admin, merchantId]);

  const roleLabel =
    branch?.role === "super_admin"
      ? "Super Admin"
      : branch?.role === "hotel_admin"
        ? "Branch Manager"
        : "Kitchen Staff";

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
                  {b.name}
                  {b.city ? ` (${b.city})` : ""} — {b.merchantId}
                </option>
              ))}
            </select>
          </label>
        )}

        {branch && (
          <div
            className="flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border min-w-0"
            style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
            title={`Authorized branch: ${branch.merchantId}`}
          >
            <Building2
              className="w-3.5 h-3.5 flex-shrink-0"
              style={{ color: "var(--primary)" }}
            />
            <span className="truncate max-w-[180px] sm:max-w-[260px]">
              {branch.name}
              {branch.city ? ` • ${branch.city}` : ""}
            </span>
            <span
              className={`w-2 h-2 rounded-full flex-shrink-0 ${
                branch.isOnline ? "bg-emerald-500" : "bg-amber-500"
              }`}
              title={branch.isOnline ? "Storefront Online" : "Storefront Offline"}
            />
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        {branch && (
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
          onClick={() => void logout()}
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
  const { merchantId, isSuperAdmin, hasFixedMerchantClaim } = useMerchant();
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);

  const showBranchSelector = isSuperAdmin && !hasFixedMerchantClaim;

  useEffect(() => {
    if (!showBranchSelector) return;
    let active = true;
    setBranchesLoading(true);
    void (async () => {
      try {
        const db = getFirebaseFirestore();
        const snap = await getDocs(query(collection(db, "storefronts"), limit(200)));
        if (!active) return;
        const list: BranchOption[] = snap.docs
          .map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              merchantId: typeof data.merchantId === "string" && data.merchantId ? data.merchantId : d.id,
              name: typeof data.name === "string" && data.name.trim() ? data.name.trim() : d.id,
              city: typeof data.city === "string" ? data.city.trim() : "",
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name));
        setBranches(list);
      } catch {
        if (active) setBranches([]);
      } finally {
        if (active) setBranchesLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [showBranchSelector]);

  return (
    <div className="min-h-screen bg-[var(--bg)] flex flex-col">
      <KitchenHeader branches={branches} branchesLoading={branchesLoading} />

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
          children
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
