import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  AddressForm,
  PINCODE_ASSIST_DEBOUNCE_MS,
  createPincodeAutoAssistController,
  runDetectCurrentLocationAutofill,
  type AddressData,
} from "@/lib/components/address/AddressForm";
import {
  AddressSelector,
  executeAddressSave,
  isAddressComplete,
} from "@/lib/components/address/AddressSelector";
import {
  MAX_SAVED_ADDRESSES,
  normalizeSavedAddresses,
  removeSavedAddress,
  setDefaultSavedAddress,
  upsertSavedAddress,
  type SavedAddress,
} from "@/lib/address/addressHelpers";
import type {
  DetectCurrentLocationResult,
  PincodeLookupClientResult,
} from "@/lib/location/geocodingClient";

describe("Batch 4 — AddressForm ₹0 Autofill, Pincode Auto-Assist & Multi-Address AddressSelector", () => {
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  });

  // =========================================================================
  // A. GPS DETECT CURRENT LOCATION AUTOFILL CONTRACT
  // =========================================================================
  it("GPS detection populates only city/street/pincode/lat/lng, preserves typed flat & landmark, and focuses #address-flat", async () => {
    const focusFlat = vi.fn();
    const typedForm: AddressData = {
      label: "Work",
      flat: "Cabin 9, 2nd Floor",
      street: "",
      city: "",
      pincode: "",
      landmark: "Next to SBI ATM",
      lat: null,
      lng: null,
    };

    const outcome = await runDetectCurrentLocationAutofill({
      current: typedForm,
      detectFn: async (): Promise<DetectCurrentLocationResult> => ({
        ok: true,
        lat: 25.4182,
        lng: 86.1273,
        cached: false,
        address: {
          street: "Station Road, Lohia Nagar",
          city: "Begusarai",
          state: "Bihar",
          pincode: "851101",
        },
        fallbackToManual: false,
      }),
      focusFlat,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.errorMessage).toBeNull();
    expect(outcome.statusMessage).toContain("Flat / House");
    expect(focusFlat).toHaveBeenCalledTimes(1);

    // Strictly preserves existing typed flat, landmark, and label
    expect(outcome.nextAddress.flat).toBe("Cabin 9, 2nd Floor");
    expect(outcome.nextAddress.landmark).toBe("Next to SBI ATM");
    expect(outcome.nextAddress.label).toBe("Work");

    // Populates permitted fields only
    expect(outcome.nextAddress.street).toBe("Station Road, Lohia Nagar");
    expect(outcome.nextAddress.city).toBe("Begusarai");
    expect(outcome.nextAddress.pincode).toBe("851101");
    expect(outcome.nextAddress.lat).toBe(25.4182);
    expect(outcome.nextAddress.lng).toBe(86.1273);
  });

  it("handles GPS permission denied, timeout, and provider failure gracefully while keeping manual entry intact", async () => {
    const focusFlat = vi.fn();
    const current: AddressData = {
      label: "Home",
      flat: "12A",
      street: "Typed Street",
      city: "Begusarai",
      pincode: "851101",
      landmark: "Typed Landmark",
      lat: null,
      lng: null,
    };

    // 1. Permission denied
    const denied = await runDetectCurrentLocationAutofill({
      current,
      detectFn: async () => ({
        ok: false,
        lat: null,
        lng: null,
        code: "PERMISSION_DENIED",
        message: "Location permission was denied. Please enter your pincode or address manually.",
        address: null,
        fallbackToManual: true,
      }),
      focusFlat,
    });
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe("PERMISSION_DENIED");
    expect(denied.errorMessage).toContain("manually");
    expect(denied.nextAddress).toEqual(current);
    expect(focusFlat).not.toHaveBeenCalled();

    // 2. Timeout
    const timedOut = await runDetectCurrentLocationAutofill({
      current,
      detectFn: async () => ({
        ok: false,
        lat: null,
        lng: null,
        code: "TIMEOUT",
        message: "Location detection timed out. Please retry or enter your address manually.",
        address: null,
        fallbackToManual: true,
      }),
      focusFlat,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.code).toBe("TIMEOUT");
    expect(timedOut.nextAddress).toEqual(current);

    // 3. Provider failure after GPS succeeded -> keeps rounded coords, never overwrites manual fields
    const providerFail = await runDetectCurrentLocationAutofill({
      current,
      detectFn: async () => ({
        ok: false,
        lat: 25.4182,
        lng: 86.1273,
        code: "PROVIDER_UNAVAILABLE",
        message: "Couldn't detect address automatically — please enter manually.",
        address: null,
        fallbackToManual: true,
      }),
      focusFlat,
    });
    expect(providerFail.ok).toBe(false);
    expect(providerFail.code).toBe("PROVIDER_UNAVAILABLE");
    expect(providerFail.nextAddress.flat).toBe("12A");
    expect(providerFail.nextAddress.landmark).toBe("Typed Landmark");
    expect(providerFail.nextAddress.street).toBe("Typed Street");
    expect(providerFail.nextAddress.lat).toBe(25.4182);
    expect(providerFail.nextAddress.lng).toBe(86.1273);
  });

  // =========================================================================
  // B. PINCODE AUTO-ASSIST: VALIDATION, DEBOUNCE & STALE RESPONSE PROTECTION
  // =========================================================================
  it("debounces valid 6-digit pincode lookup, ignores invalid/incomplete pincodes, and discards stale async responses", async () => {
    vi.useFakeTimers();

    const lookupMock = vi.fn();
    const results: Array<{ pincode: string; result: PincodeLookupClientResult }> = [];

    const controller = createPincodeAutoAssistController({
      debounceMs: PINCODE_ASSIST_DEBOUNCE_MS,
      lookupFn: lookupMock,
      onResult: (pincode, result) => results.push({ pincode, result }),
    });

    // Incomplete / invalid pincodes NEVER trigger lookup
    controller.schedule("8511");
    controller.schedule("000123");
    controller.schedule("abc123");
    await vi.advanceTimersByTimeAsync(PINCODE_ASSIST_DEBOUNCE_MS + 100);
    expect(lookupMock).not.toHaveBeenCalled();

    // Debounce collapses rapid typing before 350ms
    let resolveFirst!: (res: PincodeLookupClientResult) => void;
    let resolveSecond!: (res: PincodeLookupClientResult) => void;

    lookupMock
      .mockImplementationOnce(
        () =>
          new Promise<PincodeLookupClientResult>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<PincodeLookupClientResult>((resolve) => {
            resolveSecond = resolve;
          })
      );

    // Start lookup #1 for 851101
    controller.schedule("851101");
    await vi.advanceTimersByTimeAsync(PINCODE_ASSIST_DEBOUNCE_MS);
    expect(lookupMock).toHaveBeenCalledTimes(1);
    expect(lookupMock).toHaveBeenCalledWith("851101");

    // While lookup #1 is still in flight, user changes pincode to 800001
    controller.schedule("800001");
    await vi.advanceTimersByTimeAsync(PINCODE_ASSIST_DEBOUNCE_MS);
    expect(lookupMock).toHaveBeenCalledTimes(2);
    expect(lookupMock).toHaveBeenLastCalledWith("800001");

    // Resolve lookup #2 FIRST (Patna)
    resolveSecond({
      ok: true,
      found: true,
      cached: false,
      pincode: "800001",
      city: "Patna",
      district: "Patna",
      state: "Bihar",
      localities: ["Patna G.P.O"],
      fallbackToManual: false,
    });
    await Promise.resolve();

    // Now resolve stale lookup #1 LATE (Begusarai) -> MUST be ignored!
    resolveFirst({
      ok: true,
      found: true,
      cached: false,
      pincode: "851101",
      city: "Begusarai",
      district: "Begusarai",
      state: "Bihar",
      localities: ["Begusarai H.O"],
      fallbackToManual: false,
    });
    await Promise.resolve();

    expect(results).toHaveLength(1);
    expect(results[0].pincode).toBe("800001");
    expect(results[0].result.ok && results[0].result.city).toBe("Patna");
  });

  // =========================================================================
  // C. ACCESSIBLE LABELS, TOUCH TARGETS & ZERO AUTO-GPS ON RENDER
  // =========================================================================
  it("renders accessible AddressForm with Detect Current Location, Home/Work/Other, >=44px targets, no outline-none, and zero auto-GPS", () => {
    const getPosSpy = vi.fn();
    Object.defineProperty(globalThis, "navigator", {
      value: { geolocation: { getCurrentPosition: getPosSpy } },
      configurable: true,
      writable: true,
    });

    const html = renderToStaticMarkup(
      React.createElement(AddressForm, {
        initial: {
          label: "Work",
          flat: "12B",
          street: "Station Road",
          city: "Begusarai",
          pincode: "851101",
          landmark: "Near Clock Tower",
        },
        onSave: vi.fn(),
        onCancel: vi.fn(),
        title: "Add Delivery Address",
      })
    );

    expect(html).toContain("Detect Current Location");
    expect(html).toContain("House / Mohalla / Flat");
    expect(html).toContain(">Home<");
    expect(html).toContain(">Work<");
    expect(html).toContain(">Other<");
    expect(html).toContain('for="address-flat"');
    expect(html).toContain('for="address-street"');
    expect(html).toContain('for="address-city"');
    expect(html).toContain('for="address-pincode"');
    expect(html).toContain('for="address-landmark"');
    expect(html).toContain("min-h-[44px]");
    expect(html).not.toContain("outline-none");
    // GPS NEVER requested automatically on render/mount
    expect(getPosSpy).not.toHaveBeenCalled();
  });

  it("populates non-empty street locality for Tier-2/village Nominatim results lacking road/suburb", async () => {
    const { normalizeNominatimAddress } = await import("@/lib/location/geocodingHelpers");
    const panhas = normalizeNominatimAddress({
      address: {
        village: "Panhas",
        state_district: "Begusarai",
        state: "Bihar",
        postcode: "851218",
      },
    });
    expect(panhas).toEqual({
      street: "Panhas",
      city: "Panhas",
      state: "Bihar",
      pincode: "851218",
    });

    const { applyDetectedLocationToForm } = await import("@/lib/address/addressHelpers");
    // Explicit GPS success with empty street clears stale "Test Street" rather than retaining mismatch
    const cleared = applyDetectedLocationToForm(
      {
        label: "Home",
        flat: "Ward 12",
        street: "Test Street",
        city: "Begusarai",
        pincode: "851101",
        landmark: "Near Shiv Mandir",
      },
      {
        street: "",
        city: "Begusarai",
        pincode: "851218",
        lat: 25.41,
        lng: 86.12,
      }
    );
    expect(cleared.flat).toBe("Ward 12");
    expect(cleared.landmark).toBe("Near Shiv Mandir");
    expect(cleared.street).toBe("");
    expect(cleared.pincode).toBe("851218");
  });

  // =========================================================================
  // D. ADDRESS SELECTOR: LEGACY SINGLE-ADDRESS COMPATIBILITY & MULTI-ADDRESS CRUD
  // =========================================================================
  it("preserves legacy single-address AddressSelector interface (defaultAddress + onChange)", async () => {
    const validAddr: AddressData = {
      flat: "10A",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
      landmark: "",
    };
    expect(isAddressComplete(validAddr)).toBe(true);
    expect(isAddressComplete({ ...validAddr, pincode: "000123" })).toBe(false);

    const summaryHtml = renderToStaticMarkup(
      React.createElement(AddressSelector, {
        defaultAddress: validAddr,
        onChange: vi.fn(),
      })
    );
    expect(summaryHtml).toContain("Delivering to");
    expect(summaryHtml).toContain("10A, Station Road, Begusarai, 851101");
    expect(summaryHtml).toContain(">Change<");

    const okSave = await executeAddressSave(validAddr, async () => {});
    expect(okSave).toEqual({ ok: true, editing: false, error: null });
  });

  it("renders multi-address AddressSelector list, default badge, actions, empty legacy-draft state, and 10-address cap", () => {
    const savedList = normalizeSavedAddresses([
      {
        id: "addr-home",
        label: "Home",
        flat: "12A",
        street: "Station Road",
        city: "Begusarai",
        pincode: "851101",
        landmark: "Near Temple",
        isDefault: true,
      },
      {
        id: "addr-work",
        label: "Work",
        flat: "402",
        street: "Boring Road",
        city: "Patna",
        pincode: "800001",
        isDefault: false,
      },
    ]);

    const listHtml = renderToStaticMarkup(
      React.createElement(AddressSelector, {
        addresses: savedList,
        selectedAddressId: "addr-work",
        onSelect: vi.fn(),
        onSaveAddress: vi.fn(),
        onDeleteAddress: vi.fn(),
        onSetDefault: vi.fn(),
      })
    );

    expect(listHtml).toContain("Delivery Addresses (2/10)");
    expect(listHtml).toContain("Add Address");
    expect(listHtml).toContain("Default");
    expect(listHtml).toContain("Selected");
    expect(listHtml).toContain('aria-label="Edit Home address"');
    expect(listHtml).toContain('aria-label="Set Work as default address"');
    expect(listHtml).toContain('aria-label="Delete Work address"');
    expect(listHtml).toContain("min-h-[44px]");
    expect(listHtml).not.toContain("outline-none");

    // Empty saved list with legacy user.address draft renders prefilled form without Cancel
    const legacyDraftHtml = renderToStaticMarkup(
      React.createElement(AddressSelector, {
        addresses: [],
        selectedAddressId: null,
        legacyDraft: {
          label: "Home",
          flat: "",
          street: "Old Free Text Street",
          city: "",
          pincode: "",
          landmark: "",
        },
        onSaveAddress: vi.fn(),
      })
    );
    expect(legacyDraftHtml).toContain("Old Free Text Street");
    expect(legacyDraftHtml).toContain("Detect Current Location");
    expect(legacyDraftHtml).not.toContain(">Cancel<");

    // Full 10-address cap hides Add Address button and shows cap notice
    let tenAddresses: SavedAddress[] = [];
    for (let i = 1; i <= MAX_SAVED_ADDRESSES; i++) {
      const res = upsertSavedAddress(
        tenAddresses,
        { label: "Home", flat: `${i}`, street: `St ${i}`, city: "Patna", pincode: "800001" },
        { generateId: () => `a-${i}` }
      );
      if (res.ok) tenAddresses = res.addresses;
    }

    const capHtml = renderToStaticMarkup(
      React.createElement(AddressSelector, {
        addresses: tenAddresses,
        selectedAddressId: "a-1",
        onSaveAddress: vi.fn(),
        onDeleteAddress: vi.fn(),
      })
    );
    expect(capHtml).toContain("Delivery Addresses (10/10)");
    expect(capHtml).toContain("Maximum 10 saved addresses reached");
    expect(capHtml).not.toContain(">Add Address<");

    // End-to-end multi-address CRUD state sequence (select, add, edit, setDefault, delete)
    const afterAdd = upsertSavedAddress(savedList, {
      label: "Other",
      flat: "99",
      street: "Station Rd",
      city: "Gaya",
      pincode: "823001",
    }, { generateId: () => "addr-other" });
    expect(afterAdd.ok).toBe(true);
    if (!afterAdd.ok) return;

    const afterDefault = setDefaultSavedAddress(afterAdd.addresses, "addr-other");
    expect(afterDefault[0].id).toBe("addr-other");
    expect(afterDefault[0].isDefault).toBe(true);

    const afterDelete = removeSavedAddress(afterDefault, "addr-work");
    expect(afterDelete.map((a) => a.id)).toEqual(["addr-other", "addr-home"]);
  });
});
