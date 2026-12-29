"use client";

// ============================================================
// GLOBAL LOCATION CONTEXT & STATE MACHINE
// Step 2 — Batch 3: Unified Customer Delivery Location State
//
// - State machine: unset -> resolving -> serviceable | branch_offline | unserviceable | error
// - Guest persistence: localStorage ("gangaram_location_v1") with 7-day TTL
// - Authenticated hydration: reads users/{uid}.addresses (never overwrites users/{uid}.address)
// - Calls Batch 2 POST /api/v1/location/resolve (never duplicates zone-resolution logic)
// - Monotonic activeRequestId prevents stale responses from overwriting newer selections
// - Exposes pendingBranchSwitch coordination hooks for Batch 5 (CartContext untouched here)
// - NEVER invokes navigator.geolocation on mount or in useEffect
// ============================================================

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { doc, getDoc } from "firebase/firestore";
import { getFirebaseFirestore } from "../firebase";
import { useAuth } from "./AuthContext";
import type { DeliveryAddress } from "../firestoreSchema";
import type {
  BranchResolutionResponse,
  LocationResolutionStatus,
  LocationSource,
  ResolvedBranchDTO,
  SelectedLocation,
} from "../location/types";
import { isValidCoordinatePair, normalizeIndianPincode } from "../location/zoneResolver";

export const LOCATION_STORAGE_KEY = "gangaram_location_v1";
export const LOCATION_EXPIRY_MS = 7 * 24 * 60 * 60 * 1_000; // 7 days

export interface PendingBranchSwitch {
  candidateLocation: SelectedLocation;
  targetBranch: ResolvedBranchDTO;
  resolution: BranchResolutionResponse;
  currentMerchantId: string;
  requestId: number;
}

export interface LocationState {
  status: LocationResolutionStatus;
  location: SelectedLocation | null;
  resolvedBranch: ResolvedBranchDTO | null;
  reason: string | null;
  errorMessage: string | null;
  activeRequestId: number;
  pendingBranchSwitch: PendingBranchSwitch | null;
  hydrated: boolean;
}

export const INITIAL_LOCATION_STATE: LocationState = {
  status: "unset",
  location: null,
  resolvedBranch: null,
  reason: null,
  errorMessage: null,
  activeRequestId: 0,
  pendingBranchSwitch: null,
  hydrated: false,
};

export type LocationAction =
  | { type: "HYDRATE_COMPLETE" }
  | { type: "RESOLUTION_STARTED"; requestId: number; location: SelectedLocation }
  | {
      type: "RESOLUTION_SUCCEEDED";
      requestId: number;
      location: SelectedLocation;
      response: BranchResolutionResponse;
    }
  | { type: "RESOLUTION_FAILED"; requestId: number; errorMessage: string }
  | { type: "STAGE_PENDING_BRANCH_SWITCH"; pending: PendingBranchSwitch }
  | { type: "CONFIRM_PENDING_BRANCH_SWITCH" }
  | { type: "CANCEL_PENDING_BRANCH_SWITCH" }
  | { type: "CLEAR_LOCATION" };

function roundCoord4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function sanitizeSelectedLocation(raw: SelectedLocation): SelectedLocation {
  const normalizedPin = normalizeIndianPincode(raw.pincode);
  const hasCoords = isValidCoordinatePair(raw.lat, raw.lng);
  return {
    source: raw.source,
    label: raw.label.trim() || normalizedPin || raw.city?.trim() || "Selected Location",
    pincode: normalizedPin,
    city: raw.city?.trim() || null,
    area: raw.area?.trim() || null,
    lat: hasCoords ? roundCoord4(raw.lat as number) : null,
    lng: hasCoords ? roundCoord4(raw.lng as number) : null,
    savedAddressId: raw.savedAddressId?.trim() || null,
    updatedAtMs:
      typeof raw.updatedAtMs === "number" && Number.isFinite(raw.updatedAtMs)
        ? raw.updatedAtMs
        : Date.now(),
  };
}

export function serializeLocationForStorage(
  location: SelectedLocation,
  nowMs: number = Date.now()
): string {
  const safe = sanitizeSelectedLocation(location);
  return JSON.stringify({
    location: safe,
    expiry: nowMs + LOCATION_EXPIRY_MS,
  });
}

