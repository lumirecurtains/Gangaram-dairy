"use client";

import { useEffect, useRef, useState } from "react";
import { Check, MapPin, Pencil, Plus, Star, Trash2 } from "lucide-react";
import {
  MAX_SAVED_ADDRESSES,
  isValidAddressPincode,
  type SavedAddress,
  type SavedAddressInput,
} from "@/lib/address/addressHelpers";
import { AddressForm, type AddressData } from "./AddressForm";

export interface AddressSelectorProps {
  // Backward-compatible single-address props
  defaultAddress?: AddressData;
  onChange?: (address: AddressData) => void | Promise<void>;

  // Multi-address props (D5)
  addresses?: SavedAddress[];
  selectedAddressId?: string | null;
  legacyDraft?: SavedAddressInput | null;
  showLegacyNotice?: boolean;
  onSelect?: (address: SavedAddress) => void;
  onSaveAddress?: (
    address: AddressData,
    options?: { makeDefault?: boolean }
  ) => void | Promise<void>;
  onDeleteAddress?: (addressId: string) => void | Promise<void>;
  onSetDefault?: (addressId: string) => void | Promise<void>;
  maxAddresses?: number;
}

const EMPTY_ADDRESS: AddressData = {
  label: "Home",
  flat: "",
  street: "",
  city: "",
  pincode: "",
  landmark: "",
  lat: null,
  lng: null,
};

