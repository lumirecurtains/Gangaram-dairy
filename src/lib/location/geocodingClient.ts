// ============================================================
// BROWSER GEOCODING CLIENT HELPERS (₹0 PROXY ONLY)
// Step 2 — Batch 3: Explicit-Gesture GPS Detection & Pincode Lookup
//
// Rules:
// - NEVER invokes navigator.geolocation on mount or in useEffect.
// - Sends rounded coordinates to /api/v1/location/reverse-geocode (never Nominatim directly).
// - Handles permission denied, unavailable, timeout, unsupported browser,
//   insecure HTTP context, and provider failures cleanly with manual fallback.
// ============================================================

import { INDIAN_PINCODE_REGEX, normalizeIndianPincode } from "./zoneResolver";

export interface DetectedAddressDTO {
  street: string;
  city: string;
  state: string;
  pincode: string;
}

export type GeolocationFailureCode =
  | "PERMISSION_DENIED"
  | "POSITION_UNAVAILABLE"
  | "TIMEOUT"
  | "UNSUPPORTED_BROWSER"
  | "INSECURE_CONTEXT"
  | "RATE_LIMITED"
  | "LIMITER_UNAVAILABLE"
  | "PROVIDER_UNAVAILABLE";

export type DetectCurrentLocationResult =
  | {
      ok: true;
      lat: number;
      lng: number;
      cached: boolean;
      address: DetectedAddressDTO;
      fallbackToManual: false;
    }
  | {
      ok: false;
      lat: number | null;
      lng: number | null;
      code: GeolocationFailureCode;
      message: string;
      retryAfterMs?: number;
      address: null;
      fallbackToManual: true;
    };

export type PincodeLookupClientResult =
  | {
      ok: true;
      found: boolean;
      cached: boolean;
      pincode: string;
      city: string;
      district: string;
      state: string;
      localities: string[];
      fallbackToManual: false;
    }
  | {
      ok: false;
      found: false;
      code: "INVALID_PINCODE" | "RATE_LIMITED" | "PROVIDER_UNAVAILABLE";
      message: string;
      fallbackToManual: true;
    };

export interface DetectCurrentLocationOptions {
  timeoutMs?: number;
  maximumAgeMs?: number;
  enableHighAccuracy?: boolean;
  fetchImpl?: typeof fetch;
}

function roundCoord4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function mapGeolocationErrorCode(code: number): {
  code: "PERMISSION_DENIED" | "POSITION_UNAVAILABLE" | "TIMEOUT";
  message: string;
} {
  if (code === 1) {
    return {
      code: "PERMISSION_DENIED",
      message: "Location permission was denied. Please enter your pincode or address manually.",
    };
  }
  if (code === 2) {
    return {
      code: "POSITION_UNAVAILABLE",
      message: "Current location is unavailable right now. Please enter your address manually.",
    };
  }
  return {
    code: "TIMEOUT",
    message: "Location detection timed out. Please retry or enter your address manually.",
  };
}

/**
 * Explicit-user-gesture browser GPS detection routed strictly through
 * GET /api/v1/location/reverse-geocode.
 * Call ONLY inside a user click/tap handler — NEVER inside useEffect or on mount.
 */
