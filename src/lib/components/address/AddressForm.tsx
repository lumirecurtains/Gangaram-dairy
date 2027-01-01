"use client";

import { useEffect, useRef, useState } from "react";
import { Crosshair, Loader2, MapPin } from "lucide-react";
import {
  ADDRESS_LABEL_PRESETS,
  MAX_ADDRESS_CITY_LENGTH,
  MAX_ADDRESS_FLAT_LENGTH,
  MAX_ADDRESS_LANDMARK_LENGTH,
  MAX_ADDRESS_STREET_LENGTH,
  applyDetectedLocationToForm,
  applyPincodeLookupToForm,
  isValidAddressPincode,
} from "@/lib/address/addressHelpers";
import {
  detectCurrentLocation,
  lookupPincode,
  type DetectCurrentLocationResult,
  type PincodeLookupClientResult,
} from "@/lib/location/geocodingClient";

export interface AddressData {
  id?: string;
  label?: string;
  flat: string;
  street: string;
  city: string;
  pincode: string;
  landmark: string;
  lat?: number | null;
  lng?: number | null;
  isDefault?: boolean;
}

interface AddressFormProps {
  initial?: Partial<AddressData>;
  onSave: (address: AddressData) => void | Promise<void>;
  onCancel?: () => void;
  saving?: boolean;
  error?: string | null;
  title?: string;
}

const REQUIRED_FIELDS = ["flat", "street", "city", "pincode"] as const;
const FIELD_LABELS: Record<"flat" | "street" | "city" | "pincode" | "landmark", string> = {
  flat: "House / Mohalla / Flat",
  street: "Road / Area / Locality",
  city: "City / Town",
  pincode: "Pincode",
  landmark: "Landmark",
};

const FIELD_PLACEHOLDERS: Record<"flat" | "street" | "city" | "pincode" | "landmark", string> = {
  flat: "e.g., House no., Flat, Ward 12, or Near Chowk",
  street: "e.g., Main Road, Mohalla, or tap a nearby area below",
  city: "e.g., Begusarai",
  pincode: "6-digit pincode",
  landmark: "Nearby temple, chowk or shop (optional)",
};

export const PINCODE_ASSIST_DEBOUNCE_MS = 350;

export interface DetectAutofillOutcome {
  ok: boolean;
  nextAddress: AddressData;
  statusMessage: string | null;
  errorMessage: string | null;
  code?: string;
}

/**
 * Pure async helper powering the explicit "Detect Current Location" button.
 * - Uses Batch 3's detectCurrentLocation() (never duplicates geocoding logic).
 * - Merges ONLY city, street, pincode, and hidden lat/lng.
 * - NEVER overwrites flat or landmark.
 * - Invokes focusFlat() (targeting #address-flat) on successful detection.
 */
export async function runDetectCurrentLocationAutofill(params: {
  current: AddressData;
  detectFn?: () => Promise<DetectCurrentLocationResult>;
  focusFlat?: () => void;
}): Promise<DetectAutofillOutcome> {
  const detect = params.detectFn ?? (() => detectCurrentLocation());
  const result = await detect();

  if (!result.ok) {
    // Preserve any rounded coordinates obtained before reverse-geocode failed,
    // without touching flat or landmark.
    const mergedWithCoords =
      result.lat !== null && result.lng !== null
        ? applyDetectedLocationToForm(params.current, {
            lat: result.lat,
            lng: result.lng,
          })
        : params.current;

    return {
      ok: false,
      nextAddress: mergedWithCoords,
      statusMessage: null,
      errorMessage: result.message,
      code: result.code,
    };
  }

  const nextAddress = applyDetectedLocationToForm(params.current, {
    street: result.address.street,
    city: result.address.city,
    pincode: result.address.pincode,
    lat: result.lat,
    lng: result.lng,
  });

  params.focusFlat?.();

  return {
    ok: true,
    nextAddress,
    statusMessage: "Location detected! Please verify your Flat / House / Mohalla details.",
    errorMessage: null,
  };
}

export interface PincodeAutoAssistController {
  schedule: (rawPincode: string) => void;
  cancel: () => void;
}

