// ============================================================
// DELIVERY ZONE VALIDATION, NORMALIZATION & RESOLUTION
// Step 2 — Batch 1 Foundation (Pure, Deterministic, Zero I/O)
// Reuses existing Haversine math from @/lib/onboarding/haversine.
// Strictly separate from dispatchGroups (rider pooling).
// ============================================================

import type {
  DeliveryZoneConfigStatus,
  GeoFence,
} from "@/lib/firestoreSchema";
import { haversineDistance } from "@/lib/onboarding/haversine";
import type {
  BranchResolutionResponse,
  DeliveryZoneRecord,
  ResolvedBranchDTO,
} from "./types";

export const ZONE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const INDIAN_PINCODE_REGEX = /^[1-9]\d{5}$/;

export const MIN_GEOFENCE_RADIUS_KM = 0.5;
export const MAX_GEOFENCE_RADIUS_KM = 50;
export const MIN_ZONE_PRIORITY = 0;
export const MAX_ZONE_PRIORITY = 1000;
export const DEFAULT_ZONE_PRIORITY = 100;
export const MAX_PINCODES_PER_ZONE = 100;
export const MAX_ZONE_NAME_LENGTH = 80;
export const MAX_ZONE_CITY_LENGTH = 80;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; code: string };

export function isValidZoneId(raw: unknown): raw is string {
  return typeof raw === "string" && ZONE_ID_REGEX.test(raw);
}

export function slugifyZoneId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function normalizeIndianPincode(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const trimmed = String(raw).trim();
  if (!INDIAN_PINCODE_REGEX.test(trimmed)) return null;
  return trimmed;
}

export function isValidIndianPincode(raw: unknown): raw is string {
  return typeof raw === "string" && INDIAN_PINCODE_REGEX.test(raw.trim());
}

/**
 * Validates and normalizes serviceable pincodes (accepts array or delimited string).
 * Rejects malformed entries, removes duplicates, sorts lexicographically, and enforces cap.
 */
export function validateAndNormalizePincodes(
  raw: unknown
):
  | { ok: true; pincodes: string[] }
  | { ok: false; error: string; code: string; invalidEntries: string[] } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, pincodes: [] };
  }

  let rawEntries: unknown[];
  if (Array.isArray(raw)) {
    rawEntries = raw;
  } else if (typeof raw === "string") {
    rawEntries = raw
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  } else {
    return {
      ok: false,
      code: "INVALID_PINCODES_TYPE",
      error: "serviceablePincodes must be an array of 6-digit Indian pincodes",
      invalidEntries: [],
    };
  }

  const invalidEntries: string[] = [];
  const validSet = new Set<string>();

  for (const entry of rawEntries) {
    if (typeof entry !== "string" && typeof entry !== "number") {
      invalidEntries.push(String(entry));
      continue;
    }
    const trimmed = String(entry).trim();
    if (!trimmed) continue;
    const normalized = normalizeIndianPincode(trimmed);
    if (!normalized) {
      invalidEntries.push(trimmed);
    } else {
      validSet.add(normalized);
    }
  }

  if (invalidEntries.length > 0) {
    return {
      ok: false,
      code: "INVALID_PINCODE",
      error: `Invalid Indian pincode(s): ${invalidEntries.slice(0, 5).join(", ")}${invalidEntries.length > 5 ? "..." : ""}. Expected 6 digits starting with 1-9.`,
      invalidEntries,
    };
  }

  const pincodes = Array.from(validSet).sort();
  if (pincodes.length > MAX_PINCODES_PER_ZONE) {
    return {
      ok: false,
      code: "TOO_MANY_PINCODES",
      error: `A single zone can have at most ${MAX_PINCODES_PER_ZONE} serviceable pincodes`,
      invalidEntries: [],
    };
  }

  return { ok: true, pincodes };
}

