// ============================================================
// SAFE LEGACY DELIVERY ZONE MIGRATION PLANNER (Correction B)
// Step 2 — Batch 1 Foundation (Pure, Idempotent, Auditable)
//
// Invariants:
// 1. Existing zones for a merchant are NEVER overwritten (SKIPPED_EXISTING).
// 2. LIVE status alone NEVER activates a zone.
// 3. isActive: true ONLY when onboardingStatus === "LIVE" AND valid
//    usable coverage (valid geoFence and/or valid serviceablePincodes) exists.
// 4. Missing or malformed coverage produces an INACTIVE zone flagged as
//    NEEDS_CONFIGURATION with auditable migrationNotes.
// 5. Coverage is NEVER invented or inferred.
// 6. billing.pincode is NEVER treated as delivery coverage (informational note only).
// ============================================================

import type { DeliveryZoneConfigStatus, GeoFence } from "@/lib/firestoreSchema";
import type {
  LegacyMigrationMerchantOutcome,
  LegacyMigrationOutcomeCode,
} from "./types";
import {
  DEFAULT_ZONE_PRIORITY,
  normalizeIndianPincode,
  slugifyZoneId,
  validateGeoFence,
} from "./zoneResolver";

export interface LegacyMerchantInput {
  merchantId: string;
  onboardingStatus?: unknown;
  geoFence?: unknown;
  billing?: {
    pincode?: unknown;
    city?: unknown;
  } | null;
  serviceablePincodes?: unknown;
}

export interface LegacyStorefrontInput {
  name?: unknown;
  city?: unknown;
}

export interface PlannedMigratedZoneDoc {
  zoneId: string;
  merchantId: string;
  name: string;
  city: string;
  isActive: boolean;
  priority: number;
  geoFence: GeoFence | null;
  serviceablePincodes: string[];
  configurationStatus: DeliveryZoneConfigStatus;
  source: "legacy_migration";
  migrationNotes: string[];
}

export interface LegacyMigrationPlanItem {
  shouldCreate: boolean;
  zoneDoc: PlannedMigratedZoneDoc | null;
  outcome: LegacyMigrationMerchantOutcome;
}

export function buildLegacyDefaultZoneId(merchantId: string): string {
  const base = slugifyZoneId(merchantId) || "branch";
  const maxBaseLen = 64 - "-default".length;
  return `${base.slice(0, maxBaseLen)}-default`;
}