/**
 * Pure debounced + race-safe pincode-to-city auto-assist controller.
 * - Triggers ONLY for valid 6-digit Indian pincodes (/^[1-9]\d{5}$/).
 * - Uses Batch 3's lookupPincode() directly.
 * - Monotonic sequence number guarantees stale async responses NEVER overwrite newer input.
 */
export function createPincodeAutoAssistController(params: {
  debounceMs?: number;
  lookupFn?: (code: string) => Promise<PincodeLookupClientResult>;
  onStart?: () => void;
  onResult: (pincode: string, result: PincodeLookupClientResult) => void;
}): PincodeAutoAssistController {
  const debounceMs = params.debounceMs ?? PINCODE_ASSIST_DEBOUNCE_MS;
  const lookup = params.lookupFn ?? ((code: string) => lookupPincode(code));

  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;

  const cancel = () => {
    seq += 1;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (rawPincode: string) => {
    cancel();
    const trimmed = rawPincode.trim();
    if (!isValidAddressPincode(trimmed)) {
      return;
    }
    const mySeq = seq;
    timer = setTimeout(() => {
      timer = null;
      if (mySeq !== seq) return;
      params.onStart?.();
      void lookup(trimmed).then((result) => {
        if (mySeq !== seq) return;
        params.onResult(trimmed, result);
      });
    }, debounceMs);
  };

  return { schedule, cancel };
}

function normalizeInitialAddress(initial?: Partial<AddressData>): AddressData {
  return {
    id: initial?.id,
    label: initial?.label?.trim() || "Home",
    flat: initial?.flat || "",
    street: initial?.street || "",
    city: initial?.city || "",
    pincode: initial?.pincode || "",
    landmark: initial?.landmark || "",
    lat: typeof initial?.lat === "number" && Number.isFinite(initial.lat) ? initial.lat : null,
    lng: typeof initial?.lng === "number" && Number.isFinite(initial.lng) ? initial.lng : null,
    isDefault: initial?.isDefault,
  };
}

export function AddressForm({
  initial,
  onSave,
  onCancel,
  saving,
  error,
  title,
}: AddressFormProps) {
  const initialId = initial?.id;
  const initialLabel = initial?.label?.trim() || "Home";
  const initialFlat = initial?.flat || "";
  const initialStreet = initial?.street || "";
  const initialCity = initial?.city || "";
  const initialPincode = initial?.pincode || "";
  const initialLandmark = initial?.landmark || "";
  const initialLat =
    typeof initial?.lat === "number" && Number.isFinite(initial.lat) ? initial.lat : null;
  const initialLng =
    typeof initial?.lng === "number" && Number.isFinite(initial.lng) ? initial.lng : null;
  const initialIsDefault = initial?.isDefault;

  const [address, setAddress] = useState<AddressData>(() => normalizeInitialAddress(initial));
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [detecting, setDetecting] = useState(false);
  const [detectStatus, setDetectStatus] = useState<string | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [lookingUpPincode, setLookingUpPincode] = useState(false);
  const [pincodeHint, setPincodeHint] = useState<string | null>(null);
  const [localitySuggestions, setLocalitySuggestions] = useState<string[]>([]);

  const flatInputRef = useRef<HTMLInputElement | null>(null);
  const streetInputRef = useRef<HTMLInputElement | null>(null);
  const latestAddressRef = useRef<AddressData>(address);
  latestAddressRef.current = address;

  const pincodeControllerRef = useRef<PincodeAutoAssistController | null>(null);

  useEffect(() => {
    const controller = createPincodeAutoAssistController({
      debounceMs: PINCODE_ASSIST_DEBOUNCE_MS,
      onStart: () => {
        setLookingUpPincode(true);
        setPincodeHint(null);
      },
      onResult: (queriedPin, result) => {
        setLookingUpPincode(false);
        // Guard against user having changed pincode while request was in flight
        if (latestAddressRef.current.pincode.trim() !== queriedPin) {
          return;
        }
        if (!result.ok) {
          setLocalitySuggestions([]);
          setPincodeHint(result.message);
        } else if (result.found) {
          setAddress((prev) => {
            if (prev.pincode.trim() !== queriedPin) return prev;
            return applyPincodeLookupToForm(prev, {
              found: true,
              city: result.city,
              district: result.district,
            });
          });
          setLocalitySuggestions(result.localities.slice(0, 6));
          setPincodeHint(
            result.city ? `Detected city: ${result.city}` : null
          );
        } else {
          setLocalitySuggestions([]);
          setPincodeHint("Pincode not found in postal directory — you can enter your city manually.");
        }
      },
    });
    pincodeControllerRef.current = controller;
    return () => {
      controller.cancel();
    };
  }, []);

  useEffect(() => {
    setAddress({
      id: initialId,
      label: initialLabel,
      flat: initialFlat,
      street: initialStreet,
      city: initialCity,
      pincode: initialPincode,
      landmark: initialLandmark,
      lat: initialLat,
      lng: initialLng,
      isDefault: initialIsDefault,
    });
    setDetectStatus(null);
    setDetectError(null);
    setPincodeHint(null);
    setLocalitySuggestions([]);
  }, [
    initialId,
    initialLabel,
    initialFlat,
    initialStreet,
    initialCity,
    initialPincode,
    initialLandmark,
    initialLat,
    initialLng,
    initialIsDefault,
  ]);

  const handleDetectCurrentLocation = async () => {
    if (detecting || saving) return;
    setDetecting(true);
    setDetectStatus(null);
    setDetectError(null);
    pincodeControllerRef.current?.cancel();

    try {
      let deferFlatFocus = false;
      const outcome = await runDetectCurrentLocationAutofill({
        current: latestAddressRef.current,
        focusFlat: () => {
          deferFlatFocus = true;
        },
      });
      setAddress(outcome.nextAddress);
      if (outcome.ok && !outcome.nextAddress.street.trim()) {
        setDetectStatus(
          "City & pincode detected! Tap a nearby area or type your Flat / House / Road."
        );
        streetInputRef.current?.focus();
      } else {
        setDetectStatus(outcome.statusMessage);
        if (outcome.ok && deferFlatFocus) {
          flatInputRef.current?.focus();
        }
      }
      setDetectError(outcome.errorMessage);
      if (outcome.ok && isValidAddressPincode(outcome.nextAddress.pincode)) {
        pincodeControllerRef.current?.schedule(outcome.nextAddress.pincode);
      }
    } finally {
      setDetecting(false);
    }
  };

  const handlePincodeChange = (nextRaw: string) => {
    const cleaned = nextRaw.replace(/\D/g, "").slice(0, 6);
    setAddress((prev) => ({ ...prev, pincode: cleaned }));
    setPincodeHint(null);
    if (!isValidAddressPincode(cleaned)) {
      setLocalitySuggestions([]);
      setLookingUpPincode(false);
      pincodeControllerRef.current?.cancel();
      return;
    }
    pincodeControllerRef.current?.schedule(cleaned);
  };

  const handleSubmit = async () => {
    setTouched({ flat: true, street: true, city: true, pincode: true, landmark: true });
    const trimmed: AddressData = {
      id: address.id,
      label: address.label?.trim() || "Home",
      flat: address.flat.trim(),
      street: address.street.trim(),
      city: address.city.trim(),
      pincode: address.pincode.trim(),
      landmark: address.landmark.trim(),
      lat: address.lat ?? null,
      lng: address.lng ?? null,
      isDefault: address.isDefault,
    };
    const empty = REQUIRED_FIELDS.filter((f) => !trimmed[f]);
    if (empty.length > 0) return;
    if (!isValidAddressPincode(trimmed.pincode)) return;
    await onSave(trimmed);
  };

  const flatInvalid = Boolean(touched.flat && !address.flat?.trim());
  const streetInvalid = Boolean(touched.street && !address.street?.trim());
  const cityInvalid = Boolean(touched.city && !address.city?.trim());
  const pincodeEmpty = Boolean(touched.pincode && !address.pincode?.trim());
  const pincodeMalformed = Boolean(
    touched.pincode && address.pincode?.trim() && !isValidAddressPincode(address.pincode)
  );
  const pincodeInvalid = pincodeEmpty || pincodeMalformed;

  const getFieldStyle = (invalid: boolean) => ({
    background: "var(--bg)",
    color: "var(--text)",
    border: `1px solid ${invalid ? "var(--error)" : "var(--border)"}`,
    transition: "border 200ms ease",
  });

  const activeLabel = address.label?.trim() || "Home";

  return (
    <div className="space-y-3">
      {title && <h3 className="font-bold text-sm">{title}</h3>}

      {/* Explicit-Gesture ₹0 Detect Current Location */}
      <div className="space-y-1.5">
        <button
          type="button"
          onClick={() => void handleDetectCurrentLocation()}
          disabled={detecting || saving}
          className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-all disabled:opacity-50"
          style={{
            background: "var(--primary-light)",
            color: "var(--primary)",
            border: "1px solid var(--border)",
          }}
        >
          {detecting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              Detecting Current Location...
            </>
          ) : (
            <>
              <Crosshair className="w-4 h-4" aria-hidden="true" />
              Detect Current Location
            </>
          )}
        </button>
        {detectStatus && (
          <p role="status" className="text-xs font-medium" style={{ color: "var(--accent)" }}>
            {detectStatus}
          </p>
        )}
        {detectError && (
          <p role="alert" className="text-xs font-medium" style={{ color: "var(--error)" }}>
            {detectError}
          </p>
        )}
      </div>

      {/* Address Label Selector (Home / Work / Other) */}
      <fieldset className="space-y-1.5">
        <legend className="block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
          Save address as
        </legend>
        <div className="flex flex-wrap gap-2">
          {ADDRESS_LABEL_PRESETS.map((preset) => {
            const selected = activeLabel.toLowerCase() === preset.toLowerCase();
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={selected}
                onClick={() => setAddress((p) => ({ ...p, label: preset }))}
                className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold transition-all"
                style={
                  selected
                    ? {
                        background: "var(--primary)",
                        color: "#ffffff",
                        border: "1px solid var(--primary)",
                      }
                    : {
                        background: "var(--bg)",
                        color: "var(--text)",
                        border: "1px solid var(--border)",
                      }
                }
              >
                {preset}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div>
        <label
          htmlFor="address-flat"
          className="block text-xs font-medium mb-1"
          style={{ color: "var(--text-secondary)" }}
        >
          {FIELD_LABELS.flat} *
        </label>
        <input
          ref={flatInputRef}
          id="address-flat"
          maxLength={MAX_ADDRESS_FLAT_LENGTH}
          placeholder={FIELD_PLACEHOLDERS.flat}
          value={address.flat}
          onChange={(e) => setAddress((p) => ({ ...p, flat: e.target.value }))}
          onBlur={() => setTouched((p) => ({ ...p, flat: true }))}
          className="w-full min-h-[44px] p-3 rounded-xl text-sm"
          style={getFieldStyle(flatInvalid)}
          aria-invalid={flatInvalid}
          aria-describedby={flatInvalid ? "flat-error" : undefined}
        />
        {flatInvalid && (
          <p id="flat-error" className="text-xs mt-1" style={{ color: "var(--error)" }}>
            {FIELD_LABELS.flat} is required
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="address-street"
          className="block text-xs font-medium mb-1"
          style={{ color: "var(--text-secondary)" }}
        >
          {FIELD_LABELS.street} *
        </label>
        <input
          ref={streetInputRef}
          id="address-street"
          maxLength={MAX_ADDRESS_STREET_LENGTH}
          placeholder={FIELD_PLACEHOLDERS.street}
          value={address.street}
          onChange={(e) => setAddress((p) => ({ ...p, street: e.target.value }))}
          onBlur={() => setTouched((p) => ({ ...p, street: true }))}
          className="w-full min-h-[44px] p-3 rounded-xl text-sm"
          style={getFieldStyle(streetInvalid)}
          aria-invalid={streetInvalid}
          aria-describedby={streetInvalid ? "street-error" : undefined}
        />
        {streetInvalid && (
          <p id="street-error" className="text-xs mt-1" style={{ color: "var(--error)" }}>
            {FIELD_LABELS.street} is required
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="address-city"
            className="block text-xs font-medium mb-1"
            style={{ color: "var(--text-secondary)" }}
          >
            {FIELD_LABELS.city} *
          </label>
          <input
            id="address-city"
            maxLength={MAX_ADDRESS_CITY_LENGTH}
            placeholder={FIELD_PLACEHOLDERS.city}
            value={address.city}
            onChange={(e) => setAddress((p) => ({ ...p, city: e.target.value }))}
            onBlur={() => setTouched((p) => ({ ...p, city: true }))}
            className="w-full min-h-[44px] p-3 rounded-xl text-sm"
            style={getFieldStyle(cityInvalid)}
            aria-invalid={cityInvalid}
            aria-describedby={cityInvalid ? "city-error" : undefined}
          />
          {cityInvalid && (
            <p id="city-error" className="text-xs mt-1" style={{ color: "var(--error)" }}>
              {FIELD_LABELS.city} is required
            </p>
          )}
        </div>
        <div>
          <label
            htmlFor="address-pincode"
            className="block text-xs font-medium mb-1"
            style={{ color: "var(--text-secondary)" }}
          >
            {FIELD_LABELS.pincode} *
          </label>
          <input
            id="address-pincode"
            maxLength={6}
            placeholder={FIELD_PLACEHOLDERS.pincode}
            value={address.pincode}
            inputMode="numeric"
            onChange={(e) => handlePincodeChange(e.target.value)}
            onBlur={() => setTouched((p) => ({ ...p, pincode: true }))}
            className="w-full min-h-[44px] p-3 rounded-xl text-sm"
            style={getFieldStyle(pincodeInvalid)}
            aria-invalid={pincodeInvalid}
            aria-describedby={pincodeInvalid ? "pincode-error" : undefined}
          />
          {pincodeEmpty && (
            <p id="pincode-error" className="text-xs mt-1" style={{ color: "var(--error)" }}>
              {FIELD_LABELS.pincode} is required
            </p>
          )}
          {pincodeMalformed && (
            <p id="pincode-error" className="text-xs mt-1" style={{ color: "var(--error)" }}>
              Enter a valid 6-digit Indian pincode
            </p>
          )}
          {lookingUpPincode && (
            <p className="text-xs mt-1 flex items-center gap-1" style={{ color: "var(--text-secondary)" }}>
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              Checking pincode...
            </p>
          )}
          {!lookingUpPincode && pincodeHint && !pincodeInvalid && (
            <p className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
              {pincodeHint}
            </p>
          )}
        </div>
      </div>

      {/* Optional Locality Chips from India Post Auto-Assist (never overwrites flat/landmark) */}
      {localitySuggestions.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            Nearby areas for {address.pincode}:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {localitySuggestions.map((loc) => {
              const selectedLoc =
                address.street.trim().toLowerCase() === loc.trim().toLowerCase();
              return (
                <button
                  key={loc}
                  type="button"
                  aria-pressed={selectedLoc}
                  onClick={() =>
                    setAddress((prev) => ({
                      ...prev,
                      street: loc,
                    }))
                  }
                  className="inline-flex items-center gap-1 min-h-[44px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
                  style={
                    selectedLoc
                      ? {
                          background: "var(--primary-light)",
                          color: "var(--primary)",
                          border: "1px solid var(--primary)",
                        }
                      : {
                          background: "var(--bg)",
                          color: "var(--text)",
                          border: "1px solid var(--border)",
                        }
                  }
                >
                  <MapPin className="w-3 h-3" aria-hidden="true" />
                  {loc}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div>
        <label
          htmlFor="address-landmark"
          className="block text-xs font-medium mb-1"
          style={{ color: "var(--text-secondary)" }}
        >
          Landmark (optional)
        </label>
        <input
          id="address-landmark"
          maxLength={MAX_ADDRESS_LANDMARK_LENGTH}
          placeholder={FIELD_PLACEHOLDERS.landmark}
          value={address.landmark}
          onChange={(e) => setAddress((p) => ({ ...p, landmark: e.target.value }))}
          className="w-full min-h-[44px] p-3 rounded-xl text-sm"
          style={{
            background: "var(--bg)",
            color: "var(--text)",
            border: "1px solid var(--border)",
          }}
        />
      </div>

      {error && (
        <p role="alert" className="text-xs font-medium" style={{ color: "var(--error)" }}>
          {error}
        </p>
      )}

      <div className="flex gap-3 pt-1">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="flex-1 min-h-[44px] py-3 rounded-xl font-semibold text-sm transition-all disabled:opacity-50"
            style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={handleSubmit}
          disabled={saving}
          className="flex-1 min-h-[44px] py-3 rounded-xl text-white font-semibold text-sm transition-all hover:scale-[1.02] disabled:opacity-50"
          style={{ background: "var(--primary-fill)" }}
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "Save Address"}
        </button>
      </div>
    </div>
  );
}