export async function detectCurrentLocation(
  options: DetectCurrentLocationOptions = {}
): Promise<DetectCurrentLocationResult> {
  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !navigator.geolocation ||
    typeof navigator.geolocation.getCurrentPosition !== "function"
  ) {
    return {
      ok: false,
      lat: null,
      lng: null,
      code: "UNSUPPORTED_BROWSER",
      message: "Your browser does not support GPS location detection. Please enter manually.",
      address: null,
      fallbackToManual: true,
    };
  }

  if (window.isSecureContext === false) {
    return {
      ok: false,
      lat: null,
      lng: null,
      code: "INSECURE_CONTEXT",
      message: "GPS location requires a secure HTTPS connection. Please enter your address manually.",
      address: null,
      fallbackToManual: true,
    };
  }

  let lat4: number;
  let lng4: number;

  try {
    const position = await new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: options.enableHighAccuracy ?? true,
        timeout: options.timeoutMs ?? 8_000,
        maximumAge: options.maximumAgeMs ?? 60_000,
      });
    });

    const rawLat = position.coords?.latitude;
    const rawLng = position.coords?.longitude;
    if (
      typeof rawLat !== "number" ||
      typeof rawLng !== "number" ||
      !Number.isFinite(rawLat) ||
      !Number.isFinite(rawLng)
    ) {
      return {
        ok: false,
        lat: null,
        lng: null,
        code: "POSITION_UNAVAILABLE",
        message: "Received invalid GPS coordinates. Please enter your address manually.",
        address: null,
        fallbackToManual: true,
      };
    }

    lat4 = roundCoord4(rawLat);
    lng4 = roundCoord4(rawLng);
  } catch (err: unknown) {
    const errCode =
      err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "number"
        ? (err as { code: number }).code
        : 2;
    const mapped = mapGeolocationErrorCode(errCode);
    return {
      ok: false,
      lat: null,
      lng: null,
      code: mapped.code,
      message: mapped.message,
      address: null,
      fallbackToManual: true,
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const query = new URLSearchParams({
      lat: lat4.toFixed(4),
      lng: lng4.toFixed(4),
    });
    const res = await fetchImpl(`/api/v1/location/reverse-geocode?${query.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;

    if (res.status === 429 || data?.code === "RATE_LIMITED") {
      return {
        ok: false,
        lat: lat4,
        lng: lng4,
        code: "RATE_LIMITED",
        message: "Location autofill is busy right now. Please retry shortly or enter manually.",
        retryAfterMs: typeof data?.retryAfterMs === "number" ? data.retryAfterMs : undefined,
        address: null,
        fallbackToManual: true,
      };
    }

    if (data?.code === "LIMITER_UNAVAILABLE") {
      return {
        ok: false,
        lat: lat4,
        lng: lng4,
        code: "LIMITER_UNAVAILABLE",
        message: "Automatic address detection is temporarily unavailable. Please enter manually.",
        address: null,
        fallbackToManual: true,
      };
    }

    if (!res.ok || data?.ok !== true || !data.address || typeof data.address !== "object") {
      return {
        ok: false,
        lat: lat4,
        lng: lng4,
        code: "PROVIDER_UNAVAILABLE",
        message: "Couldn't detect address automatically — please enter manually.",
        address: null,
        fallbackToManual: true,
      };
    }

    const addr = data.address as Record<string, unknown>;
    return {
      ok: true,
      lat: lat4,
      lng: lng4,
      cached: data.cached === true,
      address: {
        street: typeof addr.street === "string" ? addr.street : "",
        city: typeof addr.city === "string" ? addr.city : "",
        state: typeof addr.state === "string" ? addr.state : "",
        pincode: typeof addr.pincode === "string" ? addr.pincode : "",
      },
      fallbackToManual: false,
    };
  } catch {
    return {
      ok: false,
      lat: lat4,
      lng: lng4,
      code: "PROVIDER_UNAVAILABLE",
      message: "Couldn't detect address automatically — please enter manually.",
      address: null,
      fallbackToManual: true,
    };
  }
}

/**
 * Looks up Indian postal metadata via GET /api/v1/location/pincode.
 * Gracefully falls back to manual entry when provider is unavailable.
 */
export async function lookupPincode(
  rawCode: string,
  fetchImpl: typeof fetch = fetch
): Promise<PincodeLookupClientResult> {
  const code = normalizeIndianPincode(rawCode);
  if (!code || !INDIAN_PINCODE_REGEX.test(code)) {
    return {
      ok: false,
      found: false,
      code: "INVALID_PINCODE",
      message: "Enter a valid 6-digit Indian pincode.",
      fallbackToManual: true,
    };
  }

  try {
    const res = await fetchImpl(`/api/v1/location/pincode?code=${encodeURIComponent(code)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;

    if (res.status === 429 || data?.code === "RATE_LIMITED") {
      return {
        ok: false,
        found: false,
        code: "RATE_LIMITED",
        message: "Too many pincode lookups. Please enter your city manually.",
        fallbackToManual: true,
      };
    }

    if (!res.ok || data?.ok !== true) {
      return {
        ok: false,
        found: false,
        code: "PROVIDER_UNAVAILABLE",
        message: "Pincode lookup is currently unavailable. Please enter your city manually.",
        fallbackToManual: true,
      };
    }

    return {
      ok: true,
      found: data.found === true,
      cached: data.cached === true,
      pincode: typeof data.pincode === "string" ? data.pincode : code,
      city: typeof data.city === "string" ? data.city : "",
      district: typeof data.district === "string" ? data.district : "",
      state: typeof data.state === "string" ? data.state : "",
      localities: Array.isArray(data.localities)
        ? data.localities.filter((l): l is string => typeof l === "string")
        : [],
      fallbackToManual: false,
    };
  } catch {
    return {
      ok: false,
      found: false,
      code: "PROVIDER_UNAVAILABLE",
      message: "Pincode lookup is currently unavailable. Please enter your city manually.",
      fallbackToManual: true,
    };
  }
}
