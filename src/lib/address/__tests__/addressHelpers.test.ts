import { describe, it, expect } from "vitest";
import {
  MAX_ADDRESS_CITY_LENGTH,
  MAX_ADDRESS_FLAT_LENGTH,
  MAX_SAVED_ADDRESSES,
  applyDetectedLocationToForm,
  applyPincodeLookupToForm,
  extractLegacyAddressDraft,
  isValidAddressPincode,
  normalizeSavedAddresses,
  removeSavedAddress,
  setDefaultSavedAddress,
  toOrderDeliveryAddress,
  upsertSavedAddress,
  type SavedAddress,
} from "@/lib/address/addressHelpers";

describe("Batch 4 — addressHelpers (D5 Multiple Saved Addresses & Legacy Compatibility)", () => {
  it("normalizes legacy 1-element addresses[] arrays missing id/label/isDefault/coords and pins default to index 0", () => {
    const normalized = normalizeSavedAddresses(
      [
        {
          flat: "12B",
          street: "Station Road",
          city: "Begusarai",
          pincode: "851101",
          landmark: "Near Clock Tower",
        },
      ],
      1_766_571_000_000
    );

    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toEqual({
      id: "addr-1",
      label: "Home",
      flat: "12B",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
      landmark: "Near Clock Tower",
      lat: null,
      lng: null,
      isDefault: true,
      updatedAtMs: 1_766_571_000_000,
    });
  });

  it("extracts legacy users/{uid}.address string fallback when addresses[] is absent/empty without deleting or mutating it", () => {
    const legacyDoc = {
      name: "Asha",
      address: "  45 Main Market Road, Begusarai  ",
    };

    const draft = extractLegacyAddressDraft(legacyDoc);
    expect(draft).toEqual({
      label: "Home",
      flat: "",
      street: "45 Main Market Road, Begusarai",
      city: "",
      pincode: "",
      landmark: "",
      lat: null,
      lng: null,
    });
    // Legacy field strictly untouched
    expect(legacyDoc.address).toBe("  45 Main Market Road, Begusarai  ");

    // Returns null once structured addresses[] exist
    expect(
      extractLegacyAddressDraft({
        address: "Legacy text",
        addresses: [{ flat: "1", street: "St", city: "Patna", pincode: "800001" }],
      })
    ).toBeNull();
  });

  it("adds and edits individual addresses without wiping sibling entries and keeps default pinned to index 0", () => {
    const r1 = upsertSavedAddress(
      [],
      {
        label: "Home",
        flat: "12A",
        street: "Station Road",
        city: "Begusarai",
        pincode: "851101",
        landmark: "Near Temple",
      },
      { nowMs: 1000, generateId: () => "addr-home" }
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.addresses).toHaveLength(1);
    expect(r1.addresses[0].isDefault).toBe(true);

    // Add second address (Work) -> sibling Home stays untouched at index 0
    const r2 = upsertSavedAddress(
      r1.addresses,
      {
        label: "Work",
        flat: "402",
        street: "Boring Road",
        city: "Patna",
        pincode: "800001",
        lat: 25.612345,
        lng: 85.123456,
      },
      { nowMs: 2000, generateId: () => "addr-work" }
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.addresses).toHaveLength(2);
    expect(r2.addresses[0].id).toBe("addr-home");
    expect(r2.addresses[0].isDefault).toBe(true);
    expect(r2.addresses[1].id).toBe("addr-work");
    expect(r2.addresses[1].isDefault).toBe(false);
    expect(r2.addresses[1].lat).toBe(25.6123);
    expect(r2.addresses[1].lng).toBe(85.1235);

    // Edit Work in place -> Home sibling preserved intact
    const r3 = upsertSavedAddress(
      r2.addresses,
      {
        id: "addr-work",
        label: "Work",
        flat: "405",
        street: "Boring Canal Road",
        city: "Patna",
        pincode: "800001",
        landmark: "Opp Mall",
      },
      { nowMs: 3000 }
    );
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.addresses).toHaveLength(2);
    expect(r3.addresses[0]).toEqual(r2.addresses[0]); // Home untouched
    expect(r3.addresses[1].flat).toBe("405");
    expect(r3.addresses[1].landmark).toBe("Opp Mall");
    expect(r3.addresses[1].isDefault).toBe(false);
  });

  it("setDefaultSavedAddress moves chosen address to index 0 and removeSavedAddress preserves remaining siblings", () => {
    const list = normalizeSavedAddresses([
      { id: "a1", label: "Home", flat: "1", street: "S1", city: "C1", pincode: "851101", isDefault: true },
      { id: "a2", label: "Work", flat: "2", street: "S2", city: "C2", pincode: "800001", isDefault: false },
      { id: "a3", label: "Other", flat: "3", street: "S3", city: "C3", pincode: "823001", isDefault: false },
    ]);

    // Set a3 as default -> moves to index 0, all 3 preserved
    const reordered = setDefaultSavedAddress(list, "a3");
    expect(reordered.map((a) => a.id)).toEqual(["a3", "a1", "a2"]);
    expect(reordered.map((a) => a.isDefault)).toEqual([true, false, false]);

    // Delete non-default a1 -> a3 stays default at index 0, a2 preserved
    const afterDeleteNonDefault = removeSavedAddress(reordered, "a1");
    expect(afterDeleteNonDefault.map((a) => a.id)).toEqual(["a3", "a2"]);
    expect(afterDeleteNonDefault[0].isDefault).toBe(true);

    // Delete default a3 -> a2 promoted to default at index 0
    const afterDeleteDefault = removeSavedAddress(afterDeleteNonDefault, "a3");
    expect(afterDeleteDefault.map((a) => a.id)).toEqual(["a2"]);
    expect(afterDeleteDefault[0].isDefault).toBe(true);

    // Unknown ID for setDefault returns normalized list unchanged
    expect(setDefaultSavedAddress(afterDeleteDefault, "missing-id")).toEqual(afterDeleteDefault);
  });

  it("enforces maximum 10 saved addresses while still allowing in-place edit at capacity", () => {
    let list: SavedAddress[] = [];
    for (let i = 1; i <= MAX_SAVED_ADDRESSES; i++) {
      const res = upsertSavedAddress(
        list,
        {
          label: "Home",
          flat: `Flat ${i}`,
          street: `Street ${i}`,
          city: "Patna",
          pincode: "800001",
        },
        { nowMs: i * 1000, generateId: () => `addr-${i}` }
      );
      expect(res.ok).toBe(true);
      if (res.ok) list = res.addresses;
    }
    expect(list).toHaveLength(10);

    // Adding 11th address fails cleanly
    const eleventh = upsertSavedAddress(
      list,
      { label: "Other", flat: "11", street: "S11", city: "Patna", pincode: "800001" },
      { generateId: () => "addr-11" }
    );
    expect(eleventh.ok).toBe(false);
    if (!eleventh.ok) expect(eleventh.code).toBe("MAX_ADDRESSES_REACHED");

    // In-place edit of existing 10th entry still succeeds
    const editAtCap = upsertSavedAddress(list, {
      id: "addr-10",
      label: "Work",
      flat: "Flat 10 Updated",
      street: "Street 10",
      city: "Patna",
      pincode: "800001",
    });
    expect(editAtCap.ok).toBe(true);
    if (editAtCap.ok) {
      expect(editAtCap.addresses).toHaveLength(10);
      expect(editAtCap.addresses.find((a) => a.id === "addr-10")?.flat).toBe("Flat 10 Updated");
    }
  });

  it("enforces strict 6-digit Indian pincode validation and field length limits", () => {
    expect(isValidAddressPincode("851101")).toBe(true);
    expect(isValidAddressPincode("800001")).toBe(true);
    expect(isValidAddressPincode("000123")).toBe(false);
    expect(isValidAddressPincode("85110")).toBe(false);
    expect(isValidAddressPincode("8511011")).toBe(false);
    expect(isValidAddressPincode("abcdef")).toBe(false);
    expect(isValidAddressPincode("")).toBe(false);

    const badPin = upsertSavedAddress([], {
      flat: "12",
      street: "St",
      city: "Patna",
      pincode: "012345",
    });
    expect(badPin.ok).toBe(false);
    if (!badPin.ok) expect(badPin.code).toBe("INVALID_PINCODE");

    const tooLongFlat = upsertSavedAddress([], {
      flat: "x".repeat(MAX_ADDRESS_FLAT_LENGTH + 1),
      street: "St",
      city: "Patna",
      pincode: "800001",
    });
    expect(tooLongFlat.ok).toBe(false);
    if (!tooLongFlat.ok) expect(tooLongFlat.code).toBe("FIELD_TOO_LONG");

    const tooLongCity = upsertSavedAddress([], {
      flat: "1",
      street: "St",
      city: "c".repeat(MAX_ADDRESS_CITY_LENGTH + 1),
      pincode: "800001",
    });
    expect(tooLongCity.ok).toBe(false);
    if (!tooLongCity.ok) expect(tooLongCity.code).toBe("FIELD_TOO_LONG");
  });

  it("toOrderDeliveryAddress strictly strips UI metadata (id, label, isDefault, updatedAtMs) and keeps clean order fields", () => {
    const saved: SavedAddress = {
      id: "addr-1",
      label: "Home",
      flat: "12A",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
      landmark: "Near Clock Tower",
      lat: 25.418249,
      lng: 86.127261,
      isDefault: true,
      updatedAtMs: 1_766_571_000_000,
    };

    const orderAddr = toOrderDeliveryAddress(saved);
    expect(orderAddr).toEqual({
      flat: "12A",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
      landmark: "Near Clock Tower",
      lat: 25.4182,
      lng: 86.1273,
    });
    expect("id" in orderAddr).toBe(false);
    expect("label" in orderAddr).toBe(false);
    expect("isDefault" in orderAddr).toBe(false);
    expect("updatedAtMs" in orderAddr).toBe(false);

    // Omits empty landmark and null coordinates cleanly
    const minimal = toOrderDeliveryAddress({
      ...saved,
      landmark: "   ",
      lat: null,
      lng: null,
    });
    expect(minimal).toEqual({
      flat: "12A",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
    });
  });

  it("handles empty, malformed, and duplicate-ID inputs safely during normalization", () => {
    expect(normalizeSavedAddresses(null)).toEqual([]);
    expect(normalizeSavedAddresses("invalid")).toEqual([]);
    expect(normalizeSavedAddresses([null, 42, {}, { flat: "", street: "", city: "", pincode: "" }])).toEqual([]);

    const deduped = normalizeSavedAddresses([
      { id: "dup", flat: "1", street: "S1", city: "C1", pincode: "851101" },
      { id: "dup", flat: "2", street: "S2", city: "C2", pincode: "800001", isDefault: true },
    ]);
    expect(deduped).toHaveLength(2);
    expect(deduped[0].flat).toBe("2"); // pinned default at index 0
    expect(deduped[0].isDefault).toBe(true);
    expect(deduped[0].id).not.toBe(deduped[1].id);
  });

  it("autofill merge helpers never overwrite typed flat or landmark", () => {
    const existing = {
      label: "Home",
      flat: "Flat 304, Krishna Residency",
      street: "",
      city: "",
      pincode: "",
      landmark: "Opposite Durga Mandir",
      lat: null,
      lng: null,
    };

    const afterGps = applyDetectedLocationToForm(existing, {
      street: "Station Road, Lohia Nagar",
      city: "Begusarai",
      pincode: "851101",
      lat: 25.418249,
      lng: 86.127261,
    });
    expect(afterGps.flat).toBe("Flat 304, Krishna Residency");
    expect(afterGps.landmark).toBe("Opposite Durga Mandir");
    expect(afterGps.street).toBe("Station Road, Lohia Nagar");
    expect(afterGps.city).toBe("Begusarai");
    expect(afterGps.pincode).toBe("851101");
    expect(afterGps.lat).toBe(25.4182);
    expect(afterGps.lng).toBe(86.1273);

    const afterPin = applyPincodeLookupToForm(
      { ...existing, pincode: "800001" },
      { found: true, city: "Patna", district: "Patna" }
    );
    expect(afterPin.flat).toBe("Flat 304, Krishna Residency");
    expect(afterPin.landmark).toBe("Opposite Durga Mandir");
    expect(afterPin.city).toBe("Patna");
  });
});