export function planLegacyZoneMigrationForMerchant(params: {
  merchant: LegacyMerchantInput;
  storefront?: LegacyStorefrontInput | null;
  hasExistingZone: boolean;
}): LegacyMigrationPlanItem {
  const { merchant, storefront, hasExistingZone } = params;
  const merchantId = merchant.merchantId;
  const onboardingStatus =
    typeof merchant.onboardingStatus === "string" && merchant.onboardingStatus.trim()
      ? merchant.onboardingStatus.trim()
      : "UNKNOWN";
  const branchName =
    typeof storefront?.name === "string" && storefront.name.trim()
      ? storefront.name.trim()
      : merchantId;
  const city =
    (typeof storefront?.city === "string" && storefront.city.trim()) ||
    (typeof merchant.billing?.city === "string" && merchant.billing.city.trim()) ||
    "Unassigned City";
  const zoneId = buildLegacyDefaultZoneId(merchantId);

  if (hasExistingZone) {
    return {
      shouldCreate: false,
      zoneDoc: null,
      outcome: {
        merchantId,
        branchName,
        onboardingStatus,
        zoneId,
        outcome: "SKIPPED_EXISTING",
        isActive: false,
        configurationStatus: "CONFIGURED",
        validGeoFence: false,
        validPincodeCount: 0,
        notes: ["Merchant already has a delivery zone configured; skipped to preserve admin data."],
      },
    };
  }

  const notes: string[] = [];
  let hadMalformedInput = false;

  // 1. Inspect legacy geoFence without inventing geometry
  let validGeoFence: GeoFence | null = null;
  if (merchant.geoFence !== undefined && merchant.geoFence !== null) {
    const geoResult = validateGeoFence(merchant.geoFence);
    if (geoResult.ok && geoResult.value) {
      validGeoFence = geoResult.value;
    } else if (!geoResult.ok) {
      hadMalformedInput = true;
      notes.push(`Discarded malformed legacy geoFence: ${geoResult.error}`);
    }
  }

  // 2. Inspect ONLY explicitly designated legacy serviceablePincodes (NEVER billing.pincode)
  const validPinSet = new Set<string>();
  const rawPinCandidates: Array<{ label: string; value: unknown }> = [];

  if (Array.isArray(merchant.serviceablePincodes)) {
    merchant.serviceablePincodes.forEach((p, idx) => {
      rawPinCandidates.push({ label: `serviceablePincodes[${idx}]`, value: p });
    });
  } else if (merchant.serviceablePincodes !== undefined && merchant.serviceablePincodes !== null) {
    hadMalformedInput = true;
    notes.push("Discarded malformed legacy serviceablePincodes: expected an array");
  }

  for (const candidate of rawPinCandidates) {
    const normalized = normalizeIndianPincode(candidate.value);
    if (normalized) {
      validPinSet.add(normalized);
    } else {
      hadMalformedInput = true;
      notes.push(`Discarded malformed legacy ${candidate.label}: "${String(candidate.value)}"`);
    }
  }

  const validPincodes = Array.from(validPinSet).sort();
  const hasValidCoverage = validGeoFence !== null || validPincodes.length > 0;

  // Explicitly ignore billing.pincode as delivery coverage; record non-authoritative hint only
  if (
    !hasValidCoverage &&
    merchant.billing &&
    merchant.billing.pincode !== undefined &&
    merchant.billing.pincode !== null &&
    String(merchant.billing.pincode).trim() !== ""
  ) {
    notes.push(
      "billing.pincode is not treated as delivery coverage; configure serviceablePincodes or geoFence manually."
    );
  }

  const isLive = onboardingStatus === "LIVE";

  // Correction B strict activation invariant: LIVE status alone NEVER activates a zone.
  const isActive = isLive && hasValidCoverage;
  const configurationStatus: DeliveryZoneConfigStatus = hasValidCoverage
    ? "CONFIGURED"
    : "NEEDS_CONFIGURATION";

  let outcomeCode: LegacyMigrationOutcomeCode;
  if (hasValidCoverage) {
    if (isLive) {
      outcomeCode = "MIGRATED_ACTIVE";
      notes.push("Activated with verified legacy coverage.");
    } else {
      outcomeCode = "MIGRATED_INACTIVE_NON_LIVE";
      notes.push(
        `Preserved verified legacy coverage as inactive because merchant onboardingStatus is ${onboardingStatus}.`
      );
    }
  } else if (hadMalformedInput) {
    outcomeCode = "MIGRATED_MALFORMED_NEEDS_CONFIGURATION";
    notes.push(
      "Created inactive zone flagged NEEDS_CONFIGURATION because legacy coverage was malformed."
    );
  } else {
    outcomeCode = "MIGRATED_NEEDS_CONFIGURATION";
    notes.push(
      "Created inactive zone flagged NEEDS_CONFIGURATION because merchant has no legacy geoFence or pincode."
    );
  }

  const zoneDoc: PlannedMigratedZoneDoc = {
    zoneId,
    merchantId,
    name: `${branchName} Default Zone`.slice(0, 80),
    city: city.slice(0, 80),
    isActive,
    priority: DEFAULT_ZONE_PRIORITY,
    geoFence: validGeoFence,
    serviceablePincodes: validPincodes,
    configurationStatus,
    source: "legacy_migration",
    migrationNotes: notes,
  };

  return {
    shouldCreate: true,
    zoneDoc,
    outcome: {
      merchantId,
      branchName,
      onboardingStatus,
      zoneId,
      outcome: outcomeCode,
      isActive,
      configurationStatus,
      validGeoFence: validGeoFence !== null,
      validPincodeCount: validPincodes.length,
      notes,
    },
  };
}
