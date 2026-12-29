import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/firebase", () => ({
  getFirebaseAuth: () => ({}),
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/auth", () => ({
  onAuthStateChanged: () => () => {},
  signOut: vi.fn(),
}));

import {
  buildSelectedLocationFromSavedAddress,
  deserializeLocationFromStorage,
  extractDefaultSavedAddressForLocation,
  INITIAL_LOCATION_STATE,
  LOCATION_EXPIRY_MS,
  LocationProvider,
  locationReducer,
  resolveLocationViaApi,
  serializeLocationForStorage,
  useLocation,
  type PendingBranchSwitch,
} from "@/lib/contexts/LocationContext";
import { AuthProvider } from "@/lib/contexts/AuthContext";
import { detectCurrentLocation, lookupPincode } from "@/lib/location/geocodingClient";
import type {
  BranchResolutionResponse,
  ResolvedBranchDTO,
  SelectedLocation,
} from "@/lib/location/types";

const BRANCH_A: ResolvedBranchDTO = {
  merchantId: "branch-a",
  branchName: "Gangaram Begusarai Central",
  slug: "gangaram-begusarai",
  city: "Begusarai",
  isOnline: true,
  zoneId: "begusarai-central",
  zoneName: "Begusarai Town Central",
  matchType: "geofence",
  distanceKm: 1.2,
};

const BRANCH_B: ResolvedBranchDTO = {
  merchantId: "branch-b",
  branchName: "Gangaram Patna Central",
  slug: "gangaram-patna",
  city: "Patna",
  isOnline: true,
  zoneId: "patna-central",
  zoneName: "Patna Central",
  matchType: "pincode",
  distanceKm: null,
};

const LOC_PIN: SelectedLocation = {
  source: "pincode",
  label: "Begusarai · 851101",
  pincode: "851101",
  city: "Begusarai",
  area: null,
  lat: null,
  lng: null,
  savedAddressId: null,
  updatedAtMs: 1_766_571_000_000,
};

const LOC_GPS: SelectedLocation = {
  source: "gps",
  label: "Station Road · 851101",
  pincode: "851101",
  city: "Begusarai",
  area: "Station Road",
  lat: 25.418249,
  lng: 86.127261,
  savedAddressId: null,
  updatedAtMs: 1_766_571_001_000,
};

const LOC_PATNA: SelectedLocation = {
  source: "pincode",
  label: "Patna · 800001",
  pincode: "800001",
  city: "Patna",
  area: null,
  lat: null,
  lng: null,
  savedAddressId: null,
  updatedAtMs: 1_766_571_002_000,
};