export function isAddressComplete(address: AddressData): boolean {
  return Boolean(
    address.flat?.trim() &&
      address.street?.trim() &&
      address.city?.trim() &&
      address.pincode?.trim() &&
      isValidAddressPincode(address.pincode)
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

function formatAddressLine(addr: Pick<AddressData, "flat" | "street" | "city" | "pincode">): string {
  const deduped: string[] = [];
  for (const part of [addr.flat, addr.street, addr.city, addr.pincode]) {
    const trimmed = typeof part === "string" ? part.trim() : "";
    if (!trimmed) continue;
    const prev = deduped[deduped.length - 1];
    if (prev && prev.toLowerCase() === trimmed.toLowerCase()) continue;
    deduped.push(trimmed);
  }
  return deduped.join(", ");
}

function SingleAddressSelector({
  defaultAddress,
  onChange,
}: {
  defaultAddress: AddressData;
  onChange: (address: AddressData) => void | Promise<void>;
}) {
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
    const addrStr = formatAddressLine(defaultAddress);

    return (
      <div
        className="flex items-start gap-3 p-4 rounded-xl"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        <MapPin
          className="w-5 h-5 mt-0.5 flex-shrink-0"
          style={{ color: "var(--primary)" }}
          aria-hidden="true"
        />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium">Delivering to</p>
          <p className="text-sm mt-0.5 truncate" style={{ color: "var(--text-secondary)" }}>
            {addrStr}
          </p>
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
    <div
      className="p-4 rounded-xl"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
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

type MultiMode =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "edit"; address: SavedAddress };

export function AddressSelector(props: AddressSelectorProps) {
  const isMultiMode = Array.isArray(props.addresses);

  if (!isMultiMode) {
    return (
      <SingleAddressSelector
        defaultAddress={props.defaultAddress ?? EMPTY_ADDRESS}
        onChange={props.onChange ?? (() => {})}
      />
    );
  }

  return (
    <MultiAddressSelector
      addresses={props.addresses ?? []}
      selectedAddressId={props.selectedAddressId ?? null}
      legacyDraft={props.legacyDraft ?? null}
      showLegacyNotice={props.showLegacyNotice}
      onSelect={props.onSelect}
      onSaveAddress={props.onSaveAddress}
      onDeleteAddress={props.onDeleteAddress}
      onSetDefault={props.onSetDefault}
      maxAddresses={props.maxAddresses ?? MAX_SAVED_ADDRESSES}
    />
  );
}

function MultiAddressSelector({
  addresses,
  selectedAddressId,
  legacyDraft,
  showLegacyNotice,
  onSelect,
  onSaveAddress,
  onDeleteAddress,
  onSetDefault,
  maxAddresses,
}: {
  addresses: SavedAddress[];
  selectedAddressId: string | null;
  legacyDraft: SavedAddressInput | null;
  showLegacyNotice?: boolean;
  onSelect?: (address: SavedAddress) => void;
  onSaveAddress?: (
    address: AddressData,
    options?: { makeDefault?: boolean }
  ) => void | Promise<void>;
  onDeleteAddress?: (addressId: string) => void | Promise<void>;
  onSetDefault?: (addressId: string) => void | Promise<void>;
  maxAddresses: number;
}) {
  const [mode, setMode] = useState<MultiMode>(() =>
    addresses.length === 0 ? { kind: "add" } : { kind: "list" }
  );
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (addresses.length === 0 && mode.kind === "list") {
      setMode({ kind: "add" });
    }
  }, [addresses.length, mode.kind]);

  const activeId = selectedAddressId ?? addresses[0]?.id ?? null;
  const atCap = addresses.length >= maxAddresses;

  if (mode.kind === "add" || mode.kind === "edit") {
    const formInitial: Partial<AddressData> =
      mode.kind === "edit"
        ? mode.address
        : legacyDraft
          ? {
              label: legacyDraft.label || "Home",
              flat: legacyDraft.flat || "",
              street: legacyDraft.street || "",
              city: legacyDraft.city || "",
              pincode: legacyDraft.pincode || "",
              landmark: legacyDraft.landmark || "",
              lat: legacyDraft.lat ?? null,
              lng: legacyDraft.lng ?? null,
            }
          : EMPTY_ADDRESS;

    return (
      <div
        className="p-4 rounded-xl space-y-3"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        {mode.kind === "add" &&
          addresses.length === 0 &&
          legacyDraft &&
          (showLegacyNotice ?? Boolean(legacyDraft)) && (
          <p className="text-xs rounded-lg p-2.5" style={{ background: "var(--bg)", color: "var(--text-secondary)" }}>
            We prefilled your previous address text below. Add your flat number, city, and pincode to save it.
          </p>
        )}
        <AddressForm
          initial={formInitial}
          saving={saving}
          error={actionError}
          title={mode.kind === "edit" ? "Edit Saved Address" : "Add Delivery Address"}
          onSave={async (addr) => {
            if (!onSaveAddress) return;
            setSaving(true);
            setActionError(null);
            try {
              const outcome = await executeAddressSave(addr, (a) =>
                onSaveAddress(a, { makeDefault: addresses.length === 0 })
              );
              if (outcome.ok) {
                setMode({ kind: "list" });
              } else {
                setActionError(outcome.error);
              }
            } finally {
              setSaving(false);
            }
          }}
          onCancel={
            addresses.length > 0
              ? () => {
                  setActionError(null);
                  setMode({ kind: "list" });
                }
              : undefined
          }
        />
      </div>
    );
  }

  return (
    <section
      aria-label="Saved Delivery Addresses"
      className="p-4 rounded-xl space-y-3"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MapPin className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
          <h2 className="text-sm font-bold heading-tight">
            Delivery Addresses ({addresses.length}/{maxAddresses})
          </h2>
        </div>
        {onSaveAddress && !atCap && (
          <button
            type="button"
            onClick={() => {
              setActionError(null);
              setMode({ kind: "add" });
            }}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl text-xs font-semibold"
            style={{ background: "var(--primary-light)", color: "var(--primary)" }}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Add Address
          </button>
        )}
      </div>

      {atCap && (
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          Maximum {maxAddresses} saved addresses reached. Delete an address to add a new one.
        </p>
      )}

      {actionError && (
        <p role="alert" className="text-xs font-medium" style={{ color: "var(--error)" }}>
          {actionError}
        </p>
      )}

      <div className="space-y-2.5">
        {addresses.map((addr) => {
          const isSelected = addr.id === activeId;
          const isBusy = busyId === addr.id;
          return (
            <div
              key={addr.id}
              className="rounded-xl p-3.5 space-y-2.5 transition-all"
              style={{
                background: "var(--bg)",
                border: `1.5px solid ${isSelected ? "var(--primary)" : "var(--border)"}`,
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelect?.(addr)}
                  aria-pressed={isSelected}
                  className="flex-1 text-left min-h-[44px] flex flex-col justify-center"
                >
                  <div className="flex items-center flex-wrap gap-1.5 mb-1">
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: "var(--primary-light)", color: "var(--primary)" }}>
                      {addr.label}
                    </span>
                    {addr.isDefault && (
                      <span
                        className="text-[11px] font-semibold px-2 py-0.5 rounded-full"
                        style={{ background: "var(--accent-light)", color: "var(--accent)" }}
                      >
                        Default
                      </span>
                    )}
                    {isSelected && (
                      <span
                        className="inline-flex items-center gap-0.5 text-[11px] font-semibold"
                        style={{ color: "var(--primary)" }}
                      >
                        <Check className="w-3 h-3" aria-hidden="true" /> Selected
                      </span>
                    )}
                  </div>
                  <p className="text-sm font-medium">{formatAddressLine(addr)}</p>
                  {addr.landmark && (
                    <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                      Landmark: {addr.landmark}
                    </p>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1 border-t" style={{ borderColor: "var(--border)" }}>
                {onSaveAddress && (
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-label={`Edit ${addr.label} address`}
                    onClick={() => {
                      setActionError(null);
                      setMode({ kind: "edit", address: addr });
                    }}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-semibold"
                    style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                    Edit
                  </button>
                )}

                {onSetDefault && !addr.isDefault && (
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-label={`Set ${addr.label} as default address`}
                    onClick={async () => {
                      setBusyId(addr.id);
                      setActionError(null);
                      try {
                        await onSetDefault(addr.id);
                      } catch (err: unknown) {
                        setActionError(
                          err instanceof Error ? err.message : "Could not update default address."
                        );
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-semibold"
                    style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
                  >
                    <Star className="w-3.5 h-3.5" aria-hidden="true" />
                    Set Default
                  </button>
                )}

                {onDeleteAddress && (
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-label={`Delete ${addr.label} address`}
                    onClick={async () => {
                      setBusyId(addr.id);
                      setActionError(null);
                      try {
                        await onDeleteAddress(addr.id);
                      } catch (err: unknown) {
                        setActionError(
                          err instanceof Error ? err.message : "Could not delete address."
                        );
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-semibold ml-auto"
                    style={{ color: "var(--error)", background: "var(--surface)", border: "1px solid var(--border)" }}
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Delete
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
