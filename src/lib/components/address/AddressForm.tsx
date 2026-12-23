"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

export interface AddressData {
  flat: string;
  street: string;
  city: string;
  pincode: string;
  landmark: string;
}

interface AddressFormProps {
  initial?: AddressData;
  onSave: (address: AddressData) => void | Promise<void>;
  onCancel?: () => void;
  saving?: boolean;
  error?: string | null;
  title?: string;
}

const REQUIRED_FIELDS = ["flat", "street", "city", "pincode"] as const;
const FIELD_LABELS: Record<keyof AddressData, string> = {
  flat: "Flat / House / Apt",
  street: "Street / Area",
  city: "City",
  pincode: "Pincode",
  landmark: "Landmark",
};

export function AddressForm({
  initial,
  onSave,
  onCancel,
  saving,
  error,
  title,
}: AddressFormProps) {
  const initialFlat = initial?.flat || "";
  const initialStreet = initial?.street || "";
  const initialCity = initial?.city || "";
  const initialPincode = initial?.pincode || "";
  const initialLandmark = initial?.landmark || "";

  const [address, setAddress] = useState<AddressData>({
    flat: initialFlat,
    street: initialStreet,
    city: initialCity,
    pincode: initialPincode,
    landmark: initialLandmark,
  });
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setAddress({
      flat: initialFlat,
      street: initialStreet,
      city: initialCity,
      pincode: initialPincode,
      landmark: initialLandmark,
    });
  }, [initialFlat, initialStreet, initialCity, initialPincode, initialLandmark]);

  const handleSubmit = async () => {
    setTouched({ flat: true, street: true, city: true, pincode: true, landmark: true });
    const trimmed: AddressData = {
      flat: address.flat.trim(),
      street: address.street.trim(),
      city: address.city.trim(),
      pincode: address.pincode.trim(),
      landmark: address.landmark.trim(),
    };
    const empty = REQUIRED_FIELDS.filter((f) => !trimmed[f]);
    if (empty.length > 0) return;
    await onSave(trimmed);
  };

  const getStyle = (field: keyof AddressData) => ({
    background: "var(--bg)",
    color: "var(--text)",
    border: `1px solid ${touched[field] && !address[field]?.trim() ? "var(--error)" : "var(--border)"}`,
    transition: "border 200ms ease",
  });

  const flatInvalid = Boolean(touched.flat && !address.flat?.trim());
  const streetInvalid = Boolean(touched.street && !address.street?.trim());
  const cityInvalid = Boolean(touched.city && !address.city?.trim());
  const pincodeInvalid = Boolean(touched.pincode && !address.pincode?.trim());

  return (
    <div className="space-y-3">
      {title && <h3 className="font-bold text-sm">{title}</h3>}
      <div>
        <label htmlFor="address-flat" className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
          {FIELD_LABELS.flat} *
        </label>
        <input
          id="address-flat"
          placeholder={`${FIELD_LABELS.flat} *`}
          value={address.flat}
          onChange={(e) => setAddress((p) => ({ ...p, flat: e.target.value }))}
          onBlur={() => setTouched((p) => ({ ...p, flat: true }))}
          className="w-full min-h-[44px] p-3 rounded-xl text-sm"
          style={getStyle("flat")}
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
        <label htmlFor="address-street" className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
          {FIELD_LABELS.street} *
        </label>
        <input
          id="address-street"
          placeholder={`${FIELD_LABELS.street} *`}
          value={address.street}
          onChange={(e) => setAddress((p) => ({ ...p, street: e.target.value }))}
          onBlur={() => setTouched((p) => ({ ...p, street: true }))}
          className="w-full min-h-[44px] p-3 rounded-xl text-sm"
          style={getStyle("street")}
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
          <label htmlFor="address-city" className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
            {FIELD_LABELS.city} *
          </label>
          <input
            id="address-city"
            placeholder={`${FIELD_LABELS.city} *`}
            value={address.city}
            onChange={(e) => setAddress((p) => ({ ...p, city: e.target.value }))}
            onBlur={() => setTouched((p) => ({ ...p, city: true }))}
            className="w-full min-h-[44px] p-3 rounded-xl text-sm"
            style={getStyle("city")}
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
          <label htmlFor="address-pincode" className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
            {FIELD_LABELS.pincode} *
          </label>
          <input
            id="address-pincode"
            placeholder={`${FIELD_LABELS.pincode} *`}
            value={address.pincode}
            inputMode="numeric"
            onChange={(e) => setAddress((p) => ({ ...p, pincode: e.target.value }))}
            onBlur={() => setTouched((p) => ({ ...p, pincode: true }))}
            className="w-full min-h-[44px] p-3 rounded-xl text-sm"
            style={getStyle("pincode")}
            aria-invalid={pincodeInvalid}
            aria-describedby={pincodeInvalid ? "pincode-error" : undefined}
          />
          {pincodeInvalid && (
            <p id="pincode-error" className="text-xs mt-1" style={{ color: "var(--error)" }}>
              {FIELD_LABELS.pincode} is required
            </p>
          )}
        </div>
      </div>
      <div>
        <label htmlFor="address-landmark" className="block text-xs font-medium mb-1" style={{ color: "var(--text-secondary)" }}>
          Landmark (optional)
        </label>
        <input
          id="address-landmark"
          placeholder="Landmark (optional)"
          value={address.landmark}
          onChange={(e) => setAddress((p) => ({ ...p, landmark: e.target.value }))}
          className="w-full min-h-[44px] p-3 rounded-xl text-sm"
          style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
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
          style={{ background: "var(--primary)" }}
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "Save Address"}
        </button>
      </div>
    </div>
  );
}