describe("Batch 3 — Global LocationContext State Machine, Persistence, Race Guard & geocodingClient", () => {
  const originalWindow = globalThis.window;
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true, writable: true });
  });

  // =========================================================================
  // 1. STATE MACHINE TRANSITIONS
  // =========================================================================
  it("supports all canonical state transitions: unset -> resolving -> serviceable | branch_offline | unserviceable | error -> unset", () => {
    let state = locationReducer(INITIAL_LOCATION_STATE, { type: "HYDRATE_COMPLETE" });
    expect(state.status).toBe("unset");
    expect(state.hydrated).toBe(true);

    // unset -> resolving
    state = locationReducer(state, {
      type: "RESOLUTION_STARTED",
      requestId: 1,
      location: LOC_GPS,
    });
    expect(state.status).toBe("resolving");
    expect(state.activeRequestId).toBe(1);
    expect(state.location?.lat).toBe(25.4182); // rounded to 4 decimals
    expect(state.location?.lng).toBe(86.1273);

    // resolving -> serviceable
    state = locationReducer(state, {
      type: "RESOLUTION_SUCCEEDED",
      requestId: 1,
      location: LOC_GPS,
      response: {
        status: "serviceable",
        serviceable: true,
        branch: BRANCH_A,
        reason: null,
        resolvedAtMs: 1000,
      },
    });
    expect(state.status).toBe("serviceable");
    expect(state.resolvedBranch?.merchantId).toBe("branch-a");
    expect(state.reason).toBeNull();

    // serviceable -> resolving -> branch_offline
    state = locationReducer(state, { type: "RESOLUTION_STARTED", requestId: 2, location: LOC_PIN });
    state = locationReducer(state, {
      type: "RESOLUTION_SUCCEEDED",
      requestId: 2,
      location: LOC_PIN,
      response: {
        status: "branch_offline",
        serviceable: false,
        branch: { ...BRANCH_A, isOnline: false },
        reason: "BRANCH_OFFLINE",
        resolvedAtMs: 2000,
      },
    });
    expect(state.status).toBe("branch_offline");
    expect(state.reason).toBe("BRANCH_OFFLINE");

    // branch_offline -> resolving -> unserviceable
    state = locationReducer(state, { type: "RESOLUTION_STARTED", requestId: 3, location: LOC_PATNA });
    state = locationReducer(state, {
      type: "RESOLUTION_SUCCEEDED",
      requestId: 3,
      location: LOC_PATNA,
      response: {
        status: "unserviceable",
        serviceable: false,
        branch: null,
        reason: "OUT_OF_DELIVERY_AREA",
        resolvedAtMs: 3000,
      },
    });
    expect(state.status).toBe("unserviceable");
    expect(state.resolvedBranch).toBeNull();
    expect(state.reason).toBe("OUT_OF_DELIVERY_AREA");

    // unserviceable -> resolving -> error
    state = locationReducer(state, { type: "RESOLUTION_STARTED", requestId: 4, location: LOC_PIN });
    state = locationReducer(state, {
      type: "RESOLUTION_FAILED",
      requestId: 4,
      errorMessage: "Network unavailable",
    });
    expect(state.status).toBe("error");
    expect(state.errorMessage).toBe("Network unavailable");

    // clear -> unset (bumps activeRequestId so any in-flight request is discarded)
    const prevReqId = state.activeRequestId;
    state = locationReducer(state, { type: "CLEAR_LOCATION" });
    expect(state.status).toBe("unset");
    expect(state.location).toBeNull();
    expect(state.resolvedBranch).toBeNull();
    expect(state.activeRequestId).toBe(prevReqId + 1);
  });

  // =========================================================================
  // 2. RACE-CONDITION PROTECTION
  // =========================================================================
  it("ignores stale responses (both success and failure) when a newer location selection is in flight", () => {
    let state = locationReducer(INITIAL_LOCATION_STATE, {
      type: "RESOLUTION_STARTED",
      requestId: 10,
      location: LOC_PIN,
    });
    // User immediately starts a newer selection (requestId 11) before request 10 finishes
    state = locationReducer(state, {
      type: "RESOLUTION_STARTED",
      requestId: 11,
      location: LOC_PATNA,
    });

    // Stale success from requestId 10 MUST be ignored
    const afterStaleSuccess = locationReducer(state, {
      type: "RESOLUTION_SUCCEEDED",
      requestId: 10,
      location: LOC_PIN,
      response: {
        status: "serviceable",
        serviceable: true,
        branch: BRANCH_A,
        reason: null,
        resolvedAtMs: 1000,
      },
    });
    expect(afterStaleSuccess).toBe(state);
    expect(afterStaleSuccess.status).toBe("resolving");
    expect(afterStaleSuccess.location?.pincode).toBe("800001");

    // Stale failure from requestId 10 MUST also be ignored
    const afterStaleError = locationReducer(afterStaleSuccess, {
      type: "RESOLUTION_FAILED",
      requestId: 10,
      errorMessage: "Old timeout",
    });
    expect(afterStaleError).toBe(state);

    // Current requestId 11 commits cleanly
    const finalState = locationReducer(afterStaleError, {
      type: "RESOLUTION_SUCCEEDED",
      requestId: 11,
      location: LOC_PATNA,
      response: {
        status: "serviceable",
        serviceable: true,
        branch: BRANCH_B,
        reason: null,
        resolvedAtMs: 2000,
      },
    });
    expect(finalState.status).toBe("serviceable");
    expect(finalState.resolvedBranch?.merchantId).toBe("branch-b");
  });

  // =========================================================================
  // 3. GUEST LOCALSTORAGE SERIALIZATION & 7-DAY EXPIRY
  // =========================================================================
  it("serializes guest location with rounded coords and enforces strict 7-day persistence expiry", () => {
    const t0 = 1_766_571_000_000;
    const raw = serializeLocationForStorage(LOC_GPS, t0);
    const parsed = JSON.parse(raw);

    // Rounded to 4 decimals; no flat/house number stored
    expect(parsed.location.lat).toBe(25.4182);
    expect(parsed.location.lng).toBe(86.1273);
    expect(parsed.location.flat).toBeUndefined();
    expect(parsed.expiry).toBe(t0 + LOCATION_EXPIRY_MS);

    // Valid just before 7 days
    const hydratedBefore = deserializeLocationFromStorage(raw, t0 + LOCATION_EXPIRY_MS - 1);
    expect(hydratedBefore).not.toBeNull();
    expect(hydratedBefore?.pincode).toBe("851101");

    // Expired at exact 7-day boundary
    expect(deserializeLocationFromStorage(raw, t0 + LOCATION_EXPIRY_MS)).toBeNull();
    // Corrupted JSON returns null safely
    expect(deserializeLocationFromStorage("{bad-json", t0)).toBeNull();
  });

  // =========================================================================
  // 4. AUTHENTICATED HYDRATION FROM users/{uid}.addresses
  // =========================================================================
  it("hydrates authenticated user default saved address from users/{uid}.addresses without mutating legacy user.address", () => {
    const userDoc = {
      address: "Legacy free-text address that must stay untouched",
      addresses: [
        {
          id: "addr-home",
          label: "Home",
          flat: "12A",
          street: "Station Road",
          city: "Begusarai",
          pincode: "851101",
          isDefault: false,
        },
        {
          id: "addr-work",
          label: "Work",
          flat: "402",
          street: "Boring Road",
          city: "Patna",
          pincode: "800001",
          lat: 25.612345,
          lng: 85.123456,
          isDefault: true,
        },
      ],
    };

    const hydrated = extractDefaultSavedAddressForLocation(userDoc, 5000);
    expect(hydrated).toEqual({
      source: "saved_address",
      label: "Work · 800001",
      pincode: "800001",
      city: "Patna",
      area: "Boring Road",
      lat: 25.6123,
      lng: 85.1235,
      savedAddressId: "addr-work",
      updatedAtMs: 5000,
    });
    // Legacy string field untouched
    expect(userDoc.address).toBe("Legacy free-text address that must stay untouched");

    // Falls back to index 0 when no isDefault flag exists (backward-compatible legacy 1-element array)
    const legacySingle = extractDefaultSavedAddressForLocation({
      addresses: [{ flat: "1", street: "Main St", city: "Begusarai", pincode: "851101" }],
    });
    expect(legacySingle?.source).toBe("saved_address");
    expect(legacySingle?.pincode).toBe("851101");
    expect(legacySingle?.savedAddressId).toBe("addr-0");
  });

  // =========================================================================
  // 5. BATCH 2 POST /api/v1/location/resolve INTEGRATION (GPS, PINCODE, SAVED ADDRESS)
  // =========================================================================
  it("integrates directly with Batch 2 POST /api/v1/location/resolve for GPS, pincode, and saved_address sources", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          status: "serviceable",
          serviceable: true,
          branch: BRANCH_A,
          reason: null,
          resolvedAtMs: 9999,
        } satisfies BranchResolutionResponse),
        { status: 200 }
      )
    );

    // GPS resolution
    const rGps = await resolveLocationViaApi(LOC_GPS, fetchMock as unknown as typeof fetch);
    expect(rGps.serviceable).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/location/resolve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          source: "gps",
          pincode: "851101",
          lat: 25.418249,
          lng: 86.127261,
        }),
      })
    );

    // Pincode resolution
    await resolveLocationViaApi(LOC_PIN, fetchMock as unknown as typeof fetch);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/location/resolve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ source: "pincode", pincode: "851101" }),
      })
    );

    // Saved-address resolution
    const savedLoc = buildSelectedLocationFromSavedAddress({
      id: "addr-1",
      flat: "2B",
      street: "Station Rd",
      city: "Begusarai",
      pincode: "851101",
    })!;
    await resolveLocationViaApi(savedLoc, fetchMock as unknown as typeof fetch);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/location/resolve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ source: "saved_address", pincode: "851101" }),
      })
    );

    // Error propagation on non-200
    const errFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Rate limited" }), { status: 429 })
    );
    await expect(
      resolveLocationViaApi(LOC_PIN, errFetch as unknown as typeof fetch)
    ).rejects.toThrow("Rate limited");
  });

  // =========================================================================
  // 6. PENDING BRANCH SWITCH COORDINATION HOOKS (FOR BATCH 5)
  // =========================================================================
  it("coordinates pendingBranchSwitch stage, confirm, and cancel without corrupting committed location", () => {
    let state = locationReducer(INITIAL_LOCATION_STATE, {
      type: "RESOLUTION_STARTED",
      requestId: 1,
      location: LOC_PIN,
    });
    state = locationReducer(state, {
      type: "RESOLUTION_SUCCEEDED",
      requestId: 1,
      location: LOC_PIN,
      response: {
        status: "serviceable",
        serviceable: true,
        branch: BRANCH_A,
        reason: null,
        resolvedAtMs: 1000,
      },
    });

    const pending: PendingBranchSwitch = {
      candidateLocation: LOC_PATNA,
      targetBranch: BRANCH_B,
      resolution: {
        status: "serviceable",
        serviceable: true,
        branch: BRANCH_B,
        reason: null,
        resolvedAtMs: 2000,
      },
      currentMerchantId: "branch-a",
      requestId: 1,
    };

    // Stage pending switch -> committed location/branch remain Branch A until confirmed
    const staged = locationReducer(state, { type: "STAGE_PENDING_BRANCH_SWITCH", pending });
    expect(staged.pendingBranchSwitch?.targetBranch.merchantId).toBe("branch-b");
    expect(staged.resolvedBranch?.merchantId).toBe("branch-a");

    // Cancel -> preserves Branch A and clears pendingBranchSwitch
    const cancelled = locationReducer(staged, { type: "CANCEL_PENDING_BRANCH_SWITCH" });
    expect(cancelled.pendingBranchSwitch).toBeNull();
    expect(cancelled.resolvedBranch?.merchantId).toBe("branch-a");
    expect(cancelled.location?.pincode).toBe("851101");

    // Confirm -> commits Branch B and clears pendingBranchSwitch
    const confirmed = locationReducer(staged, { type: "CONFIRM_PENDING_BRANCH_SWITCH" });
    expect(confirmed.pendingBranchSwitch).toBeNull();
    expect(confirmed.resolvedBranch?.merchantId).toBe("branch-b");
    expect(confirmed.location?.pincode).toBe("800001");
  });

  // =========================================================================
  // 7. GEOCODING CLIENT: EXPLICIT GESTURE, PROXY-ONLY & MANUAL FALLBACK
  // =========================================================================
  it("detectCurrentLocation handles unsupported, insecure HTTP, geolocation errors, proxy success & manual fallback", async () => {
    // 1. Unsupported environment (Node SSR)
    const unsupported = await detectCurrentLocation();
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.code).toBe("UNSUPPORTED_BROWSER");
      expect(unsupported.fallbackToManual).toBe(true);
    }

    // 2. Insecure HTTP context
    const getPosMock = vi.fn();
    Object.defineProperty(globalThis, "window", {
      value: { isSecureContext: false },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: { geolocation: { getCurrentPosition: getPosMock } },
      configurable: true,
      writable: true,
    });

    const insecure = await detectCurrentLocation();
    expect(insecure.ok).toBe(false);
    if (!insecure.ok) expect(insecure.code).toBe("INSECURE_CONTEXT");
    expect(getPosMock).not.toHaveBeenCalled();

    // 3. Permission denied / unavailable / timeout
    Object.defineProperty(globalThis, "window", {
      value: { isSecureContext: true },
      configurable: true,
      writable: true,
    });

    for (const [geoCode, expected] of [
      [1, "PERMISSION_DENIED"],
      [2, "POSITION_UNAVAILABLE"],
      [3, "TIMEOUT"],
    ] as const) {
      getPosMock.mockImplementationOnce((_ok: unknown, fail: (e: { code: number }) => void) =>
        fail({ code: geoCode })
      );
      const res = await detectCurrentLocation();
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe(expected);
        expect(res.fallbackToManual).toBe(true);
      }
    }

    // 4. Success -> calls /api/v1/location/reverse-geocode (NEVER nominatim.openstreetmap.org directly)
    getPosMock.mockImplementationOnce(
      (ok: (pos: { coords: { latitude: number; longitude: number } }) => void) =>
        ok({ coords: { latitude: 25.418249, longitude: 86.127261 } })
    );
    const proxyFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          cached: false,
          address: { street: "Station Road", city: "Begusarai", state: "Bihar", pincode: "851101" },
        }),
        { status: 200 }
      )
    );
    const success = await detectCurrentLocation({ fetchImpl: proxyFetch as unknown as typeof fetch });
    expect(success.ok).toBe(true);
    if (success.ok) {
      expect(success.lat).toBe(25.4182);
      expect(success.lng).toBe(86.1273);
      expect(success.address.pincode).toBe("851101");
    }
    const [calledUrl] = proxyFetch.mock.calls[0] as [string];
    expect(calledUrl).toBe("/api/v1/location/reverse-geocode?lat=25.4182&lng=86.1273");
    expect(calledUrl).not.toContain("nominatim.openstreetmap.org");

    // 5. Provider failure -> graceful manual fallback while keeping rounded GPS coords
    getPosMock.mockImplementationOnce(
      (ok: (pos: { coords: { latitude: number; longitude: number } }) => void) =>
        ok({ coords: { latitude: 25.4182, longitude: 86.1272 } })
    );
    const failFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ ok: false, fallbackToManual: true, code: "PROVIDER_UNAVAILABLE", address: null }),
        { status: 200 }
      )
    );
    const fallback = await detectCurrentLocation({ fetchImpl: failFetch as unknown as typeof fetch });
    expect(fallback.ok).toBe(false);
    if (!fallback.ok) {
      expect(fallback.code).toBe("PROVIDER_UNAVAILABLE");
      expect(fallback.fallbackToManual).toBe(true);
      expect(fallback.lat).toBe(25.4182);
    }

    // 6. lookupPincode proxy failure fallback
    const pinFail = await lookupPincode(
      "851101",
      vi.fn().mockRejectedValue(new Error("Network down")) as unknown as typeof fetch
    );
    expect(pinFail.ok).toBe(false);
    expect(pinFail.fallbackToManual).toBe(true);
  });

  // =========================================================================
  // 8. SSR SAFETY & ZERO GEOLOCATION REQUEST ON MOUNT / RENDER
  // =========================================================================
  it("renders LocationProvider safely during SSR with zero navigator.geolocation invocation", () => {
    const getPosSpy = vi.fn();
    Object.defineProperty(globalThis, "navigator", {
      value: { geolocation: { getCurrentPosition: getPosSpy } },
      configurable: true,
      writable: true,
    });

    function Probe() {
      const loc = useLocation();
      return React.createElement("div", { "data-status": loc.status }, loc.status);
    }

    const html = renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(LocationProvider, null, React.createElement(Probe))
      )
    );

    expect(html).toContain('data-status="unset"');
    expect(getPosSpy).not.toHaveBeenCalled();
  });
});
