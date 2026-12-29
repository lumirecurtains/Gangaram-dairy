"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { updateProfile } from "firebase/auth";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth, useTheme } from "@/lib/contexts";
import {
  getAccessibleDashboards,
  getRoleBadgeColor,
  getRoleLabel,
} from "@/lib/auth/tokenClaimsHelper";
import {
  MAX_PROFILE_NAME_LENGTH,
  getActiveStaffRoles,
  reconcileAuthDisplayName,
  syncProfileName,
  validateProfileName,
} from "@/lib/profile/profileHelpers";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { Skeleton } from "@/lib/components/common/Skeleton";
import { showToast } from "@/lib/components/common/Toast";
import { AddressSelector } from "@/lib/components/address/AddressSelector";
import type { AddressData } from "@/lib/components/address/AddressForm";
import {
  extractLegacyAddressDraft,
  normalizeSavedAddresses,
  removeSavedAddress,
  setDefaultSavedAddress,
  upsertSavedAddress,
  type SavedAddress,
  type SavedAddressInput,
} from "@/lib/address/addressHelpers";
import { LoyaltyWalletCard } from "@/lib/components/profile/LoyaltyWalletCard";
import {
  LogOut,
  Moon,
  Sun,
  Save,
  Loader2,
  Package,
  Bell,
  ChevronRight,
  LayoutDashboard,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";

export default function ProfilePage() {
  const { user, claims, loading: authLoading, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const router = useRouter();
  const [name, setName] = useState("");
  const [savedName, setSavedName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [authSyncPending, setAuthSyncPending] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [legacyAddressDraft, setLegacyAddressDraft] = useState<SavedAddressInput | null>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login?redirect=" + encodeURIComponent("/profile"));
    }
  }, [authLoading, user, router]);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    setLoaded(false);

    const loadProfile = async () => {
      try {
        const db = getFirebaseFirestore();
        const snap = await getDoc(doc(db, "users", user.uid));
        if (!active) return;

        let firestoreName = "";
        if (snap.exists()) {
          const data = snap.data() as Record<string, unknown>;
          firestoreName = typeof data.name === "string" ? data.name.trim() : "";

          const normalized = normalizeSavedAddresses(data.addresses);
          setSavedAddresses(normalized);
          setSelectedAddressId(normalized[0]?.id ?? null);
          setLegacyAddressDraft(extractLegacyAddressDraft(data));
        } else {
          setSavedAddresses([]);
          setSelectedAddressId(null);
          setLegacyAddressDraft(null);
        }

        const initialName = firestoreName || user.displayName?.trim() || "";
        setName(initialName);
        setSavedName(initialName);

        // Approved best-effort silent background Auth name reconciliation
        if (firestoreName) {
          void reconcileAuthDisplayName({
            firestoreName,
            authDisplayName: user.displayName,
            updateAuthDisplayName: (nextName) =>
              updateProfile(user, { displayName: nextName }),
            refreshIdToken: async () => {
              await user.getIdToken(true);
            },
          });
        }
      } catch (err) {
        if (!active) return;
        console.error("Failed to load profile:", err);
        const fallbackName = user.displayName?.trim() || "";
        setName(fallbackName);
        setSavedName(fallbackName);
        showToast("Could not load saved profile details", "error");
      } finally {
        if (active) setLoaded(true);
      }
    };

    void loadProfile();

    return () => {
      active = false;
    };
  }, [authLoading, user]);

  const handleSaveName = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!user) return;

    const validation = validateProfileName(name);
    if (!validation.ok) {
      setNameError(validation.error);
      showToast(validation.error, "error");
      return;
    }

    setNameError(null);
    setSaving(true);
    try {
      const db = getFirebaseFirestore();
      const result = await syncProfileName({
        rawName: name,
        persistFirestoreName: async (normalized) => {
          await setDoc(doc(db, "users", user.uid), { name: normalized }, { merge: true });
        },
        updateAuthDisplayName: async (normalized) => {
          await updateProfile(user, { displayName: normalized });
        },
        refreshIdToken: async () => {
          await user.getIdToken(true);
        },
      });

      if (result.status === "invalid") {
        setNameError(result.error);
        showToast(result.error, "error");
      } else if (result.status === "firestore_failed") {
        setNameError(result.error);
        showToast(result.error, "error");
      } else if (result.status === "partial_auth_failed") {
        setName(result.savedName);
        setSavedName(result.savedName);
        setAuthSyncPending(true);
        showToast("Name saved for orders. Account sync failed — tap Retry Sync.", "error");
      } else {
        setName(result.savedName);
        setSavedName(result.savedName);
        setAuthSyncPending(false);
        showToast("Name saved!", "success");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleAddressSave = async (
    newAddr: AddressData,
    options?: { makeDefault?: boolean }
  ) => {
    if (!user) {
      const err = new Error("Please sign in to save your address.");
      showToast(err.message, "error");
      throw err;
    }
    const result = upsertSavedAddress(savedAddresses, newAddr, {
      makeDefault: options?.makeDefault,
    });
    if (!result.ok) {
      showToast(result.error, "error");
      throw new Error(result.error);
    }
    try {
      const db = getFirebaseFirestore();
      // Merge only `addresses`; legacy `user.address` and all other profile fields stay untouched.
      await setDoc(doc(db, "users", user.uid), { addresses: result.addresses }, { merge: true });
      setSavedAddresses(result.addresses);
      setSelectedAddressId(result.saved.id);
      setLegacyAddressDraft(null);
      showToast("Address saved!", "success");
    } catch (err) {
      console.error("Failed to save address:", err);
      showToast("Failed to save address. Please try again.", "error");
      throw err;
    }
  };

  const handleAddressDelete = async (addressId: string) => {
    if (!user) {
      const err = new Error("Please sign in to manage your addresses.");
      showToast(err.message, "error");
      throw err;
    }
    const nextAddresses = removeSavedAddress(savedAddresses, addressId);
    try {
      const db = getFirebaseFirestore();
      await setDoc(doc(db, "users", user.uid), { addresses: nextAddresses }, { merge: true });
      setSavedAddresses(nextAddresses);
      setSelectedAddressId((prev) =>
        prev === addressId ? (nextAddresses[0]?.id ?? null) : prev
      );
      showToast("Address removed", "success");
    } catch (err) {
      console.error("Failed to delete address:", err);
      showToast("Failed to remove address. Please try again.", "error");
      throw err;
    }
  };

  const handleSetDefaultAddress = async (addressId: string) => {
    if (!user) {
      const err = new Error("Please sign in to manage your addresses.");
      showToast(err.message, "error");
      throw err;
    }
    const nextAddresses = setDefaultSavedAddress(savedAddresses, addressId);
    try {
      const db = getFirebaseFirestore();
      await setDoc(doc(db, "users", user.uid), { addresses: nextAddresses }, { merge: true });
      setSavedAddresses(nextAddresses);
      setSelectedAddressId(addressId);
      showToast("Default address updated", "success");
    } catch (err) {
      console.error("Failed to set default address:", err);
      showToast("Failed to update default address. Please try again.", "error");
      throw err;
    }
  };

  if (authLoading || !user) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 px-4 py-6 max-w-2xl mx-auto w-full pb-24 flex items-center justify-center focus:outline-none"
        >
          <div className="flex flex-col items-center gap-3" role="status">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} aria-hidden="true" />
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {authLoading ? "Checking your session..." : "Redirecting to login..."}
            </p>
          </div>
        </main>
      </div>
    );
  }

  const displayNameHeading = savedName || user.displayName?.trim() || "Customer";
  const avatarInitial = (savedName || user.displayName?.trim() || user.phoneNumber || "G")[0].toUpperCase();
  const activeStaffRoles = getActiveStaffRoles(claims);
  const accessibleDashboards = getAccessibleDashboards(claims);

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-5xl mx-auto w-full pb-24 focus:outline-none"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (lg+): Identity, Name Editor, Loyalty Wallet, Role Access */}
          <div className="lg:col-span-5 space-y-4">
            {/* Profile Header */}
            <div
              className="text-center rounded-2xl p-6"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              <div
                className="relative overflow-hidden w-20 h-20 rounded-2xl flex items-center justify-center mx-auto mb-4"
                style={{ background: "var(--primary-light)", color: "var(--primary)" }}
              >
                <SafeFoodImage
                  src={user.photoURL}
                  alt=""
                  sizes="80px"
                  className="object-cover rounded-2xl"
                  fallbackVariant="avatar"
                  fallbackLabel={avatarInitial}
                />
              </div>
              <h1 className="text-2xl font-bold heading-tight">{displayNameHeading}</h1>
              <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>{user.phoneNumber}</p>
            </div>

            {/* Your Name Editor */}
            <section
              aria-label="Your Name"
              className="rounded-xl p-4"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              <form onSubmit={handleSaveName} className="space-y-3" noValidate>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="profile-name" className="text-sm font-bold heading-tight">
                    Your Name
                  </label>
                  <span className="text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                    {name.length}/{MAX_PROFILE_NAME_LENGTH}
                  </span>
                </div>
                <input
                  id="profile-name"
                  type="text"
                  maxLength={MAX_PROFILE_NAME_LENGTH}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (nameError) setNameError(null);
                  }}
                  placeholder="Enter your full name"
                  disabled={!loaded || saving}
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm"
                  style={{
                    background: "var(--bg)",
                    color: "var(--text)",
                    border: `1px solid ${nameError ? "var(--error)" : "var(--border)"}`,
                  }}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? "profile-name-error profile-name-hint" : "profile-name-hint"}
                />
                <p id="profile-name-hint" className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  Signed in with phone OTP? Add your name so kitchen tickets, delivery updates, and checkout show it clearly.
                </p>
                {nameError && (
                  <p id="profile-name-error" role="alert" className="text-xs font-medium" style={{ color: "var(--error)" }}>
                    {nameError}
                  </p>
                )}
                {authSyncPending && (
                  <div
                    role="status"
                    className="flex items-center justify-between gap-2 p-3 rounded-xl text-xs"
                    style={{ background: "var(--warning-light)", color: "var(--warning)" }}
                  >
                    <span>Name saved for orders, but account display sync is pending.</span>
                    <button
                      type="button"
                      onClick={() => void handleSaveName()}
                      disabled={saving}
                      className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-lg font-semibold underline flex-shrink-0"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      Retry Sync
                    </button>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={!loaded || saving}
                  className="inline-flex items-center justify-center gap-2 w-full min-h-[44px] py-2.5 px-4 rounded-xl text-white font-semibold text-sm transition-all hover:opacity-95 disabled:opacity-50"
                  style={{ background: "var(--primary-fill)" }}
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Saving...
                    </>
                  ) : (
                    <>
                      <Save className="w-4 h-4" aria-hidden="true" /> Save Name
                    </>
                  )}
                </button>
              </form>
            </section>

            {/* Read-only Loyalty Wallet */}
            <LoyaltyWalletCard />

            {/* Canonical Role Badges & Authorized Dashboards */}
            {(activeStaffRoles.length > 0 || accessibleDashboards.length > 0) && (
              <section
                aria-label="Authorized Dashboards"
                className="rounded-xl p-4 space-y-3"
                style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
              >
                <div className="flex items-center flex-wrap gap-2">
                  {activeStaffRoles.map((role) => (
                    <span
                      key={role}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold"
                      style={{
                        background: "var(--bg)",
                        border: "1px solid var(--border)",
                        color: getRoleBadgeColor(role),
                      }}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ background: getRoleBadgeColor(role) }}
                        aria-hidden="true"
                      />
                      {getRoleLabel(role)}
                    </span>
                  ))}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {accessibleDashboards.map((dashboard) => (
                    <Link
                      key={dashboard.id}
                      href={dashboard.href}
                      className="inline-flex items-center justify-between gap-2 min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all hover:opacity-85"
                      style={{ background: "var(--primary-light)", color: "var(--primary)" }}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <LayoutDashboard className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                        <span className="flex flex-col text-left min-w-0">
                          <span className="leading-tight">{dashboard.label}</span>
                          <span
                            className="text-[11px] font-medium leading-tight"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {dashboard.scopeLabel}
                          </span>
                        </span>
                      </span>
                      <ChevronRight className="w-4 h-4" aria-hidden="true" />
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Right Column (lg+): Saved Addresses, Quick Links, Theme Toggle, Logout */}
          <div className="lg:col-span-7 space-y-4">
            {/* Saved Addresses */}
            <div>
              {!loaded ? (
                <div
                  aria-label="Loading saved address"
                  aria-busy="true"
                  className="rounded-xl p-4 space-y-2"
                  style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
                >
                  <Skeleton className="w-36 h-4 rounded" />
                  <Skeleton className="w-3/4 h-4 rounded" />
                </div>
              ) : (
                <AddressSelector
                  addresses={savedAddresses}
                  selectedAddressId={selectedAddressId}
                  legacyDraft={legacyAddressDraft}
                  onSelect={(addr) => setSelectedAddressId(addr.id)}
                  onSaveAddress={handleAddressSave}
                  onDeleteAddress={handleAddressDelete}
                  onSetDefault={handleSetDefaultAddress}
                />
              )}
            </div>

            {/* Quick Links */}
            <div className="space-y-2">
              <Link
                href="/orders"
                className="flex items-center justify-between w-full min-h-[44px] py-3 px-4 rounded-xl hover:opacity-85 transition-all"
                style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: "var(--primary-light)" }}>
                    <Package className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
                  </div>
                  <span className="text-sm font-medium">My Orders</span>
                </div>
                <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              </Link>
              <Link
                href="/notifications"
                className="flex items-center justify-between w-full min-h-[44px] py-3 px-4 rounded-xl hover:opacity-85 transition-all"
                style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: "var(--accent-light)" }}>
                    <Bell className="w-4 h-4" style={{ color: "var(--accent)" }} aria-hidden="true" />
                  </div>
                  <span className="text-sm font-medium">Notifications</span>
                </div>
                <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              </Link>
              <Link
                href="/settings/notifications"
                className="flex items-center justify-between w-full min-h-[44px] py-3 px-4 rounded-xl hover:opacity-85 transition-all"
                style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: "var(--warning-light)" }}>
                    <Bell className="w-4 h-4" style={{ color: "var(--warning)" }} aria-hidden="true" />
                  </div>
                  <span className="text-sm font-medium">Notification Settings</span>
                </div>
                <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              </Link>
            </div>

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              className="flex items-center justify-between w-full min-h-[44px] py-3 px-4 rounded-xl hover:opacity-85 transition-all"
              style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
            >
              <div className="flex items-center gap-3">
                <div
                  className="w-8 h-8 rounded-lg flex items-center justify-center"
                  style={{ background: theme === "dark" ? "var(--warning-light)" : "var(--surface-muted)" }}
                >
                  {theme === "dark" ? (
                    <Sun className="w-4 h-4" style={{ color: "var(--warning)" }} aria-hidden="true" />
                  ) : (
                    <Moon className="w-4 h-4" style={{ color: "var(--secondary)" }} aria-hidden="true" />
                  )}
                </div>
                <span className="text-sm font-medium">{theme === "dark" ? "Enable Light Mode" : "Enable Dark Mode"}</span>
              </div>
              <span className="text-xs" style={{ color: "var(--text-secondary)" }}>{theme === "dark" ? "Light" : "Dark"}</span>
            </button>

            {/* Logout */}
            <button
              type="button"
              onClick={logout}
              className="flex items-center justify-center gap-2 w-full min-h-[44px] py-3.5 rounded-xl text-white font-semibold transition-all hover:scale-[1.02] active:scale-[0.98]"
              style={{ background: "var(--error-fill)" }}
            >
              <LogOut className="w-5 h-5" aria-hidden="true" /> Logout
            </button>
          </div>
        </div>
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}