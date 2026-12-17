"use client";

import { useEffect, useState } from "react";
import { WithRoleGuard } from "@/lib/components/auth/WithRoleGuard";
import { MerchantProvider, useMerchant } from "@/lib/contexts/MerchantContext";
import { useAuth } from "@/lib/contexts/AuthContext";
import {
  fetchKitchenBranchIdentity,
  type KitchenBranchIdentity,
} from "@/lib/api/kitchen";
import { Building2, LogOut, ShieldCheck } from "lucide-react";

function KitchenHeader() {
  const { user, claims, logout } = useAuth();
  const { merchantId } = useMerchant();
  const [branch, setBranch] = useState<KitchenBranchIdentity | null>(null);

  useEffect(() => {
    let active = true;
    if (!user) return;

    const isSuperAdmin = Boolean(claims?.super_admin);
    user
      .getIdToken()
      .then((idToken) =>
        fetchKitchenBranchIdentity({
          idToken,
          // Non-super-admins rely solely on server-verified token claims (never client params)
          merchantId: isSuperAdmin ? merchantId : undefined,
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
      <div className="flex items-center gap-3 min-w-0">
        <h1 className="text-lg md:text-xl font-bold whitespace-nowrap" style={{ color: "var(--primary)" }}>
          Gangaram Kitchen
        </h1>

        {branch && (
          <div
            className="flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border min-w-0"
            style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
            title={`Authorized branch: ${branch.merchantId}`}
          >
            <Building2 className="w-3.5 h-3.5 flex-shrink-0" style={{ color: "var(--primary)" }} />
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
            style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text-secondary)" }}
          >
            <ShieldCheck className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
            {roleLabel}
          </span>
        )}
        <button
          type="button"
          onClick={() => void logout()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border hover:opacity-80 transition-opacity"
          style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text-secondary)" }}
          aria-label="Sign out of Kitchen"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </header>
  );
}

export default function KitchenLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <WithRoleGuard routeType="kitchen">
      {/* Wrap the kitchen module in the MerchantProvider to securely scope
      API calls to the logged-in staff member's assigned restaurant. */}
      <MerchantProvider>
        <div className="min-h-screen bg-[var(--bg)] flex flex-col">
          <KitchenHeader />

          <main className="flex-1 p-4 md:p-6 overflow-hidden">
            {children}
          </main>
        </div>
      </MerchantProvider>
    </WithRoleGuard>
  );
}