export function deserializeLocationFromStorage(
  raw: string | null,
  nowMs: number = Date.now()
): SelectedLocation | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      location?: Record<string, unknown>;
      expiry?: unknown;
    };
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.expiry !== "number" || !Number.isFinite(parsed.expiry) || parsed.expiry <= nowMs) {
      return null;
    }
    const loc = parsed.location;
    if (!loc || typeof loc !== "object") return null;
    const source = loc.source;
    if (source !== "gps" && source !== "pincode" && source !== "saved_address") {
      return null;
    }
    const pincode = normalizeIndianPincode(loc.pincode);
    const hasCoords = isValidCoordinatePair(loc.lat, loc.lng);
    if (!pincode && !hasCoords) {
      return null;
    }

    return sanitizeSelectedLocation({
      source: source as LocationSource,
      label: typeof loc.label === "string" ? loc.label : "",
      pincode,
      city: typeof loc.city === "string" ? loc.city : null,
      area: typeof loc.area === "string" ? loc.area : null,
      lat: hasCoords ? (loc.lat as number) : null,
      lng: hasCoords ? (loc.lng as number) : null,
      savedAddressId: typeof loc.savedAddressId === "string" ? loc.savedAddressId : null,
      updatedAtMs: typeof loc.updatedAtMs === "number" ? loc.updatedAtMs : nowMs,
    });
  } catch {
    return null;
  }
}

export type HydratableSavedAddress = DeliveryAddress & {
  id?: string;
  label?: string;
  lat?: number | null;
  lng?: number | null;
  isDefault?: boolean;
};

/**
 * Pure helper extracting a SelectedLocation from an authenticated user's
 * existing users/{uid}.addresses array (reusing canonical DeliveryAddress schema).
 * Never touches or mutates legacy users/{uid}.address.
 */
export function buildSelectedLocationFromSavedAddress(
  address: HydratableSavedAddress,
  index: number = 0,
  nowMs: number = Date.now()
): SelectedLocation | null {
  if (!address || typeof address !== "object") return null;
  const pincode = normalizeIndianPincode(address.pincode);
  const hasCoords = isValidCoordinatePair(address.lat, address.lng);
  if (!pincode && !hasCoords) return null;

  const city = typeof address.city === "string" && address.city.trim() ? address.city.trim() : null;
  const area = typeof address.street === "string" && address.street.trim() ? address.street.trim() : null;
  const tag = typeof address.label === "string" && address.label.trim() ? address.label.trim() : null;
  const labelParts = [tag ?? city ?? area, pincode].filter((p): p is string => Boolean(p));
  const label = labelParts.length > 0 ? labelParts.join(" · ") : "Saved Address";

  return sanitizeSelectedLocation({
    source: "saved_address",
    label,
    pincode,
    city,
    area,
    lat: hasCoords ? (address.lat as number) : null,
    lng: hasCoords ? (address.lng as number) : null,
    savedAddressId:
      typeof address.id === "string" && address.id.trim()
        ? address.id.trim()
        : `addr-${index}`,
    updatedAtMs: nowMs,
  });
}

export function extractDefaultSavedAddressForLocation(
  userDocData: Record<string, unknown> | null | undefined,
  nowMs: number = Date.now()
): SelectedLocation | null {
  if (!userDocData || !Array.isArray(userDocData.addresses) || userDocData.addresses.length === 0) {
    return null;
  }
  const addresses = userDocData.addresses as HydratableSavedAddress[];
  const defaultIdx = addresses.findIndex((a) => a && typeof a === "object" && a.isDefault === true);
  const chosenIdx = defaultIdx >= 0 ? defaultIdx : 0;
  return buildSelectedLocationFromSavedAddress(addresses[chosenIdx], chosenIdx, nowMs);
}

/**
 * Pure LocationContext reducer.
 * Enforces monotonic requestId checks so stale resolution responses can NEVER
 * overwrite a newer user location selection.
 */