export function isValidCoordinatePair(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Validates the supported GeoFence shape ({ lat, lng, radiusKm }).
 * Rejects malformed geometry, NaN/Infinity, out-of-range coordinates, or invalid radius.
 */
export function validateGeoFence(raw: unknown): ValidationResult<GeoFence | null> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }

  if (typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      code: "INVALID_GEOFENCE",
      error: "geoFence must be an object with numeric lat, lng, and radiusKm",
    };
  }

  const record = raw as Record<string, unknown>;
  const lat = typeof record.lat === "string" && record.lat.trim() !== "" ? Number(record.lat) : record.lat;
  const lng = typeof record.lng === "string" && record.lng.trim() !== "" ? Number(record.lng) : record.lng;
  const radiusKm =
    typeof record.radiusKm === "string" && record.radiusKm.trim() !== ""
      ? Number(record.radiusKm)
      : record.radiusKm;

  if (!isValidCoordinatePair(lat, lng)) {
    return {
      ok: false,
      code: "INVALID_GEOFENCE_COORDINATES",
      error: "geoFence lat must be between -90 and 90 and lng between -180 and 180",
    };
  }

  if (
    typeof radiusKm !== "number" ||
    !Number.isFinite(radiusKm) ||
    radiusKm < MIN_GEOFENCE_RADIUS_KM ||
    radiusKm > MAX_GEOFENCE_RADIUS_KM
  ) {
    return {
      ok: false,
      code: "INVALID_GEOFENCE_RADIUS",
      error: `geoFence radiusKm must be between ${MIN_GEOFENCE_RADIUS_KM} and ${MAX_GEOFENCE_RADIUS_KM} km`,
    };
  }

  return {
    ok: true,
    value: {
      lat: Math.round((lat as number) * 1_000_000) / 1_000_000,
      lng: Math.round((lng as number) * 1_000_000) / 1_000_000,
      radiusKm: Math.round(radiusKm * 100) / 100,
    },
  };
}

export function hasUsableCoverage(
  geoFence: GeoFence | null | undefined,
  serviceablePincodes: ReadonlyArray<string> | undefined
): boolean {
  const geoRes = geoFence != null ? validateGeoFence(geoFence) : null;
  const geoValid = Boolean(geoRes && geoRes.ok && geoRes.value !== null);
  const pinValid =
    Array.isArray(serviceablePincodes) &&
    serviceablePincodes.length > 0 &&
    serviceablePincodes.every((p) => isValidIndianPincode(p));
  return geoValid || pinValid;
}

export function deriveConfigurationStatus(
  geoFence: GeoFence | null | undefined,
  serviceablePincodes: ReadonlyArray<string> | undefined
): DeliveryZoneConfigStatus {
  return hasUsableCoverage(geoFence, serviceablePincodes)
    ? "CONFIGURED"
    : "NEEDS_CONFIGURATION";
}

export interface ValidatedDeliveryZonePayload {
  zoneId: string;
  merchantId: string;
  name: string;
  city: string;
  isActive: boolean;
  priority: number;
  geoFence: GeoFence | null;
  serviceablePincodes: string[];
  configurationStatus: DeliveryZoneConfigStatus;
}

