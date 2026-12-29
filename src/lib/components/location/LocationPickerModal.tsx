"use client";

// ============================================================
// LOCATION PICKER MODAL & D4 BRANCH-SWITCH ORCHESTRATOR
// Step 2 — Batch 5: Supports GPS, Pincode (India Post preview),
// and Saved Addresses (users/{uid}.addresses[]) with D4 live menu
// revalidation when switching branches with a non-empty cart.
// ============================================================

import { useEffect, useRef, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { Crosshair, Loader2, MapPin, Navigation, RotateCcw, Search } from "lucide-react";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth, useCart, useLocation } from "@/lib/contexts";
import { buildSelectedLocationFromSavedAddress } from "@/lib/contexts/LocationContext";
import {
  extractLegacyAddressDraft,
  isValidAddressPincode,
  normalizeSavedAddresses,
  type SavedAddress,
} from "@/lib/address/addressHelpers";
import {
  detectCurrentLocation,
  lookupPincode,
  type PincodeLookupClientResult,
} from "@/lib/location/geocodingClient";
import {
  evaluateCheckoutBranchEligibility,
  orchestrateLocationSelection,
  type CheckoutBranchEligibility,
  type LocationSwitchOrchestrationResult,
} from "@/lib/location/branchSwitchHelpers";
import type { SelectedLocation } from "@/lib/location/types";
import { Modal } from "@/lib/components/common/Modal";

export {
  evaluateCheckoutBranchEligibility,
  orchestrateLocationSelection,
  type CheckoutBranchEligibility,
  type LocationSwitchOrchestrationResult,
};

export interface LocationPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function LocationPickerModal({ isOpen, onClose }: LocationPickerModalProps) {
  const { user } = useAuth();
  const { items: cartItems, merchantId: cartMerchantId, queueLocationBranchSwitch } = useCart();
  const { location, selectLocation, clearLocation, stageBranchSwitch } = useLocation();

  const [pincode, setPincode] = useState("");
  const [pincodeError, setPincodeError] = useState<string | null>(null);
  const [pincodePreview, setPincodePreview] = useState<PincodeLookupClientResult | null>(null);
  const [lookingUpPin, setLookingUpPin] = useState(false);

  const [detectingGps, setDetectingGps] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [legacyHint, setLegacyHint] = useState<string | null>(null);
  const [loadingSaved, setLoadingSaved] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectionSeqRef = useRef(0);
  const pinPreviewSeqRef = useRef(0);