export function locationReducer(state: LocationState, action: LocationAction): LocationState {
  switch (action.type) {
    case "HYDRATE_COMPLETE":
      return { ...state, hydrated: true };

    case "RESOLUTION_STARTED":
      return {
        ...state,
        status: "resolving",
        location: sanitizeSelectedLocation(action.location),
        reason: null,
        errorMessage: null,
        activeRequestId: action.requestId,
        pendingBranchSwitch: null,
      };

    case "RESOLUTION_SUCCEEDED":
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        status: action.response.status,
        location: sanitizeSelectedLocation(action.location),
        resolvedBranch: action.response.branch,
        reason: action.response.reason,
        errorMessage: null,
        pendingBranchSwitch: null,
      };

    case "RESOLUTION_FAILED":
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        status: "error",
        reason: "RESOLUTION_ERROR",
        errorMessage: action.errorMessage,
      };

    case "STAGE_PENDING_BRANCH_SWITCH":
      if (action.pending.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        pendingBranchSwitch: action.pending,
      };

    case "CONFIRM_PENDING_BRANCH_SWITCH": {
      if (!state.pendingBranchSwitch) return state;
      const { candidateLocation, resolution } = state.pendingBranchSwitch;
      return {
        ...state,
        status: resolution.status,
        location: sanitizeSelectedLocation(candidateLocation),
        resolvedBranch: resolution.branch,
        reason: resolution.reason,
        errorMessage: null,
        pendingBranchSwitch: null,
      };
    }

    case "CANCEL_PENDING_BRANCH_SWITCH":
      if (!state.pendingBranchSwitch) return state;
      return {
        ...state,
        pendingBranchSwitch: null,
      };

    case "CLEAR_LOCATION":
      return {
        ...INITIAL_LOCATION_STATE,
        hydrated: state.hydrated,
        activeRequestId: state.activeRequestId + 1,
      };

    default:
      return state;
  }
}

/**
 * Calls Batch 2's authoritative server-side branch resolution endpoint.
 * Never duplicates zone-resolution math on the client.
 */
export async function resolveLocationViaApi(
  location: SelectedLocation,
  fetchImpl: typeof fetch = fetch
): Promise<BranchResolutionResponse> {
  const payload: Record<string, unknown> = {
    source: location.source,
  };
  if (location.pincode) payload.pincode = location.pincode;
  if (isValidCoordinatePair(location.lat, location.lng)) {
    payload.lat = location.lat;
    payload.lng = location.lng;
  }

  const res = await fetchImpl("/api/v1/location/resolve", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !data || typeof data.status !== "string") {
    const errMsg =
      typeof data?.error === "string"
        ? data.error
        : "Unable to verify delivery availability right now. Please retry.";
    throw new Error(errMsg);
  }

  return data as unknown as BranchResolutionResponse;
}

export interface LocationContextType {
  status: LocationResolutionStatus;
  location: SelectedLocation | null;
  resolvedBranch: ResolvedBranchDTO | null;
  reason: string | null;
  errorMessage: string | null;
  hydrated: boolean;
  pendingBranchSwitch: PendingBranchSwitch | null;
  selectLocation: (location: SelectedLocation) => Promise<BranchResolutionResponse | null>;
  selectPincode: (
    pincode: string,
    meta?: { city?: string | null; area?: string | null; label?: string }
  ) => Promise<BranchResolutionResponse | null>;
  selectGpsLocation: (input: {
    lat: number;
    lng: number;
    pincode?: string | null;
    city?: string | null;
    area?: string | null;
    label?: string;
  }) => Promise<BranchResolutionResponse | null>;
  selectSavedAddress: (
    address: HydratableSavedAddress,
    index?: number
  ) => Promise<BranchResolutionResponse | null>;
  retryResolution: () => Promise<BranchResolutionResponse | null>;
  clearLocation: () => void;
  stageBranchSwitch: (pending: Omit<PendingBranchSwitch, "requestId">) => void;
  confirmBranchSwitch: () => void;
  cancelBranchSwitch: () => void;
}

const LocationContext = createContext<LocationContextType | undefined>(undefined);