export function validateDeliveryZonePayload(
  raw: Record<string, unknown>
): ValidationResult<ValidatedDeliveryZonePayload> {
  const zoneId = typeof raw.zoneId === "string" ? raw.zoneId.trim() : "";
  if (!isValidZoneId(zoneId)) {
    return {
      ok: false,
      code: "INVALID_ZONE_ID",
      error: "zoneId must be 2-64 chars, lowercase alphanumeric with '-' or '_'",
    };
  }

  const merchantId = typeof raw.merchantId === "string" ? raw.merchantId.trim() : "";
  if (
    !merchantId ||
    merchantId !== raw.merchantId ||
    merchantId.includes("/") ||
    merchantId === "." ||
    merchantId === ".." ||
    merchantId.length > 128
  ) {
    return {
      ok: false,
      code: "INVALID_MERCHANT_ID",
      error: "Valid merchantId is required",
    };
  }

  const name = typeof raw.name === "string" ? raw.name.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > MAX_ZONE_NAME_LENGTH) {
    return {
      ok: false,
      code: "INVALID_ZONE_NAME",
      error: `Zone name is required (max ${MAX_ZONE_NAME_LENGTH} characters)`,
    };
  }

  const city = typeof raw.city === "string" ? raw.city.replace(/\s+/g, " ").trim() : "";
  if (!city || city.length > MAX_ZONE_CITY_LENGTH) {
    return {
      ok: false,
      code: "INVALID_ZONE_CITY",
      error: `City is required (max ${MAX_ZONE_CITY_LENGTH} characters)`,
    };
  }

  const rawPriority = raw.priority === undefined || raw.priority === null || raw.priority === ""
    ? DEFAULT_ZONE_PRIORITY
    : Number(raw.priority);
  if (
    !Number.isInteger(rawPriority) ||
    rawPriority < MIN_ZONE_PRIORITY ||
    rawPriority > MAX_ZONE_PRIORITY
  ) {
    return {
      ok: false,
      code: "INVALID_PRIORITY",
      error: `priority must be an integer between ${MIN_ZONE_PRIORITY} and ${MAX_ZONE_PRIORITY}`,
    };
  }

  const pinRes = validateAndNormalizePincodes(raw.serviceablePincodes);
  if (!pinRes.ok) {
    return { ok: false, code: pinRes.code, error: pinRes.error };
  }

  const geoRes = validateGeoFence(raw.geoFence);
  if (!geoRes.ok) {
    return geoRes;
  }

  const isActive = raw.isActive === true;
  const usable = hasUsableCoverage(geoRes.value, pinRes.pincodes);

  if (isActive && !usable) {
    return {
      ok: false,
      code: "COVERAGE_REQUIRED_FOR_ACTIVE",
      error:
        "Cannot activate zone without valid coverage: add at least one valid 6-digit pincode or a valid GeoFence",
    };
  }

  return {
    ok: true,
    value: {
      zoneId,
      merchantId,
      name,
      city,
      isActive,
      priority: rawPriority,
      geoFence: geoRes.value,
      serviceablePincodes: pinRes.pincodes,
      configurationStatus: usable ? "CONFIGURED" : "NEEDS_CONFIGURATION",
    },
  };
}

// ============================================================
// SHARED ADDRESS-TO-ZONE ACCEPTANCE CONTRACT (Section 4.3)
// Single pure predicate used identically by BOTH:
//   - resolveBranchFromZones() (homepage / location resolver)
//   - verifyDeliveryAddressForMerchantZones() (Batch 2 D2 guard)
// ============================================================

export interface ZoneCoverageInput {
  lat?: unknown;
  lng?: unknown;
  pincode?: unknown;
}

export type ZoneCoverageEvaluation =
  | { accepted: true; matchType: "geofence" | "pincode"; distanceKm: number | null }
  | {
      accepted: false;
      reason:
        | "INVALID_PINCODE"
        | "ZONE_INACTIVE_OR_UNCONFIGURED"
        | "PINCODE_MISMATCH"
        | "PINCODE_REQUIRED"
        | "OUT_OF_GEOFENCE"
        | "COORDINATES_REQUIRED";
    };

export type EvaluableZone = Pick<
  DeliveryZoneRecord,
  "zoneId" | "isActive" | "geoFence" | "serviceablePincodes"
>;

export function hasMalformedNonEmptyPincode(raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw !== "string" && typeof raw !== "number") return true;
  const trimmed = String(raw).trim();
  if (trimmed === "") return false;
  return normalizeIndianPincode(trimmed) === null;
}

