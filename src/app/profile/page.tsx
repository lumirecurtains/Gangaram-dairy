"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { updateProfile } from "firebase/auth";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useActiveOrder, useAuth, useTheme } from "@/lib/contexts";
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
  getVisualExperienceStatusLabel,
  useAdaptiveTierControl,
  type UiExperienceMode,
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
  Pencil,
  MapPin,
  SlidersHorizontal,
  X,
  Phone,
  Sparkles,
  Globe,
  HelpCircle,
  ShieldCheck,
  FileText,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import { useLanguage } from "@/lib/i18n/LanguageContext";

const UI_MODE_OPTIONS: readonly {
  value: UiExperienceMode;
  label: string;
  hint: string;
}[] = [
  { value: "auto", label: "Auto", hint: "Adapts cleanly to device capability & battery" },
  { value: "2d", label: "2D Fast", hint: "Instant flat cards, zero motion lag" },
  { value: "3d", label: "3D Studio", hint: "Full spring physics & depth" },
];

export default function ProfilePage() {
  const { user, claims, claimsReady, loading: authLoading, logout } = useAuth();
  const {
    status: activeOrderStatus,
    presence: activeOrderPresence,
    latestActiveOrder,
    targetHref: activeOrderHref,
  } = useActiveOrder();
  const { theme, toggleTheme } = useTheme();
  const { language, setLanguage, copy } = useLanguage();
  const { unreadCount } = useNotification();
  const {
    tier,
    uiMode,
    reducedMotion,
    safetyClamped,
    lowBattery,
    setUiMode,
  } = useAdaptiveTierControl();
  const router = useRouter();
  const [name, setName] = useState("");
  const [savedName, setSavedName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [authSyncPending, setAuthSyncPending] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [contactPhone, setContactPhone] = useState("");
  const [savedContactPhone, setSavedContactPhone] = useState("");
  const [savingPhone, setSavingPhone] = useState(false);
  const [editingContactPhone, setEditingContactPhone] = useState(false);
  const [avatarId, setAvatarId] = useState<ProfileAvatarId>("initial");
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [showAddresses, setShowAddresses] = useState(false);
  const [showUiModePicker, setShowUiModePicker] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [legacyAddressDraft, setLegacyAddressDraft] = useState<SavedAddressInput | null>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setAvatarId(readProfileAvatarId(user?.uid));
  }, [user?.uid]);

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
        let firestorePhone = "";
        if (snap.exists()) {
          const data = snap.data() as Record<string, unknown>;
          firestoreName = typeof data.name === "string" ? data.name.trim() : "";
          firestorePhone = typeof data.phone === "string" ? data.phone.trim() : "";

          const normalized = normalizeSavedAddresses(data.addresses);
          setSavedAddresses(normalized);
          setSelectedAddressId(normalized[0]?.id ?? null);
          setLegacyAddressDraft(extractLegacyAddressDraft(data));
        } else {
          setSavedAddresses([]);
          setSelectedAddressId(null);
          setLegacyAddressDraft(null);
        }

        setContactPhone(firestorePhone.replace(/^\+91/, "").replace(/\D/g, "").slice(0, 10));
        setSavedContactPhone(firestorePhone);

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
  const handleSaveContactPhone = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!user) return;
    const digits = contactPhone.replace(/\D/g, "");
    if (!/^[6-9]\d{9}$/.test(digits)) {
      showToast("Enter a valid 10-digit Indian mobile number.", "error");
      return;
    }
    const formatted = `+91${digits}`;
    setSavingPhone(true);
    try {
      const db = getFirebaseFirestore();
      await setDoc(doc(db, "users", user.uid), { phone: formatted }, { merge: true });
      setSavedContactPhone(formatted);
      setEditingContactPhone(false);
      showToast("Delivery phone saved!", "success");
    } catch {
      showToast("Failed to save phone number. Please try again.", "error");
    } finally {
      setSavingPhone(false);
    }
  };
  const activeStaffRoles = claimsReady ? getActiveStaffRoles(claims) : [];
  const accessibleDashboards = claimsReady ? getAccessibleDashboards(claims) : [];
  const hasActiveOrder =
    activeOrderStatus === "ready" && activeOrderPresence !== "none";
  const myOrdersHref = hasActiveOrder ? activeOrderHref : "/orders";

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      showToast("Could not complete logout. Please try again.", "error");
    }
  };
  const uiModeBadge = getVisualExperienceStatusLabel({
    uiMode,
    tier,
    safetyClamped,
  });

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
          {(user.phoneNumber || user.email) && (
            <div className="mt-0.5 space-y-0.5">
              <p className="text-sm truncate" style={{ color: "var(--text-secondary)" }}>
                {user.phoneNumber || user.email}
              </p>
              <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {user.phoneNumber
                  ? "Verified Phone · Logout to switch account"
                  : "Signed in with Google · Logout to switch account"}
              </p>
            </div>
          )}

          {/* Google sign-in users lacking verified phoneNumber can set a delivery contact number cleanly */}
          {!user.phoneNumber && (savedContactPhone ? (
            <div className="mt-3 flex items-center justify-center gap-1.5 text-xs">
              <Phone className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} aria-hidden="true" />
              <span className="font-medium">Delivery Phone: {savedContactPhone}</span>
              <button
                type="button"
                onClick={() => setEditingContactPhone((v) => !v)}
                className="min-h-[44px] px-2 font-semibold underline"
                style={{ color: "var(--primary)" }}
              >
                {editingContactPhone ? "Close" : "Change"}
              </button>
            </div>
          ) : null)}

          {!user.phoneNumber && (!savedContactPhone || editingContactPhone) && (
            <form
              onSubmit={handleSaveContactPhone}
              className="mt-3 pt-3 border-t text-left space-y-2"
              style={{ borderColor: "var(--border)" }}
            >
              <label htmlFor="profile-contact-phone" className="block text-xs font-bold heading-tight">
                Delivery Contact Phone (for rider updates)
              </label>
              <div className="flex gap-2">
                <input
                  id="profile-contact-phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="10-digit mobile number"
                  disabled={!loaded || savingPhone}
                  className="flex-1 min-h-[44px] px-3 py-2 rounded-xl text-sm"
                  style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
                />
                <button
                  type="submit"
                  disabled={!loaded || savingPhone}
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold text-white disabled:opacity-50"
                  style={{ background: "var(--primary-fill)" }}
                >
                  {savingPhone ? "Saving..." : "Save"}
                </button>
              </div>
            </form>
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

        {/* 2. Video-2 Grouped Settings: ACCOUNT · PREFERENCES · SUPPORT & LEGAL */}
        <section aria-label="Account menu" className="space-y-4">
          <div className="space-y-1.5">
            <h2
              className="px-1 text-xs font-bold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.accountSection}
            </h2>
            <div
              className="rounded-2xl overflow-hidden divide-y"
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderColor: "var(--border)",
              }}
            >
              <Link
                href={myOrdersHref}
                className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
                style={{ borderColor: "var(--border)" }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: "var(--primary-light)" }}>
                    <Package className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{copy.myOrders}</span>
                      {hasActiveOrder && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#146C32] text-white">
                          <span className="w-1.5 h-1.5 rounded-full bg-white" aria-hidden="true" />
                          {activeOrderPresence === "single" ? "Live" : "Active"}
                        </span>
                      )}
                    </div>
                    {hasActiveOrder && (
                      <p className="text-xs truncate" style={{ color: "var(--text-secondary)" }}>
                        {activeOrderPresence === "single" && latestActiveOrder
                          ? "Track your active order live"
                          : "View your active orders"}
                      </p>
                    )}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 flex-shrink-0" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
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
                    <span className="text-sm font-semibold">{copy.deliveryAddresses}</span>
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
            </div>
          </div>

          {/* GROUP B: PREFERENCES */}
          <div className="space-y-1.5">
            <h2
              className="px-1 text-xs font-bold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.preferencesSection}
            </h2>
            <div
              className="rounded-2xl overflow-hidden divide-y"
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderColor: "var(--border)",
              }}
            >
              <Link
                href="/notifications"
            className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--accent-light)" }}>
                <Bell className="w-4 h-4" style={{ color: "var(--accent)" }} aria-hidden="true" />
              </div>
              <span className="text-sm font-semibold">{copy.notifications}</span>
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
              <span className="text-sm font-semibold">{copy.notificationSettings}</span>
            </div>
            <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
          </Link>

          <button
            type="button"
            onClick={() => void setLanguage(language === "hi" ? "en" : "hi")}
            aria-label={`Switch language, currently ${copy.languageValueLabel}`}
            className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--primary-light)" }}>
                <Globe className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
              </div>
              <span className="text-sm font-semibold">{copy.languageLabel}</span>
            </div>
            <div className="flex items-center gap-2">
              <span
                className="px-2.5 py-1 rounded-full text-xs font-medium"
                style={{ background: "var(--bg)", color: "var(--text-secondary)" }}
              >
                {copy.languageValueLabel}
              </span>
              <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
            </div>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch appearance, currently ${theme === "dark" ? "Dark" : "Light"}`}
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
              <span className="text-sm font-semibold">{copy.appearanceLabel}</span>
            </div>
            <div className="flex items-center gap-2">
              <span
                className="px-2.5 py-1 rounded-full text-xs font-medium"
                style={{ background: "var(--bg)", color: "var(--text-secondary)" }}
              >
                {theme === "dark" ? "Dark" : "Light"}
              </span>
              <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
            </div>
          </button>

          {/* Clean UI Experience Row (Auto | 2D | 3D) inside Account Menu */}
          <div style={{ borderColor: "var(--border)" }}>
            <button
              type="button"
              onClick={() => setShowUiModePicker((v) => !v)}
              aria-expanded={showUiModePicker}
              className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
            >
              <div className="flex items-center gap-3">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center"
                  style={{ background: "var(--primary-light)" }}
                >
                  <Sparkles className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
                </div>
                <span className="text-sm font-semibold">{copy.uiExperienceLabel}</span>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="px-2.5 py-1 rounded-full text-xs font-semibold"
                  style={{ background: "var(--bg)", color: "var(--text-secondary)" }}
                >
                  {uiModeBadge}
                </span>
                {showUiModePicker ? (
                  <ChevronDown className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                )}
              </div>
            </button>

            {showUiModePicker && (
              <div className="px-4 pb-4 pt-1 space-y-2.5">
                <div
                  className="grid grid-cols-3 gap-2"
                  role="group"
                  aria-label="Select UI experience mode"
                >
                  {UI_MODE_OPTIONS.map((opt) => {
                    const selected = uiMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setUiMode(opt.value)}
                        className="min-h-[44px] px-2.5 py-2 rounded-xl text-xs font-semibold transition-all"
                        style={
                          selected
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
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {UI_MODE_OPTIONS.find((o) => o.value === uiMode)?.hint}
                </p>
                {safetyClamped && (
                  <p className="text-xs" style={{ color: "var(--warning)" }}>
                    2D Fast mode is held automatically right now due to low RAM or CPU hardware limits.
                  </p>
                )}
                {uiMode === "auto" && tier === "light" && (
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {lowBattery
                      ? "Auto is using 2D Fast right now while battery is below 15% unplugged."
                      : "Auto is using 2D Fast based on your device's hardware capability."}
                  </p>
                )}
                {reducedMotion && (
                  <p className="text-xs" style={{ color: "var(--warning)" }}>
                    OS Reduce Motion is enabled — extra animations stay paused cleanly.
                  </p>
                )}
              </div>
            )}
          </div>
            </div>
          </div>

          {/* GROUP C: SUPPORT & LEGAL */}
          <div className="space-y-1.5">
            <h2
              className="px-1 text-xs font-bold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.supportSection}
            </h2>
            <div
              className="rounded-2xl overflow-hidden divide-y"
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderColor: "var(--border)",
              }}
            >
              <Link
                href="/help"
                className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
                style={{ borderColor: "var(--border)" }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--surface-muted)" }}>
                    <HelpCircle className="w-4 h-4" style={{ color: "var(--text)" }} aria-hidden="true" />
                  </div>
                  <span className="text-sm font-semibold">{copy.helpSupport}</span>
                </div>
                <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              </Link>

              <Link
                href="/privacy"
                className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
                style={{ borderColor: "var(--border)" }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--surface-muted)" }}>
                    <ShieldCheck className="w-4 h-4" style={{ color: "var(--accent)" }} aria-hidden="true" />
                  </div>
                  <span className="text-sm font-semibold">{copy.privacyPolicy}</span>
                </div>
                <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              </Link>

              <Link
                href="/terms"
                className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
                style={{ borderColor: "var(--border)" }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--surface-muted)" }}>
                    <FileText className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                  </div>
                  <span className="text-sm font-semibold">{copy.termsConditions}</span>
                </div>
                <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              </Link>

              <Link
                href="/refund-policy"
                className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 hover:opacity-85 transition-opacity"
                style={{ borderColor: "var(--border)" }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "var(--surface-muted)" }}>
                    <RotateCcw className="w-4 h-4" style={{ color: "var(--warning)" }} aria-hidden="true" />
                  </div>
                  <span className="text-sm font-semibold">{copy.refundPolicy}</span>
                </div>
                <ChevronRight className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              </Link>
            </div>
          </div>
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

        {/* 5. Clean Logout Card */}
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="flex items-center justify-between w-full min-h-[52px] py-3 px-4 rounded-2xl font-semibold text-sm transition-all hover:opacity-90 active:scale-[0.99]"
          style={{
            background: "var(--surface)",
            border: "1px solid var(--border)",
            color: "var(--error)",
          }}
        >
          <span className="inline-flex items-center gap-3">
            <LogOut className="w-4 h-4" aria-hidden="true" />
            {copy.logoutLabel}
          </span>
          <ChevronRight className="w-4 h-4 opacity-70" aria-hidden="true" />
        </button>
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}