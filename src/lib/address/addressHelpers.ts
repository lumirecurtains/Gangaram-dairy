// ============================================================
// MULTIPLE SAVED ADDRESSES (D5) & AUTOFILL MERGE HELPERS
// Step 2 — Batch 4: Pure, Backward-Compatible Address CRUD
//
// Invariants:
// - Maximum 10 saved addresses per user (MAX_SAVED_ADDRESSES = 10)
// - Default address is ALWAYS pinned at index 0 with isDefault = true
// - Sibling addresses are NEVER wiped on add/edit/delete
// - Legacy users/{uid}.address string is NEVER overwritten or deleted
// - Strict 6-digit Indian pincode validation (/^[1-9]\d{5}$/)
// - toOrderDeliveryAddress() strips UI-only metadata (id, label, isDefault, updatedAtMs)
// - Autofill helpers NEVER overwrite user-typed flat or landmark
// ============================================================

import type { DeliveryAddress } from "@/lib/firestoreSchema";
import {
  INDIAN_PINCODE_REGEX,
  isValidCoordinatePair,
  normalizeIndianPincode,
} from "@/lib/location/zoneResolver";

export const MAX_SAVED_ADDRESSES = 10;
export const ADDRESS_LABEL_PRESETS = ["Home", "Work", "Other"] as const;
export type AddressLabelPreset = (typeof ADDRESS_LABEL_PRESETS)[number];

export const MAX_ADDRESS_LABEL_LENGTH = 30;
export const MAX_ADDRESS_FLAT_LENGTH = 120;
export const MAX_ADDRESS_STREET_LENGTH = 200;
export const MAX_ADDRESS_CITY_LENGTH = 80;
export const MAX_ADDRESS_LANDMARK_LENGTH = 150;

export interface SavedAddress {
  id: string;
  label: string;
  flat: string;
  street: string;
  city: string;
  pincode: string;
  landmark: string;
  lat: number | null;
  lng: number | null;
  isDefault: boolean;
  updatedAtMs: number;
}

export interface SavedAddressInput {
  id?: string;
  label?: string;
  flat: string;
  street: string;
  city: string;
  pincode: string;
  landmark?: string;
  lat?: number | null;
  lng?: number | null;
  isDefault?: boolean;
  updatedAtMs?: number;
}

export type UpsertSavedAddressResult =
  | { ok: true; addresses: SavedAddress[]; saved: SavedAddress }
  | {
      ok: false;
      code:
        | "REQUIRED_FIELDS_MISSING"
        | "INVALID_PINCODE"
        | "FIELD_TOO_LONG"
        | "MAX_ADDRESSES_REACHED";
      error: string;
    };

function roundCoord4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function cleanLabel(raw: unknown): string {
  const cleaned = cleanText(raw, MAX_ADDRESS_LABEL_LENGTH);
  return cleaned || "Home";
}

export function isValidAddressPincode(raw: unknown): boolean {
  const normalized = normalizeIndianPincode(raw);
  return normalized !== null && INDIAN_PINCODE_REGEX.test(normalized);
}

function pinDefaultAtIndexZero(list: SavedAddress[]): SavedAddress[] {
  if (list.length === 0) return [];
  const defaultIdx = list.findIndex((a) => a.isDefault === true);
  const chosenIdx = defaultIdx >= 0 ? defaultIdx : 0;
  const ordered = [
    list[chosenIdx],
    ...list.slice(0, chosenIdx),
    ...list.slice(chosenIdx + 1),
  ];
  return ordered.map((addr, idx) => ({
    ...addr,
    isDefault: idx === 0,
  }));
}

/**
 * Normalizes a raw Firestore users/{uid}.addresses array into clean SavedAddress entries.
 * - Backward-compatible with legacy 1-element arrays missing id/label/isDefault/lat/lng.
 * - Enforces MAX_SAVED_ADDRESSES (10), field length limits, unique IDs, and default at index 0.
 */