/**
 * Single authoritative predicate evaluating whether a single DeliveryZone accepts
 * a given location/address input.
 *
 * Rules (Section 4.3):
 * - Rule 0: Malformed non-empty pincode is ALWAYS rejected (never silently bypassed).
 * - Rule 4: Inactive or unconfigured zone is ALWAYS rejected.
 * - Rule 1 (Hybrid: geoFence + serviceablePincodes):
 *     - When a valid pincode is supplied, pincode membership is MANDATORY (a mismatching
 *       pincode is rejected even when GPS falls inside geoFence.radiusKm).
 *     - Matching pincode + GPS inside radius -> accepted as "geofence" (distance computed).
 *     - Matching pincode + missing/outside GPS -> accepted as "pincode" (fallback).
 *     - When no pincode is supplied (GPS-only browsing), valid GPS inside radius -> "geofence".
 * - Rule 2 (GeoFence-only): requires valid coordinates within geoFence.radiusKm.
 * - Rule 3 (Pincode-only): requires exact matching normalized pincode.
 */
export function evaluateZoneCoverageForAddress(
  zone: EvaluableZone,
  input: ZoneCoverageInput
): ZoneCoverageEvaluation {
  // Rule 0: Reject malformed non-empty pincode immediately
  if (hasMalformedNonEmptyPincode(input.pincode)) {
    return { accepted: false, reason: "INVALID_PINCODE" };
  }

  // Rule 4: Inactive or unconfigured zone always rejected
  if (zone.isActive !== true) {
    return { accepted: false, reason: "ZONE_INACTIVE_OR_UNCONFIGURED" };
  }

  const geoValidation = zone.geoFence != null ? validateGeoFence(zone.geoFence) : null;
  const validGeoFence =
    geoValidation && geoValidation.ok && geoValidation.value ? geoValidation.value : null;
  const pins = Array.isArray(zone.serviceablePincodes)
    ? zone.serviceablePincodes.filter((p) => isValidIndianPincode(p))
    : [];

  if (!validGeoFence && pins.length === 0) {
    return { accepted: false, reason: "ZONE_INACTIVE_OR_UNCONFIGURED" };
  }

  const hasCoords = isValidCoordinatePair(input.lat, input.lng);
  const normalizedPin = normalizeIndianPincode(input.pincode);

  // Rule 1: Hybrid zone (both valid geoFence and valid serviceablePincodes)
  if (validGeoFence && pins.length > 0) {
    if (normalizedPin !== null) {
      if (!pins.includes(normalizedPin)) {
        return { accepted: false, reason: "PINCODE_MISMATCH" };
      }
      if (hasCoords) {
        const dist = haversineDistance(
          input.lat as number,
          input.lng as number,
          validGeoFence.lat,
          validGeoFence.lng
        );
        if (dist <= validGeoFence.radiusKm) {
          return { accepted: true, matchType: "geofence", distanceKm: dist };
        }
      }
      return { accepted: true, matchType: "pincode", distanceKm: null };
    }

    // GPS-only browsing (no pincode supplied)
    if (hasCoords) {
      const dist = haversineDistance(
        input.lat as number,
        input.lng as number,
        validGeoFence.lat,
        validGeoFence.lng
      );
      if (dist <= validGeoFence.radiusKm) {
        return { accepted: true, matchType: "geofence", distanceKm: dist };
      }
      return { accepted: false, reason: "OUT_OF_GEOFENCE" };
    }

    return { accepted: false, reason: "PINCODE_REQUIRED" };
  }

  // Rule 2: GeoFence-only zone
  if (validGeoFence) {
    if (!hasCoords) {
      return { accepted: false, reason: "COORDINATES_REQUIRED" };
    }
    const dist = haversineDistance(
      input.lat as number,
      input.lng as number,
      validGeoFence.lat,
      validGeoFence.lng
    );
    if (dist <= validGeoFence.radiusKm) {
      return { accepted: true, matchType: "geofence", distanceKm: dist };
    }
    return { accepted: false, reason: "OUT_OF_GEOFENCE" };
  }

  // Rule 3: Pincode-only zone
  if (normalizedPin === null) {
    return { accepted: false, reason: "PINCODE_REQUIRED" };
  }
  if (pins.includes(normalizedPin)) {
    return { accepted: true, matchType: "pincode", distanceKm: null };
  }
  return { accepted: false, reason: "PINCODE_MISMATCH" };
}

