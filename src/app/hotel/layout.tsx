"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { collection, getDocs, limit, query } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { WithRoleGuard } from "@/lib/components/auth/WithRoleGuard";
import { MerchantProvider, useMerchant } from "@/lib/contexts/MerchantContext";
import { useAuth } from "@/lib/contexts";
import {
  AlertCircle,
  Bell,
  Building2,
  LayoutDashboard,
  LineChart,
  LogOut,
  Megaphone,
  Menu,
  MenuSquare,
  Package,
  Settings,
  Star,
  Store,
  Tag,
  Users,
  X,
} from "lucide-react";

const sidebarLinks = [
  { href: "/hotel", label: "Dashboard", icon: LayoutDashboard },
  { href: "/hotel/branch", label: "Branch Management", icon: Store },
  { href: "/hotel/menu", label: "Menu Editor", icon: MenuSquare },
  { href: "/hotel/orders", label: "Order History", icon: Package },
  { href: "/hotel/marketing", label: "Marketing Center", icon: Megaphone },
  { href: "/hotel/staff", label: "Staff Directory", icon: Users },
  { href: "/hotel/analytics", label: "Analytics", icon: LineChart },
  { href: "/hotel/coupons", label: "Coupons", icon: Tag },
  { href: "/hotel/reviews", label: "Reviews", icon: Star },
  { href: "/hotel/notifications", label: "Notifications", icon: Bell },
  { href: "/hotel/settings", label: "Settings", icon: Settings },
];

interface BranchOption {
  merchantId: string;
  name: string;
  city: string;
}

function HotelAdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { logout } = useAuth();
  const {
    merchantId,
    isSuperAdmin,
    hasFixedMerchantClaim,
    selectBranchForSuperAdmin,
  } = useMerchant();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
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
    <div className="min-h-screen bg-[var(--bg)] flex flex-col md:flex-row">
      {/* Mobile Header */}
      <div className="md:hidden flex items-center justify-between p-4 bg-[var(--surface)] border-b border-[var(--border)] sticky top-0 z-50">
        <div className="flex items-center gap-2 font-bold text-lg">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white text-xs font-bold"
            style={{ background: "var(--accent)" }}
          >
            H
          </div>
          <span>Hotel Admin</span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className="p-2"
          aria-label="Toggle navigation menu"
        >
          {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </div>

      {/* Sidebar */}
      <aside
        className={`${
          mobileMenuOpen ? "fixed inset-0 z-40 pt-16 flex flex-col" : "hidden"
        } md:flex md:flex-col md:w-64 flex-shrink-0 border-r border-[var(--border)] bg-[var(--surface)]`}
      >
        {/* Desktop Logo */}
        <div className="hidden md:flex items-center gap-3 p-6 border-b border-[var(--border)]">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-bold"
            style={{ background: "var(--accent)" }}
          >
            H
          </div>
          <span className="font-bold text-lg">Hotel Admin</span>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
          {sidebarLinks.map((link) => {
            const isActive = pathname === link.href;
            const Icon = link.icon;
            return (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${
                  isActive
                    ? "bg-[rgba(0,200,83,0.1)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg)] hover:text-[var(--text)]"
                }`}
              >
                <Icon className="w-5 h-5" />
                {link.label}
              </Link>
            );
          })}
        </nav>

        {/* Bottom Actions */}
        <div className="p-4 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={logout}
            className="flex items-center gap-3 px-3 py-2.5 w-full rounded-lg text-sm font-medium text-red-500 hover:bg-red-50 transition-colors"
          >
            <LogOut className="w-5 h-5" />
            Logout
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {showBranchSelector && (
          <header
            className="px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3 border-b"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Building2 className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
              <span>Super Admin Branch Scope</span>
            </div>
            <label className="flex items-center gap-2 text-xs">
              <span className="sr-only">Select branch</span>
              <select
                aria-label="Select branch"
                value={merchantId ?? ""}
                onChange={(e) => selectBranchForSuperAdmin(e.target.value || null)}
                disabled={branchesLoading}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border text-sm"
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
          </header>
        )}

        <main className="flex-1 overflow-y-auto">
          {!merchantId ? (
            <div className="p-6 md:p-10 max-w-xl mx-auto">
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
                <h1 className="text-xl font-bold heading-tight">
                  No branch assigned to your account
                </h1>
                <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  {showBranchSelector
                    ? "Select a branch from the Super Admin branch selector above to open its Hotel Admin portal."
                    : "Your account does not have a valid branch assignment. Please ask a platform administrator to assign your merchant branch before accessing Hotel Admin."}
                </p>
              </div>
            </div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}

export default function HotelAdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <WithRoleGuard routeType="hotel">
      <MerchantProvider>
        <HotelAdminShell>{children}</HotelAdminShell>
      </MerchantProvider>
    </WithRoleGuard>
  );
}
