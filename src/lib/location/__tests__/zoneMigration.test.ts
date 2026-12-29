import { describe, it, expect } from "vitest";
import {
  buildLegacyDefaultZoneId,
  planLegacyZoneMigrationForMerchant,
} from "../zoneMigration";

describe("Safe Legacy Delivery-Zone Migration Planner (Section 4.4)", () => {
  it("1. LIVE merchant with valid GeoFence -> MIGRATED_ACTIVE (isActive: true, CONFIGURED)", () => {
    const plan = planLegacyZoneMigrationForMerchant({
      merchant: {
        merchantId: "branch-patna",
        onboardingStatus: "LIVE",
        geoFence: { lat: 25.5941, lng: 85.1376, radiusKm: 8 },
      },
      storefront: { name: "Gangaram Patna", city: "Patna" },
      hasExistingZone: false,
    });

    expect(plan.shouldCreate).toBe(true);
    expect(plan.outcome.outcome).toBe("MIGRATED_ACTIVE");
    expect(plan.outcome.isActive).toBe(true);
    expect(plan.outcome.configurationStatus).toBe("CONFIGURED");
    expect(plan.zoneDoc?.isActive).toBe(true);
    expect(plan.zoneDoc?.geoFence).toEqual({ lat: 25.5941, lng: 85.1376, radiusKm: 8 });
    expect(plan.zoneDoc?.serviceablePincodes).toEqual([]);
    expect(plan.zoneDoc?.source).toBe("legacy_migration");
  });

  it("2. LIVE merchant with explicitly designated valid serviceablePincodes -> MIGRATED_ACTIVE", () => {
    const plan = planLegacyZoneMigrationForMerchant({
      merchant: {
        merchantId: "branch-bgs",
        onboardingStatus: "LIVE",
        serviceablePincodes: ["851112", "851101", "851101"],
      },
      storefront: { name: "Gangaram Begusarai", city: "Begusarai" },
      hasExistingZone: false,
    });

    expect(plan.shouldCreate).toBe(true);
    expect(plan.outcome.outcome).toBe("MIGRATED_ACTIVE");
    expect(plan.outcome.isActive).toBe(true);
    expect(plan.zoneDoc?.serviceablePincodes).toEqual(["851101", "851112"]);
    expect(plan.zoneDoc?.geoFence).toBeNull();
  });

  it("3. LIVE merchant with ONLY billing.pincode -> INACTIVE & NEEDS_CONFIGURATION (billing.pincode NEVER treated as delivery coverage)", () => {
    const plan = planLegacyZoneMigrationForMerchant({
      merchant: {
        merchantId: "branch-billing-only",
        onboardingStatus: "LIVE",
        billing: { pincode: "851101", city: "Begusarai" },
      },
      storefront: { name: "Gangaram Town", city: "Begusarai" },
      hasExistingZone: false,
    });

    expect(plan.shouldCreate).toBe(true);
    expect(plan.outcome.outcome).toBe("MIGRATED_NEEDS_CONFIGURATION");
    expect(plan.outcome.isActive).toBe(false);
    expect(plan.outcome.configurationStatus).toBe("NEEDS_CONFIGURATION");
    expect(plan.outcome.validPincodeCount).toBe(0);
    expect(plan.zoneDoc?.isActive).toBe(false);
    expect(plan.zoneDoc?.serviceablePincodes).toEqual([]);
    expect(plan.zoneDoc?.geoFence).toBeNull();
    expect(plan.zoneDoc?.configurationStatus).toBe("NEEDS_CONFIGURATION");
    expect(plan.outcome.notes.join(" ")).toContain("billing.pincode is not treated as delivery coverage");
  });

  it("4. LIVE merchant with NO coverage -> INACTIVE & NEEDS_CONFIGURATION (LIVE alone never activates)", () => {
    const plan = planLegacyZoneMigrationForMerchant({
      merchant: {
        merchantId: "branch-empty",
        onboardingStatus: "LIVE",
      },
      storefront: { name: "Gangaram New", city: "Patna" },
      hasExistingZone: false,
    });

    expect(plan.shouldCreate).toBe(true);
    expect(plan.outcome.outcome).toBe("MIGRATED_NEEDS_CONFIGURATION");
    expect(plan.outcome.isActive).toBe(false);
    expect(plan.zoneDoc?.isActive).toBe(false);
    expect(plan.zoneDoc?.configurationStatus).toBe("NEEDS_CONFIGURATION");
    expect(plan.zoneDoc?.serviceablePincodes).toEqual([]);
    expect(plan.zoneDoc?.geoFence).toBeNull();
  });

  it("5. LIVE merchant with malformed GeoFence / pincodes -> discarded, INACTIVE & NEEDS_CONFIGURATION", () => {
    const plan = planLegacyZoneMigrationForMerchant({
      merchant: {
        merchantId: "branch-malformed",
        onboardingStatus: "LIVE",
        geoFence: { lat: 999, lng: 86, radiusKm: -5 },
        serviceablePincodes: ["000000", "abc"],
      },
      storefront: { name: "Gangaram Bad", city: "Begusarai" },
      hasExistingZone: false,
    });

    expect(plan.shouldCreate).toBe(true);
    expect(plan.outcome.outcome).toBe("MIGRATED_MALFORMED_NEEDS_CONFIGURATION");
    expect(plan.outcome.isActive).toBe(false);
    expect(plan.outcome.configurationStatus).toBe("NEEDS_CONFIGURATION");
    expect(plan.zoneDoc?.geoFence).toBeNull();
    expect(plan.zoneDoc?.serviceablePincodes).toEqual([]);
    expect(plan.outcome.notes.some((n) => n.includes("Discarded malformed legacy geoFence"))).toBe(
      true
    );
  });

  it("6. Non-LIVE merchant with valid GeoFence -> MIGRATED_INACTIVE_NON_LIVE (isActive: false, CONFIGURED)", () => {
    const plan = planLegacyZoneMigrationForMerchant({
      merchant: {
        merchantId: "branch-draft",
        onboardingStatus: "DRAFT",
        geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 6 },
      },
      storefront: { name: "Gangaram Draft", city: "Begusarai" },
      hasExistingZone: false,
    });

    expect(plan.shouldCreate).toBe(true);
    expect(plan.outcome.outcome).toBe("MIGRATED_INACTIVE_NON_LIVE");
    expect(plan.outcome.isActive).toBe(false);
    expect(plan.outcome.configurationStatus).toBe("CONFIGURED");
    expect(plan.zoneDoc?.geoFence).toEqual({ lat: 25.4182, lng: 86.1272, radiusKm: 6 });
  });

  it("7. Idempotency: merchant with existing zone -> SKIPPED_EXISTING (never overwrites admin data)", () => {
    const plan = planLegacyZoneMigrationForMerchant({
      merchant: {
        merchantId: "demo-merchant-1",
        onboardingStatus: "LIVE",
        geoFence: { lat: 25.5941, lng: 85.1376, radiusKm: 8 },
      },
      storefront: { name: "Gangaram", city: "Patna" },
      hasExistingZone: true,
    });

    expect(plan.shouldCreate).toBe(false);
    expect(plan.zoneDoc).toBeNull();
    expect(plan.outcome.outcome).toBe("SKIPPED_EXISTING");
    expect(buildLegacyDefaultZoneId("demo-merchant-1")).toBe("demo-merchant-1-default");
  });
});