// ============================================================
// DETERMINISTIC ZONE-TO-BRANCH RESOLVER
// ============================================================

export interface ResolvableBranchMetadata {
  merchantId: string;
  branchName: string;
  slug: string;
  city: string;
  isOnline: boolean;
  merchantOnboardingStatus: string;
  storefrontOnboardingStatus: string;
  isFrozen?: boolean;
  deletedAt?: unknown;
}

export interface ResolveLocationInput {
  lat?: number | null;
  lng?: number | null;
  pincode?: string | null;
}

interface ScoredCandidate {
  zone: DeliveryZoneRecord;
  branch: ResolvableBranchMetadata;
  matchType: "geofence" | "pincode";
  distanceKm: number | null;
}

function isBranchEligible(branch: ResolvableBranchMetadata | undefined): branch is ResolvableBranchMetadata {
  if (!branch) return false;
  return (
    branch.merchantOnboardingStatus === "LIVE" &&
    branch.storefrontOnboardingStatus === "LIVE" &&
    branch.isFrozen !== true &&
    !branch.deletedAt
  );
}

function toResolvedBranchDTO(c: ScoredCandidate): ResolvedBranchDTO {
  return {
    merchantId: c.branch.merchantId,
    branchName: c.branch.branchName,
    slug: c.branch.slug,
    city: c.branch.city,
    isOnline: c.branch.isOnline === true,
    zoneId: c.zone.zoneId,
    zoneName: c.zone.name,
    matchType: c.matchType,
    distanceKm: c.distanceKm !== null ? Math.round(c.distanceKm * 100) / 100 : null,
  };
}

/**
 * Deterministically resolves a customer location (GPS and/or Pincode) against active delivery zones
 * using the shared evaluateZoneCoverageForAddress() predicate.
 * Online branches always beat overlapping offline branches.
 * Pass 1 (geofence) sorts by: online -> nearest distance -> priority DESC -> zoneId ASC.
 * Pass 2 (pincode fallback) sorts by: online -> priority DESC -> zoneId ASC.
 */
export function resolveBranchFromZones(params: {
  zones: ReadonlyArray<DeliveryZoneRecord>;
  branchesByMerchantId: ReadonlyMap<string, ResolvableBranchMetadata>;
  input: ResolveLocationInput;
  nowMs?: number;
}): BranchResolutionResponse {
  const nowMs = params.nowMs ?? Date.now();

  if (hasMalformedNonEmptyPincode(params.input.pincode)) {
    return {
      status: "unserviceable",
      serviceable: false,
      branch: null,
      reason: "INVALID_PINCODE",
      resolvedAtMs: nowMs,
    };
  }

  const eligibleZones = params.zones.filter((zone) => {
    if (zone.isActive !== true) return false;
    if (!hasUsableCoverage(zone.geoFence, zone.serviceablePincodes)) return false;
    return isBranchEligible(params.branchesByMerchantId.get(zone.merchantId));
  });

  const geoCandidates: ScoredCandidate[] = [];
  const pinCandidates: ScoredCandidate[] = [];

  for (const zone of eligibleZones) {
    const evaluation = evaluateZoneCoverageForAddress(zone, params.input);
    if (!evaluation.accepted) continue;

    const candidate: ScoredCandidate = {
      zone,
      branch: params.branchesByMerchantId.get(zone.merchantId)!,
      matchType: evaluation.matchType,
      distanceKm: evaluation.distanceKm,
    };

    if (evaluation.matchType === "geofence") {
      geoCandidates.push(candidate);
    } else {
      pinCandidates.push(candidate);
    }
  }

  // Pass 1: GeoFence-matched candidates
  if (geoCandidates.length > 0) {
    geoCandidates.sort((a, b) => {
      const onlineDiff = Number(b.branch.isOnline) - Number(a.branch.isOnline);
      if (onlineDiff !== 0) return onlineDiff;
      const distDiff = Math.round((a.distanceKm ?? 0) * 1000) - Math.round((b.distanceKm ?? 0) * 1000);
      if (distDiff !== 0) return distDiff;
      const prioDiff = (b.zone.priority ?? DEFAULT_ZONE_PRIORITY) - (a.zone.priority ?? DEFAULT_ZONE_PRIORITY);
      if (prioDiff !== 0) return prioDiff;
      return a.zone.zoneId.localeCompare(b.zone.zoneId);
    });

    const winner = geoCandidates[0];
    const dto = toResolvedBranchDTO(winner);
    return dto.isOnline
      ? { status: "serviceable", serviceable: true, branch: dto, reason: null, resolvedAtMs: nowMs }
      : { status: "branch_offline", serviceable: false, branch: dto, reason: "BRANCH_OFFLINE", resolvedAtMs: nowMs };
  }

  // Pass 2: Pincode-matched candidates (also serves as GPS-to-pincode fallback)
  if (pinCandidates.length > 0) {
    pinCandidates.sort((a, b) => {
      const onlineDiff = Number(b.branch.isOnline) - Number(a.branch.isOnline);
      if (onlineDiff !== 0) return onlineDiff;
      const prioDiff = (b.zone.priority ?? DEFAULT_ZONE_PRIORITY) - (a.zone.priority ?? DEFAULT_ZONE_PRIORITY);
      if (prioDiff !== 0) return prioDiff;
      return a.zone.zoneId.localeCompare(b.zone.zoneId);
    });

    const winner = pinCandidates[0];
    const dto = toResolvedBranchDTO(winner);
    return dto.isOnline
      ? { status: "serviceable", serviceable: true, branch: dto, reason: null, resolvedAtMs: nowMs }
      : { status: "branch_offline", serviceable: false, branch: dto, reason: "BRANCH_OFFLINE", resolvedAtMs: nowMs };
  }

  return {
    status: "unserviceable",
    serviceable: false,
    branch: null,
    reason: "OUT_OF_DELIVERY_AREA",
    resolvedAtMs: nowMs,
  };
}

