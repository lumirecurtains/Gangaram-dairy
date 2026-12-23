"use client";

import { useEffect, useRef, useState } from "react";
import { MapPin } from "lucide-react";
import { AddressForm, type AddressData } from "./AddressForm";

export interface AddressSelectorProps {
  defaultAddress: AddressData;
  onChange: (address: AddressData) => void | Promise<void>;
}

export function isAddressComplete(address: AddressData): boolean {
  return Boolean(
    address.flat?.trim() &&
      address.street?.trim() &&
      address.city?.trim() &&
      address.pincode?.trim()
  );
}

export type AddressSaveOutcome =
  | { ok: true; editing: false; error: null }
  | { ok: false; editing: true; error: string };

/**
 * Pure async orchestration helper for AddressSelector saves.
 * Awaits persistence and keeps the form open with an inline error on failure.
 */
export async function executeAddressSave(
  addr: AddressData,
  onChange: (address: AddressData) => void | Promise<void>
): Promise<AddressSaveOutcome> {
  try {
    await onChange(addr);
    return { ok: true, editing: false, error: null };
  } catch (err: unknown) {
    const message =
      err instanceof Error && err.message.trim().length > 0
        ? err.message.trim()
        : "Failed to save address. Please try again.";
    return { ok: false, editing: true, error: message };
  }
}

export function AddressSelector({ defaultAddress, onChange }: AddressSelectorProps) {
  const isComplete = isAddressComplete(defaultAddress);
  const [editing, setEditing] = useState(!isComplete);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const userOpenedEditRef = useRef(false);

  useEffect(() => {
    if (isComplete && !userOpenedEditRef.current && !saving) {
      setEditing(false);
    } else if (!isComplete && !saving) {
      setEditing(true);
    }
  }, [isComplete, saving]);

  if (!editing) {
    const addrStr = [defaultAddress.flat, defaultAddress.street, defaultAddress.city, defaultAddress.pincode]
      .filter(Boolean)
      .join(", ");

    return (
      <div className="flex items-start gap-3 p-4 rounded-xl" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
        <MapPin className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: "var(--primary)" }} aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium">Delivering to</p>
          <p className="text-sm mt-0.5 truncate" style={{ color: "var(--text-secondary)" }}>{addrStr}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            userOpenedEditRef.current = true;
            setSaveError(null);
            setEditing(true);
          }}
          className="inline-flex items-center justify-center min-h-[44px] text-sm font-semibold px-3.5 rounded-lg whitespace-nowrap"
          style={{ color: "var(--primary)", background: "var(--primary-light)" }}
        >
          Change
        </button>
      </div>
    );
  }

  return (
    <div className="p-4 rounded-xl" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
      <AddressForm
        initial={defaultAddress}
        saving={saving}
        error={saveError}
        onSave={async (addr) => {
          setSaving(true);
          setSaveError(null);
          try {
            const outcome = await executeAddressSave(addr, onChange);
            if (outcome.ok) {
              userOpenedEditRef.current = false;
              setEditing(false);
            } else {
              setSaveError(outcome.error);
              setEditing(true);
            }
          } finally {
            setSaving(false);
          }
        }}
        onCancel={
          isComplete
            ? () => {
                userOpenedEditRef.current = false;
                setSaveError(null);
                setEditing(false);
              }
            : undefined
        }
        title="Edit Delivery Address"
      />
    </div>
  );
}