export function LocationProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const [state, dispatch] = useReducer(locationReducer, INITIAL_LOCATION_STATE);

  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const userSelectedInSessionRef = useRef(false);
  const hydratedAuthUidRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const persistToStorage = useCallback((loc: SelectedLocation) => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(LOCATION_STORAGE_KEY, serializeLocationForStorage(loc));
    } catch {
      // Ignore storage quota or private-browsing errors
    }
  }, []);

  const clearStorage = useCallback(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(LOCATION_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const runResolution = useCallback(
    async (
      rawLocation: SelectedLocation,
      opts?: { markExplicitSelection?: boolean }
    ): Promise<BranchResolutionResponse | null> => {
      const safeLocation = sanitizeSelectedLocation(rawLocation);
      if (opts?.markExplicitSelection !== false) {
        userSelectedInSessionRef.current = true;
      }

      const requestId = ++requestSeqRef.current;
      dispatch({ type: "RESOLUTION_STARTED", requestId, location: safeLocation });

      try {
        const response = await resolveLocationViaApi(safeLocation);
        if (!mountedRef.current || requestId !== requestSeqRef.current) {
          return null;
        }
        persistToStorage(safeLocation);
        dispatch({
          type: "RESOLUTION_SUCCEEDED",
          requestId,
          location: safeLocation,
          response,
        });
        return response;
      } catch (err: unknown) {
        if (!mountedRef.current || requestId !== requestSeqRef.current) {
          return null;
        }
        const message =
          err instanceof Error
            ? err.message
            : "Unable to verify delivery availability right now. Please retry.";
        dispatch({
          type: "RESOLUTION_FAILED",
          requestId,
          errorMessage: message,
        });
        return null;
      }
    },
    [persistToStorage]
  );

  // 1. Hydrate guest/session preference from localStorage on client mount (NEVER triggers GPS)
  useEffect(() => {
    if (typeof window === "undefined") return;
    let stored: SelectedLocation | null = null;
    try {
      const raw = window.localStorage.getItem(LOCATION_STORAGE_KEY);
      stored = deserializeLocationFromStorage(raw);
      if (raw && !stored) {
        window.localStorage.removeItem(LOCATION_STORAGE_KEY);
      }
    } catch {
      stored = null;
    }

    dispatch({ type: "HYDRATE_COMPLETE" });

    if (stored) {
      void runResolution(stored, { markExplicitSelection: false });
    }
  }, [runResolution]);

  // 2. Hydrate default saved address from users/{uid}.addresses when authenticated & still unset
  useEffect(() => {
    if (!state.hydrated || authLoading) return;
    if (!user) {
      hydratedAuthUidRef.current = null;
      return;
    }
    if (hydratedAuthUidRef.current === user.uid) return;
    if (userSelectedInSessionRef.current || state.location !== null) {
      hydratedAuthUidRef.current = user.uid;
      return;
    }

    hydratedAuthUidRef.current = user.uid;
    let cancelled = false;

    void (async () => {
      try {
        const db = getFirebaseFirestore();
        const userSnap = await getDoc(doc(db, "users", user.uid));
        if (cancelled || !mountedRef.current || userSelectedInSessionRef.current) return;
        if (!userSnap.exists()) return;
        const savedLoc = extractDefaultSavedAddressForLocation(
          userSnap.data() as Record<string, unknown>
        );
        if (savedLoc && !userSelectedInSessionRef.current) {
          await runResolution(savedLoc, { markExplicitSelection: false });
        }
      } catch {
        // Non-fatal: user remains in unset state and can pick location manually
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [state.hydrated, state.location, authLoading, user, runResolution]);

  const selectLocation = useCallback(
    async (location: SelectedLocation) => runResolution(location, { markExplicitSelection: true }),
    [runResolution]
  );

  const selectPincode = useCallback(
    async (
      pincode: string,
      meta?: { city?: string | null; area?: string | null; label?: string }
    ) => {
      const normalized = normalizeIndianPincode(pincode);
      if (!normalized) {
        const requestId = ++requestSeqRef.current;
        dispatch({
          type: "RESOLUTION_FAILED",
          requestId,
          errorMessage: "Please enter a valid 6-digit Indian pincode.",
        });
        return null;
      }
      const city = meta?.city?.trim() || null;
      const area = meta?.area?.trim() || null;
      const label =
        meta?.label?.trim() || (city ? `${city} · ${normalized}` : `Pincode · ${normalized}`);
      return runResolution(
        {
          source: "pincode",
          label,
          pincode: normalized,
          city,
          area,
          lat: null,
          lng: null,
          savedAddressId: null,
          updatedAtMs: Date.now(),
        },
        { markExplicitSelection: true }
      );
    },
    [runResolution]
  );

  const selectGpsLocation = useCallback(
    async (input: {
      lat: number;
      lng: number;
      pincode?: string | null;
      city?: string | null;
      area?: string | null;
      label?: string;
    }) => {
      if (!isValidCoordinatePair(input.lat, input.lng)) {
        const requestId = ++requestSeqRef.current;
        dispatch({
          type: "RESOLUTION_FAILED",
          requestId,
          errorMessage: "Valid GPS coordinates are required.",
        });
        return null;
      }
      const normalizedPin = normalizeIndianPincode(input.pincode);
      const city = input.city?.trim() || null;
      const area = input.area?.trim() || null;
      const labelParts = [area ?? city, normalizedPin].filter((p): p is string => Boolean(p));
      const label =
        input.label?.trim() ||
        (labelParts.length > 0 ? labelParts.join(" · ") : "Current Location");

      return runResolution(
        {
          source: "gps",
          label,
          pincode: normalizedPin,
          city,
          area,
          lat: roundCoord4(input.lat),
          lng: roundCoord4(input.lng),
          savedAddressId: null,
          updatedAtMs: Date.now(),
        },
        { markExplicitSelection: true }
      );
    },
    [runResolution]
  );

  const selectSavedAddress = useCallback(
    async (address: HydratableSavedAddress, index: number = 0) => {
      const built = buildSelectedLocationFromSavedAddress(address, index);
      if (!built) {
        const requestId = ++requestSeqRef.current;
        dispatch({
          type: "RESOLUTION_FAILED",
          requestId,
          errorMessage: "Selected address is missing a valid pincode or coordinates.",
        });
        return null;
      }
      return runResolution(built, { markExplicitSelection: true });
    },
    [runResolution]
  );

  const retryResolution = useCallback(async () => {
    if (!state.location) return null;
    return runResolution(state.location, { markExplicitSelection: true });
  }, [state.location, runResolution]);

  const clearLocation = useCallback(() => {
    requestSeqRef.current += 1;
    userSelectedInSessionRef.current = true;
    clearStorage();
    dispatch({ type: "CLEAR_LOCATION" });
  }, [clearStorage]);

  const stageBranchSwitch = useCallback(
    (pending: Omit<PendingBranchSwitch, "requestId">) => {
      dispatch({
        type: "STAGE_PENDING_BRANCH_SWITCH",
        pending: { ...pending, requestId: state.activeRequestId },
      });
    },
    [state.activeRequestId]
  );

  const confirmBranchSwitch = useCallback(() => {
    if (state.pendingBranchSwitch) {
      persistToStorage(state.pendingBranchSwitch.candidateLocation);
    }
    dispatch({ type: "CONFIRM_PENDING_BRANCH_SWITCH" });
  }, [state.pendingBranchSwitch, persistToStorage]);

  const cancelBranchSwitch = useCallback(() => {
    dispatch({ type: "CANCEL_PENDING_BRANCH_SWITCH" });
  }, []);

  return (
    <LocationContext.Provider
      value={{
        status: state.status,
        location: state.location,
        resolvedBranch: state.resolvedBranch,
        reason: state.reason,
        errorMessage: state.errorMessage,
        hydrated: state.hydrated,
        pendingBranchSwitch: state.pendingBranchSwitch,
        selectLocation,
        selectPincode,
        selectGpsLocation,
        selectSavedAddress,
        retryResolution,
        clearLocation,
        stageBranchSwitch,
        confirmBranchSwitch,
        cancelBranchSwitch,
      }}
    >
      {children}
    </LocationContext.Provider>
  );
}

export function useLocation(): LocationContextType {
  const ctx = useContext(LocationContext);
  if (!ctx) {
    throw new Error("useLocation must be used within LocationProvider");
  }
  return ctx;
}