/**
 * Strict fail-closed verification of a delivery address against a single merchant's active zones.
 * Uses the exact same evaluateZoneCoverageForAddress() predicate as resolveBranchFromZones().
 */
export function verifyDeliveryAddressForMerchantZones(params: {
  merchantZones: ReadonlyArray<EvaluableZone>;
  deliveryAddress: { pincode?: unknown; lat?: unknown; lng?: unknown };
}):
  | { serviceable: true; matchedZoneId: string; matchType: "pincode" | "geofence" }
  | { serviceable: false; code: "INVALID_PINCODE" | "ZONE_NOT_CONFIGURED" | "ADDRESS_OUT_OF_DELIVERY_ZONE"; reason: string } {
  const normalizedPin = normalizeIndianPincode(params.deliveryAddress.pincode);
  if (!normalizedPin) {
    return {
      serviceable: false,
      code: "INVALID_PINCODE",
      reason: "A valid 6-digit Indian delivery pincode is required",
    };
  }

  const activeValidZones = params.merchantZones.filter(
    (z) => z.isActive === true && hasUsableCoverage(z.geoFence, z.serviceablePincodes)
  );

  if (activeValidZones.length === 0) {
    return {
      serviceable: false,
      code: "ZONE_NOT_CONFIGURED",
      reason: "Selected branch has no active configured delivery zone",
    };
  }

  const normalizedInput: ZoneCoverageInput = {
    pincode: normalizedPin,
    lat: params.deliveryAddress.lat,
    lng: params.deliveryAddress.lng,
  };

  for (const zone of activeValidZones) {
    const evaluation = evaluateZoneCoverageForAddress(zone, normalizedInput);
    if (evaluation.accepted) {
      return {
        serviceable: true,
        matchedZoneId: zone.zoneId,
        matchType: evaluation.matchType,
      };
    }
  }

  return {
    serviceable: false,
    code: "ADDRESS_OUT_OF_DELIVERY_ZONE",
    reason: "Delivery address is outside this branch's serviceable delivery zone",
  };
}
