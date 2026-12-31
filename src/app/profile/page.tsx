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
  formatGreetingName,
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
import { useNotification } from "@/lib/contexts";
import {
  PROFILE_AVATAR_PRESETS,
  ProfileAvatarArtwork,
  readProfileAvatarId,
  writeProfileAvatarId,
  type ProfileAvatarId,
} from "@/lib/profile/profileAvatars";
import {
  useAdaptiveTierControl,
  type AdaptiveTierOverride,
} from "@/lib/hooks/useAdaptiveTier";
import {
  LogOut,
  Moon,
  Sun,
  Save,
  Loader2,
  Package,
  Bell,
  ChevronRight,
  ChevronDown,
  LayoutDashboard,
  RefreshCw,
  Gauge,
  Pencil,
  MapPin,
  SlidersHorizontal,
  X,
} from "lucide-react";
import Link from "next/link";

const GEAR_SWITCHER_UNLOCK_KEY = "gangaram_gear_switcher_unlocked";

const GEAR_OPTIONS: readonly { value: AdaptiveTierOverride; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "light", label: "Lite" },
  { value: "signature", label: "Signature" },
  { value: "cinema", label: "Cinema" },
  { value: "flagship", label: "Flagship" },
];

export default function ProfilePage() {
  const { user, claims, loading: authLoading, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { unreadCount } = useNotification();
  const {
    tier: activeTier,
    detectedTier,
    override: tierOverride,
    reducedMotion,
    setOverride: setTierOverride,
  } = useAdaptiveTierControl();
  const router = useRouter();
  const [name, setName] = useState("");
  const [savedName, setSavedName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [authSyncPending, setAuthSyncPending] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [avatarId, setAvatarId] = useState<ProfileAvatarId>("initial");
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [showAddresses, setShowAddresses] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [legacyAddressDraft, setLegacyAddressDraft] = useState<SavedAddressInput | null>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [gearUnlocked, setGearUnlocked] = useState(false);
  const [gearTapCount, setGearTapCount] = useState(0);

  useEffect(() => {
    setAvatarId(readProfileAvatarId(user?.uid));
  }, [user?.uid]);

  // Unlock hidden Gear Switcher strictly inside client useEffect (avoiding static-build query hook bailout)
  useEffect(() => {
    const syncUnlock = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.get("gear") === "1") {
          window.sessionStorage.setItem(GEAR_SWITCHER_UNLOCK_KEY, "1");
          setGearUnlocked(true);
          return;
        }
        if (window.sessionStorage.getItem(GEAR_SWITCHER_UNLOCK_KEY) === "1") {
          setGearUnlocked(true);
        }
      } catch {
        // Ignore restricted storage/URL environments
      }
    };
    syncUnlock();
  }, []);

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
        setIsEditingName(false);
        showToast("Name saved for orders. Account sync failed — tap Retry Sync.", "error");
      } else {
        setName(result.savedName);
        setSavedName(result.savedName);
        setAuthSyncPending(false);
        setIsEditingName(false);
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
  const hasSavedName = Boolean((savedName || user.displayName || "").trim());
  const showNameEditor = isEditingName || !hasSavedName;
  const greetingPreview = formatGreetingName(name.trim() ? name : displayNameHeading, user.phoneNumber);
  const avatarInitial = (savedName || user.displayName?.trim() || user.phoneNumber || "G")[0].toUpperCase();
  const activeAddressSummary = (() => {
    const picked =
      savedAddresses.find((a) => a.id === selectedAddressId) ??
      savedAddresses.find((a) => a.isDefault) ??
      savedAddresses[0];
    if (picked) {
      return `${picked.label ? `${picked.label} · ` : ""}${[picked.flat, picked.street, picked.city].filter(Boolean).join(", ")}`;
    }
    if (legacyAddressDraft?.flat || legacyAddressDraft?.street) {
      return [legacyAddressDraft.flat, legacyAddressDraft.street, legacyAddressDraft.city]
        .filter(Boolean)
        .join(", ");
    }
    return "Add delivery address";
  })();
  const handleSelectAvatar = (nextId: ProfileAvatarId) => {
    setAvatarId(nextId);
    writeProfileAvatarId(user.uid, nextId);
    setShowAvatarPicker(false);
    showToast("Profile avatar updated", "success");
  };
  const activeStaffRoles = getActiveStaffRoles(claims);
  const accessibleDashboards = getAccessibleDashboards(claims);
  const canViewGearSwitcher = Boolean(
    claims?.super_admin ||
      claims?.hotel_admin ||
      gearUnlocked ||
      tierOverride !== "auto"
  );

  const handleEngineDisclosureTap = () => {
    if (canViewGearSwitcher) return;
    const nextCount = gearTapCount + 1;
    if (nextCount >= 5) {
      setGearTapCount(0);
      setGearUnlocked(true);
      try {
        window.sessionStorage.setItem(GEAR_SWITCHER_UNLOCK_KEY, "1");
      } catch {
        // Ignore restricted sessionStorage
      }
      showToast("Display Engine controls unlocked", "success");
    } else {
      setGearTapCount(nextCount);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-xl mx-auto w-full pb-28 focus:outline-none space-y-4"
      >
        {/* 1. Clean Hero Identity Card (Avatar + Inline Name Edit + Phone) */}
        <section
          aria-label="Profile Identity"
          className="rounded-2xl p-6 text-center overflow-hidden min-w-0"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          <div className="relative inline-flex items-center justify-center mx-auto mb-3">
            <div
              className="relative overflow-hidden w-20 h-20 rounded-full flex items-center justify-center border-2"
              style={{
                background: "var(--primary-light)",
                color: "var(--primary)",
                borderColor: "var(--border)",
              }}
            >
              {avatarId === "initial" ? (
                <SafeFoodImage
                  src={user.photoURL}
                  alt=""
                  sizes="80px"
                  className="object-cover rounded-full"
                  fallbackVariant="avatar"
                  fallbackLabel={avatarInitial}
                />
              ) : (
                <ProfileAvatarArtwork avatarId={avatarId} initial={avatarInitial} />
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowAvatarPicker((v) => !v)}
              aria-label="Choose avatar"
              aria-expanded={showAvatarPicker}
              className="absolute -bottom-1 -right-1 inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
            >
              <span
                className="w-8 h-8 rounded-full flex items-center justify-center text-white shadow-md border-2"
                style={{
                  background: "var(--primary-fill)",
                  borderColor: "var(--surface)",
                }}
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              </span>
            </button>
          </div>

          {showAvatarPicker && (
            <div
              role="region"
              aria-label="Avatar choices"
              className="mb-4 p-3 rounded-xl flex items-center justify-center flex-wrap gap-2"
              style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
            >
              {PROFILE_AVATAR_PRESETS.map((preset) => {
                const selected = avatarId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectAvatar(preset.id)}
                    aria-label={preset.label}
                    aria-pressed={selected}
                    className="w-14 h-14 min-w-[44px] min-h-[44px] rounded-full overflow-hidden flex items-center justify-center transition-transform hover:scale-105 active:scale-95 shadow-xs"
                    style={{
                      background: preset.bgLight,
                      color: preset.accent,
                      border: selected
                        ? "2.5px solid var(--primary-fill)"
                        : "1px solid var(--border)",
                    }}
                  >
                    <ProfileAvatarArtwork avatarId={preset.id} initial={avatarInitial} />
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-center gap-1 min-w-0">
            <h1 className="text-2xl font-bold heading-tight min-w-0 max-w-full break-words [overflow-wrap:anywhere] line-clamp-2">
              {displayNameHeading}
            </h1>
            {hasSavedName && (
              <button
                type="button"
                onClick={() => {
                  setIsEditingName((v) => !v);
                  setNameError(null);
                }}
                aria-label={isEditingName ? "Close name editor" : "Edit name"}
                aria-expanded={isEditingName}
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full hover:opacity-80 flex-shrink-0"
                style={{ color: "var(--text-secondary)" }}
              >
                {isEditingName ? (
                  <X className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            )}
          </div>
          {user.phoneNumber && (
            <p className="text-sm truncate" style={{ color: "var(--text-secondary)" }}>
              {user.phoneNumber}
            </p>
          )}

          {authSyncPending && (
            <div
              role="status"
              className="mt-4 flex items-center justify-between gap-2 p-3 rounded-xl text-xs text-left"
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

          {showNameEditor && (
            <form
              aria-label="Your Name"
              onSubmit={handleSaveName}
              className="mt-4 pt-4 text-left space-y-2.5 border-t"
              style={{ borderColor: "var(--border)" }}
              noValidate
            >
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="profile-name" className="text-xs font-bold heading-tight">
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
                placeholder="Enter your name"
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
                {greetingPreview && greetingPreview !== "there" ? (
                  <>
                    Home greeting preview: <span className="font-medium" style={{ color: "var(--text)" }}>Hi, {greetingPreview}</span>
                  </>
                ) : (
                  `Up to ${MAX_PROFILE_NAME_LENGTH} chars for orders and delivery updates.`
                )}
              </p>
              {nameError && (
                <p id="profile-name-error" role="alert" className="text-xs font-medium" style={{ color: "var(--error)" }}>
                  {nameError}
                </p>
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
          )}
        </section>

        {/* 2. Unified Settings & Quick Actions Card (Screenshot-inspired low-clutter hierarchy) */}
        <section
          aria-label="Account menu"
          className="rounded-2xl overflow-hidden divide-y"
          style={{
            background: "var(--surface)",
            border: "1px solid var(--border)",
            borderColor: "var(--border)",
          }}
        >
          <Link
            href="/orders"
            className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--primary-light)" }}>
                <Package className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
              </div>
              <span className="text-sm font-semibold">My Orders</span>
            </div>
            <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
          </Link>

          {/* Collapsible Delivery Addresses Row */}
          <div style={{ borderColor: "var(--border)" }}>
            <button
              type="button"
              onClick={() => setShowAddresses((v) => !v)}
              aria-expanded={showAddresses}
              className="flex items-center justify-between gap-3 w-full min-h-[52px] py-3 px-4 text-left hover:opacity-85 transition-opacity"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: "var(--primary-light)" }}>
                  <MapPin className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">Addresses</span>
                    {loaded && savedAddresses.length > 0 && (
                      <span
                        className="px-1.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums"
                        style={{ background: "var(--bg)", color: "var(--text-secondary)" }}
                      >
                        {savedAddresses.length}/10
                      </span>
                    )}
                  </div>
                  <p className="text-xs truncate" style={{ color: "var(--text-secondary)" }}>
                    {loaded ? activeAddressSummary : "Loading addresses..."}
                  </p>
                </div>
              </div>
              {showAddresses ? (
                <ChevronDown className="w-4 h-4 flex-shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              ) : (
                <ChevronRight className="w-4 h-4 flex-shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              )}
            </button>

            {showAddresses && (
              <div className="px-4 pb-4 pt-1">
                {!loaded ? (
                  <div
                    aria-label="Loading saved address"
                    aria-busy="true"
                    className="rounded-xl p-4 space-y-2"
                    style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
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
            )}
          </div>

          <Link
            href="/notifications"
            className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--accent-light)" }}>
                <Bell className="w-4 h-4" style={{ color: "var(--accent)" }} aria-hidden="true" />
              </div>
              <span className="text-sm font-semibold">Notifications</span>
            </div>
            <div className="flex items-center gap-2">
              {unreadCount > 0 && (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-bold text-white tabular-nums"
                  style={{ background: "var(--primary-fill)" }}
                >
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
              <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
            </div>
          </Link>

          <Link
            href="/settings/notifications"
            className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--warning-light)" }}>
                <SlidersHorizontal className="w-4 h-4" style={{ color: "var(--warning)" }} aria-hidden="true" />
              </div>
              <span className="text-sm font-semibold">Notification Settings</span>
            </div>
            <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
          </Link>

          <button
            type="button"
            onClick={toggleTheme}
            className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-3">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center"
                style={{ background: theme === "dark" ? "var(--warning-light)" : "var(--surface-muted)" }}
              >
                {theme === "dark" ? (
                  <Sun className="w-4 h-4" style={{ color: "var(--warning)" }} aria-hidden="true" />
                ) : (
                  <Moon className="w-4 h-4" style={{ color: "var(--secondary)" }} aria-hidden="true" />
                )}
              </div>
              <span className="text-sm font-semibold">
                {theme === "dark" ? "Light Mode" : "Dark Mode"}
              </span>
            </div>
            <span
              className="px-2.5 py-1 rounded-full text-xs font-medium"
              style={{ background: "var(--bg)", color: "var(--text-secondary)" }}
            >
              {theme === "dark" ? "Switch to Light" : "Switch to Dark"}
            </span>
          </button>
        </section>

        {/* 3. Compact Loyalty Wallet */}
        <LoyaltyWalletCard />

        {/* 4. Canonical Role Badges & Authorized Dashboards (Staff/Admins only) */}
        {(activeStaffRoles.length > 0 || accessibleDashboards.length > 0) && (
          <section
            aria-label="Authorized Dashboards"
            className="rounded-2xl p-4 space-y-3"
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

        {/* 5. Hidden / Developer 4-Gear Adaptive Display Engine Switcher */}
        {canViewGearSwitcher && (
          <section
            aria-label="Adaptive Display Engine"
            className="rounded-2xl p-4 space-y-3"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Gauge className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
                <h2 className="text-sm font-bold heading-tight">Display Engine Tier</h2>
              </div>
              <span className="text-xs font-medium capitalize" style={{ color: "var(--text-secondary)" }}>
                Active: {activeTier} (Auto: {detectedTier})
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2" role="group" aria-label="Select display gear">
              {GEAR_OPTIONS.map((opt) => {
                const isSelected = tierOverride === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setTierOverride(opt.value)}
                    className="min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold transition-all"
                    style={
                      isSelected
                        ? { background: "var(--primary-fill)", color: "#FFFFFF" }
                        : {
                            background: "var(--bg)",
                            color: "var(--text)",
                            border: "1px solid var(--border)",
                          }
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {reducedMotion && (
              <p className="text-xs" style={{ color: "var(--warning)" }}>
                OS Reduce Motion is enabled — JS motion and haptics remain paused even while previewing higher gears.
              </p>
            )}
          </section>
        )}

        {/* 6. Clean Logout Card */}
        <button
          type="button"
          onClick={logout}
          className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 rounded-2xl font-semibold text-sm transition-all hover:opacity-90 active:scale-[0.99]"
          style={{
            background: "var(--surface)",
            border: "1px solid var(--border)",
            color: "var(--error)",
          }}
        >
          <span className="inline-flex items-center gap-3">
            <LogOut className="w-4 h-4" aria-hidden="true" />
            Logout
          </span>
          <ChevronRight className="w-4 h-4 opacity-70" aria-hidden="true" />
        </button>

        {/* Discreet 5-tap version disclosure for Display Engine demo switcher */}
        {!canViewGearSwitcher && (
          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={handleEngineDisclosureTap}
              className="inline-flex items-center justify-center min-h-[44px] px-3 text-xs rounded-lg opacity-75 hover:opacity-100"
              style={{ color: "var(--text-secondary)" }}
            >
              Gangaram Display Engine · {activeTier}
            </button>
          </div>
        )}
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}