  // Load saved addresses for authenticated users when modal opens (NEVER triggers GPS)
  useEffect(() => {
    if (!isOpen || !user) {
      if (!user) {
        setSavedAddresses([]);
        setLegacyHint(null);
      }
      return;
    }

    let active = true;
    setLoadingSaved(true);

    void (async () => {
      try {
        const db = getFirebaseFirestore();
        const snap = await getDoc(doc(db, "users", user.uid));
        if (!active) return;
        if (snap.exists()) {
          const data = snap.data() as Record<string, unknown>;
          const normalized = normalizeSavedAddresses(data.addresses);
          setSavedAddresses(normalized);
          const legacy = extractLegacyAddressDraft(data);
          setLegacyHint(legacy?.street ?? null);
        } else {
          setSavedAddresses([]);
          setLegacyHint(null);
        }
      } catch {
        if (active) setSavedAddresses([]);
      } finally {
        if (active) setLoadingSaved(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [isOpen, user]);

  // India Post preview when user enters a valid 6-digit pincode (debounced + race-safe)
  useEffect(() => {
    const trimmed = pincode.trim();
    if (!isValidAddressPincode(trimmed)) {
      setPincodePreview(null);
      setLookingUpPin(false);
      pinPreviewSeqRef.current += 1;
      return;
    }

    const mySeq = ++pinPreviewSeqRef.current;
    const timer = setTimeout(() => {
      setLookingUpPin(true);
      void lookupPincode(trimmed).then((res) => {
        if (mySeq !== pinPreviewSeqRef.current) return;
        setLookingUpPin(false);
        setPincodePreview(res);
      });
    }, 300);

    return () => clearTimeout(timer);
  }, [pincode]);

  const applyCandidateLocation = async (candidate: SelectedLocation) => {
    const mySeq = ++selectionSeqRef.current;
    setSubmitting(true);
    setSubmitError(null);

    try {
      const result = await orchestrateLocationSelection({
        candidateLocation: candidate,
        cartItems,
        cartMerchantId,
        isStillCurrent: () => mySeq === selectionSeqRef.current,
        commitLocation: selectLocation,
        stageBranchSwitch,
        queueCartSwitch: queueLocationBranchSwitch,
      });

      if (result.outcome !== "stale_ignored") {
        onClose();
      }
    } catch (err: unknown) {
      if (mySeq !== selectionSeqRef.current) return;
      setSubmitError(
        err instanceof Error
          ? err.message
          : "Unable to verify delivery location right now. Please try again."
      );
    } finally {
      if (mySeq === selectionSeqRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleUseCurrentLocation = async () => {
    if (detectingGps || submitting) return;
    setDetectingGps(true);
    setGpsError(null);
    setSubmitError(null);

    try {
      const detected = await detectCurrentLocation();
      if (!detected.ok) {
        // If GPS coords succeeded even though Nominatim fell back to manual, still allow resolving by GPS!
        if (detected.lat !== null && detected.lng !== null) {
          setGpsError(
            `${detected.message} Resolving nearest branch using your GPS coordinates...`
          );
          await applyCandidateLocation({
            source: "gps",
            label: "Current Location",
            pincode: null,
            city: null,
            area: null,
            lat: detected.lat,
            lng: detected.lng,
            savedAddressId: null,
            updatedAtMs: Date.now(),
          });
          return;
        }
        setGpsError(detected.message);
        return;
      }

      const labelParts = [
        detected.address.street || detected.address.city,
        detected.address.pincode,
      ].filter(Boolean);

      await applyCandidateLocation({
        source: "gps",
        label: labelParts.join(" · ") || "Current Location",
        pincode: isValidAddressPincode(detected.address.pincode)
          ? detected.address.pincode
          : null,
        city: detected.address.city || null,
        area: detected.address.street || null,
        lat: detected.lat,
        lng: detected.lng,
        savedAddressId: null,
        updatedAtMs: Date.now(),
      });
    } finally {
      setDetectingGps(false);
    }
  };

  const handlePincodeSubmit = async () => {
    const trimmed = pincode.trim();
    if (!isValidAddressPincode(trimmed)) {
      setPincodeError("Enter a valid 6-digit Indian pincode (starting with 1-9).");
      return;
    }
    setPincodeError(null);

    const city =
      pincodePreview && pincodePreview.ok && pincodePreview.found && pincodePreview.city
        ? pincodePreview.city
        : null;
    const area =
      pincodePreview &&
      pincodePreview.ok &&
      pincodePreview.found &&
      pincodePreview.localities.length > 0
        ? pincodePreview.localities[0]
        : null;

    await applyCandidateLocation({
      source: "pincode",
      label: city ? `${city} · ${trimmed}` : `Pincode · ${trimmed}`,
      pincode: trimmed,
      city,
      area,
      lat: null,
      lng: null,
      savedAddressId: null,
      updatedAtMs: Date.now(),
    });
  };

  const handleSavedAddressSelect = async (addr: SavedAddress, index: number) => {
    const candidate = buildSelectedLocationFromSavedAddress(addr, index);
    if (!candidate) {
      setSubmitError("This saved address is missing a valid 6-digit pincode.");
      return;
    }
    await applyCandidateLocation(candidate);
  };

  const handleClearLocation = () => {
    clearLocation();
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Choose Delivery Location">
      <div className="space-y-5">
        {/* Method A: Browser GPS (Explicit Click Only) */}
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void handleUseCurrentLocation()}
            disabled={detectingGps || submitting}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-3 rounded-xl font-semibold text-sm transition-all disabled:opacity-50"
            style={{
              background: "var(--primary-light)",
              color: "var(--primary)",
              border: "1px solid var(--border)",
            }}
          >
            {detectingGps ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Detecting your location...
              </>
            ) : (
              <>
                <Crosshair className="w-4 h-4" aria-hidden="true" />
                Use Current Location
              </>
            )}
          </button>
          {gpsError && (
            <p role="alert" className="text-xs font-medium" style={{ color: "var(--error)" }}>
              {gpsError}
            </p>
          )}
        </div>

        {/* Method B: 6-Digit Indian Pincode with India Post Preview */}
        <div className="space-y-2 pt-3 border-t" style={{ borderColor: "var(--border)" }}>
          <label
            htmlFor="location-picker-pincode"
            className="block text-xs font-bold uppercase tracking-wide"
            style={{ color: "var(--text-secondary)" }}
          >
            Enter 6-Digit Pincode
          </label>
          <div className="flex gap-2">
            <input
              id="location-picker-pincode"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={pincode}
              onChange={(e) => {
                setPincode(e.target.value.replace(/\D/g, "").slice(0, 6));
                if (pincodeError) setPincodeError(null);
              }}
              placeholder="e.g. 851101"
              className="flex-1 min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm"
              style={{
                background: "var(--bg)",
                color: "var(--text)",
                border: `1px solid ${pincodeError ? "var(--error)" : "var(--border)"}`,
              }}
              aria-invalid={Boolean(pincodeError)}
              aria-describedby={pincodeError ? "picker-pincode-error" : undefined}
            />
            <button
              type="button"
              disabled={submitting || detectingGps}
              onClick={() => void handlePincodeSubmit()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl text-sm font-bold text-white disabled:opacity-50"
              style={{ background: "var(--primary-fill)" }}
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <>
                  <Search className="w-4 h-4" aria-hidden="true" />
                  Check
                </>
              )}
            </button>
          </div>
          {pincodeError && (
            <p
              id="picker-pincode-error"
              role="alert"
              className="text-xs font-medium"
              style={{ color: "var(--error)" }}
            >
              {pincodeError}
            </p>
          )}
          {lookingUpPin && (
            <p className="text-xs flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              Looking up India Post localities...
            </p>
          )}
          {!lookingUpPin && pincodePreview && pincodePreview.ok && pincodePreview.found && (
            <div
              className="text-xs p-2.5 rounded-xl space-y-1"
              style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
            >
              <p className="font-semibold">
                {pincodePreview.city}
                {pincodePreview.state ? `, ${pincodePreview.state}` : ""}
              </p>
              {pincodePreview.localities.length > 0 && (
                <p style={{ color: "var(--text-secondary)" }}>
                  Areas: {pincodePreview.localities.slice(0, 4).join(", ")}
                </p>
              )}
            </div>
          )}
          {!lookingUpPin && pincodePreview && (!pincodePreview.ok || !pincodePreview.found) && (
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Postal preview unavailable — tap Check to verify delivery directly for {pincode}.
            </p>
          )}
        </div>

        {/* Method C: Saved Addresses (Authenticated Users) */}
        {user && (
          <div className="space-y-2 pt-3 border-t" style={{ borderColor: "var(--border)" }}>
            <p
              className="text-xs font-bold uppercase tracking-wide"
              style={{ color: "var(--text-secondary)" }}
            >
              Saved Addresses
            </p>
            {loadingSaved ? (
              <div className="flex items-center gap-2 py-3 text-xs" style={{ color: "var(--text-secondary)" }}>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Loading your saved addresses...
              </div>
            ) : savedAddresses.length > 0 ? (
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {savedAddresses.map((addr, idx) => (
                  <button
                    key={addr.id}
                    type="button"
                    disabled={submitting || detectingGps}
                    onClick={() => void handleSavedAddressSelect(addr, idx)}
                    className="w-full text-left flex items-start gap-2.5 min-h-[44px] p-3 rounded-xl transition-all hover:opacity-90 disabled:opacity-50"
                    style={{
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <MapPin
                      className="w-4 h-4 mt-0.5 flex-shrink-0"
                      style={{ color: "var(--primary)" }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold">{addr.label}</span>
                        {addr.isDefault && (
                          <span
                            className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                            style={{ background: "var(--accent-light)", color: "var(--accent)" }}
                          >
                            Default
                          </span>
                        )}
                      </div>
                      <p className="text-xs truncate mt-0.5" style={{ color: "var(--text-secondary)" }}>
                        {[addr.flat, addr.street, addr.city, addr.pincode].filter(Boolean).join(", ")}
                      </p>
                    </div>
                    <Navigation
                      className="w-4 h-4 mt-1 flex-shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            ) : legacyHint ? (
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                No structured saved addresses yet (legacy note: &ldquo;{legacyHint}&rdquo;). Enter your
                pincode above or update your address on Profile.
              </p>
            ) : (
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                No saved addresses yet. Use GPS or enter a pincode above.
              </p>
            )}
          </div>
        )}

        {location !== null && (
          <div className="pt-3 border-t" style={{ borderColor: "var(--border)" }}>
            <button
              type="button"
              onClick={handleClearLocation}
              disabled={submitting || detectingGps}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-all disabled:opacity-50"
              style={{
                background: "var(--bg)",
                color: "var(--text-secondary)",
                border: "1px solid var(--border)",
              }}
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              Clear / Reset Location
            </button>
          </div>
        )}

        {submitError && (
          <p role="alert" className="text-xs font-medium" style={{ color: "var(--error)" }}>
            {submitError}
          </p>
        )}
      </div>
    </Modal>
  );
}