export function normalizeSavedAddresses(
  rawAddresses: unknown,
  nowMs: number = Date.now()
): SavedAddress[] {
  if (!Array.isArray(rawAddresses) || rawAddresses.length === 0) {
    return [];
  }

  const seenIds = new Set<string>();
  const normalized: SavedAddress[] = [];

  for (let i = 0; i < rawAddresses.length && normalized.length < MAX_SAVED_ADDRESSES; i++) {
    const item = rawAddresses[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;

    const flat = cleanText(record.flat, MAX_ADDRESS_FLAT_LENGTH);
    const street = cleanText(record.street, MAX_ADDRESS_STREET_LENGTH);
    const city = cleanText(record.city, MAX_ADDRESS_CITY_LENGTH);
    const rawPin = typeof record.pincode === "string" || typeof record.pincode === "number"
      ? String(record.pincode).trim()
      : "";
    const pincode = normalizeIndianPincode(rawPin) ?? rawPin.slice(0, 6);
    const landmark = cleanText(record.landmark, MAX_ADDRESS_LANDMARK_LENGTH);

    // Skip completely empty entries
    if (!flat && !street && !city && !pincode) continue;

    let id =
      typeof record.id === "string" && record.id.trim()
        ? record.id.trim().slice(0, 64)
        : `addr-${i + 1}`;
    while (seenIds.has(id)) {
      id = `${id}-${normalized.length + 1}`;
    }
    seenIds.add(id);

    const hasCoords = isValidCoordinatePair(record.lat, record.lng);
    const updatedAtMs =
      typeof record.updatedAtMs === "number" && Number.isFinite(record.updatedAtMs)
        ? record.updatedAtMs
        : nowMs;

    normalized.push({
      id,
      label: cleanLabel(record.label),
      flat,
      street,
      city,
      pincode,
      landmark,
      lat: hasCoords ? roundCoord4(record.lat as number) : null,
      lng: hasCoords ? roundCoord4(record.lng as number) : null,
      isDefault: record.isDefault === true,
      updatedAtMs,
    });
  }

  return pinDefaultAtIndexZero(normalized);
}

/**
 * Non-destructive backward-compatible fallback when users/{uid}.addresses is empty/absent
 * and legacy string users/{uid}.address exists.
 * Never mutates or deletes users/{uid}.address.
 */
export function extractLegacyAddressDraft(
  userDocData: Record<string, unknown> | null | undefined
): SavedAddressInput | null {
  if (!userDocData || typeof userDocData !== "object") return null;
  const existing = normalizeSavedAddresses(userDocData.addresses);
  if (existing.length > 0) return null;

  const legacyStreet = cleanText(userDocData.address, MAX_ADDRESS_STREET_LENGTH);
  if (!legacyStreet) return null;

  return {
    label: "Home",
    flat: "",
    street: legacyStreet,
    city: "",
    pincode: "",
    landmark: "",
    lat: null,
    lng: null,
  };
}

/**
 * Adds a new saved address or updates an existing one in place by id.
 * Preserves all sibling addresses, enforces 10-address cap, validates 6-digit Indian pincode,
 * enforces field length limits, and maintains default-at-index-0 invariant.
 */
export function upsertSavedAddress(
  existing: ReadonlyArray<SavedAddress>,
  input: SavedAddressInput,
  options?: {
    makeDefault?: boolean;
    nowMs?: number;
    generateId?: () => string;
  }
): UpsertSavedAddressResult {
  const nowMs = options?.nowMs ?? Date.now();
  const baseList = normalizeSavedAddresses(existing, nowMs);

  const rawFlat = typeof input.flat === "string" ? input.flat.trim() : "";
  const rawStreet = typeof input.street === "string" ? input.street.trim() : "";
  const rawCity = typeof input.city === "string" ? input.city.trim() : "";
  const rawPincode = typeof input.pincode === "string" ? input.pincode.trim() : "";
  const rawLandmark = typeof input.landmark === "string" ? input.landmark.trim() : "";
  const rawLabel = typeof input.label === "string" ? input.label.trim() : "";

  if (!rawFlat || !rawStreet || !rawCity || !rawPincode) {
    return {
      ok: false,
      code: "REQUIRED_FIELDS_MISSING",
      error: "Flat/House, Street/Area, City, and Pincode are required.",
    };
  }

  if (
    rawFlat.length > MAX_ADDRESS_FLAT_LENGTH ||
    rawStreet.length > MAX_ADDRESS_STREET_LENGTH ||
    rawCity.length > MAX_ADDRESS_CITY_LENGTH ||
    rawLandmark.length > MAX_ADDRESS_LANDMARK_LENGTH ||
    rawLabel.length > MAX_ADDRESS_LABEL_LENGTH
  ) {
    return {
      ok: false,
      code: "FIELD_TOO_LONG",
      error: "One or more address fields exceed the maximum allowed length.",
    };
  }

  const normalizedPin = normalizeIndianPincode(rawPincode);
  if (!normalizedPin || !INDIAN_PINCODE_REGEX.test(normalizedPin)) {
    return {
      ok: false,
      code: "INVALID_PINCODE",
      error: "Please enter a valid 6-digit Indian pincode.",
    };
  }

  const hasCoords = isValidCoordinatePair(input.lat, input.lng);
  const existingIdx =
    typeof input.id === "string" && input.id.trim()
      ? baseList.findIndex((a) => a.id === input.id!.trim())
      : -1;

  if (existingIdx === -1 && baseList.length >= MAX_SAVED_ADDRESSES) {
    return {
      ok: false,
      code: "MAX_ADDRESSES_REACHED",
      error: `You can save up to ${MAX_SAVED_ADDRESSES} addresses. Delete an existing address to add a new one.`,
    };
  }

  const resolvedId =
    existingIdx >= 0
      ? baseList[existingIdx].id
      : typeof input.id === "string" && input.id.trim()
        ? input.id.trim().slice(0, 64)
        : options?.generateId
          ? options.generateId()
          : `addr-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;

  const shouldBeDefault =
    options?.makeDefault === true ||
    input.isDefault === true ||
    baseList.length === 0 ||
    (existingIdx >= 0 && baseList[existingIdx].isDefault);

  const savedEntry: SavedAddress = {
    id: resolvedId,
    label: cleanLabel(rawLabel),
    flat: cleanText(rawFlat, MAX_ADDRESS_FLAT_LENGTH),
    street: cleanText(rawStreet, MAX_ADDRESS_STREET_LENGTH),
    city: cleanText(rawCity, MAX_ADDRESS_CITY_LENGTH),
    pincode: normalizedPin,
    landmark: cleanText(rawLandmark, MAX_ADDRESS_LANDMARK_LENGTH),
    lat: hasCoords ? roundCoord4(input.lat as number) : null,
    lng: hasCoords ? roundCoord4(input.lng as number) : null,
    isDefault: shouldBeDefault,
    updatedAtMs: nowMs,
  };

  let nextList: SavedAddress[];
  if (existingIdx >= 0) {
    nextList = baseList.map((item, idx) =>
      idx === existingIdx
        ? savedEntry
        : shouldBeDefault
          ? { ...item, isDefault: false }
          : item
    );
  } else {
    nextList = shouldBeDefault
      ? [savedEntry, ...baseList.map((item) => ({ ...item, isDefault: false }))]
      : [...baseList, savedEntry];
  }

  const pinned = pinDefaultAtIndexZero(nextList);
  const finalSaved = pinned.find((a) => a.id === savedEntry.id) ?? savedEntry;

  return {
    ok: true,
    addresses: pinned,
    saved: finalSaved,
  };
}

/**
 * Deletes an address by ID without altering remaining siblings.
 * Re-pins index 0 as default if the removed address was previously default.
 */
export function removeSavedAddress(
  existing: ReadonlyArray<SavedAddress>,
  addressId: string
): SavedAddress[] {
  const baseList = normalizeSavedAddresses(existing);
  const filtered = baseList.filter((a) => a.id !== addressId);
  return pinDefaultAtIndexZero(filtered);
}

/**
 * Sets the target address as default and moves it to index 0 without losing any sibling.
 */
export function setDefaultSavedAddress(
  existing: ReadonlyArray<SavedAddress>,
  addressId: string
): SavedAddress[] {
  const baseList = normalizeSavedAddresses(existing);
  const targetIdx = baseList.findIndex((a) => a.id === addressId);
  if (targetIdx === -1) return baseList;

  const updated = baseList.map((item, idx) => ({
    ...item,
    isDefault: idx === targetIdx,
  }));
  return pinDefaultAtIndexZero(updated);
}

/**
 * Converts a saved or form address into the clean deliveryAddress payload expected by
 * POST /api/v1/orders. Strictly strips UI-only metadata (id, label, isDefault, updatedAtMs).
 */
export function toOrderDeliveryAddress(
  address: Partial<SavedAddress> | DeliveryAddress
): DeliveryAddress {
  const flat = cleanText(address.flat, MAX_ADDRESS_FLAT_LENGTH);
  const street = cleanText(address.street, MAX_ADDRESS_STREET_LENGTH);
  const city = cleanText(address.city, MAX_ADDRESS_CITY_LENGTH);
  const rawPin = typeof address.pincode === "string" ? address.pincode.trim() : "";
  const pincode = normalizeIndianPincode(rawPin) ?? rawPin;
  const landmark = cleanText(address.landmark, MAX_ADDRESS_LANDMARK_LENGTH);
  const hasCoords = isValidCoordinatePair(address.lat, address.lng);

  return {
    flat,
    street,
    city,
    pincode,
    ...(landmark ? { landmark } : {}),
    ...(hasCoords
      ? {
          lat: roundCoord4(address.lat as number),
          lng: roundCoord4(address.lng as number),
        }
      : {}),
  };
}

// ============================================================
// NON-DESTRUCTIVE AUTOFILL MERGE HELPERS (NEVER OVERWRITE flat OR landmark)
// ============================================================

export interface EditableAddressFields {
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

/**
 * Merges a GPS reverse-geocode result into AddressForm state.
 * Updates ONLY city, street, pincode (when valid 6-digit), and hidden lat/lng.
 * - NEVER overwrites user-typed flat or landmark.
 * - If reverse-geocode resolved cleanly (`typeof detected.street === "string"`) with an
 *   empty street `""`, clears stale mismatched street values instead of keeping e.g. "Test Street".
 * - On provider failure (`detected.street === undefined`), preserves `current.street` intact.
 */
export function applyDetectedLocationToForm(
  current: EditableAddressFields,
  detected: {
    street?: string | null;
    city?: string | null;
    pincode?: string | null;
    lat?: number | null;
    lng?: number | null;
  }
): EditableAddressFields {
  const hasExplicitStreetField = typeof detected.street === "string";
  const nextStreet = cleanText(detected.street, MAX_ADDRESS_STREET_LENGTH);
  const nextCity = cleanText(detected.city, MAX_ADDRESS_CITY_LENGTH);
  const nextPin = normalizeIndianPincode(detected.pincode);
  const hasCoords = isValidCoordinatePair(detected.lat, detected.lng);

  return {
    ...current,
    // Strictly preserve flat and landmark untouched
    flat: current.flat,
    landmark: current.landmark,
    street: hasExplicitStreetField ? nextStreet : current.street,
    city: nextCity || current.city,
    pincode: nextPin ?? current.pincode,
    lat: hasCoords ? roundCoord4(detected.lat as number) : current.lat ?? null,
    lng: hasCoords ? roundCoord4(detected.lng as number) : current.lng ?? null,
  };
}

/**
 * Merges an India Post pincode lookup result into AddressForm state.
 * Updates ONLY city (when returned non-empty).
 * NEVER overwrites flat or landmark.
 */
export function applyPincodeLookupToForm(
  current: EditableAddressFields,
  lookup: {
    found: boolean;
    city?: string | null;
    district?: string | null;
  }
): EditableAddressFields {
  if (!lookup.found) return current;
  const nextCity =
    cleanText(lookup.city, MAX_ADDRESS_CITY_LENGTH) ||
    cleanText(lookup.district, MAX_ADDRESS_CITY_LENGTH);
  if (!nextCity) return current;

  return {
    ...current,
    // Strictly preserve flat and landmark untouched
    flat: current.flat,
    landmark: current.landmark,
    city: nextCity,
  };
}
