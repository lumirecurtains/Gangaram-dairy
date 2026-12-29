import { describe, it, expect } from "vitest";
import {
  evaluateZoneCoverageForAddress,
  hasUsableCoverage,
  isValidZoneId,
  normalizeIndianPincode,
  resolveBranchFromZones,
  validateAndNormalizePincodes,
  validateDeliveryZonePayload,
  validateGeoFence,
  verifyDeliveryAddressForMerchantZones,
  type ResolvableBranchMetadata,
} from "../zoneResolver";
import type { DeliveryZoneRecord } from "../types";

function makeBranch(
  merchantId: string,
  overrides: Partial<ResolvableBranchMetadata> = {}
): ResolvableBranchMetadata {
  return {
    merchantId,
    branchName: `Gangaram ${merchantId}`,
    slug: `gangaram-${merchantId}`,
    city: "Begusarai",
    isOnline: true,
    merchantOnboardingStatus: "LIVE",
    storefrontOnboardingStatus: "LIVE",
    isFrozen: false,
    deletedAt: null,
    ...overrides,
  };
}

function makeZone(
  zoneId: string,
  merchantId: string,
  overrides: Partial<DeliveryZoneRecord> = {}
): DeliveryZoneRecord {
  return {
    zoneId,
    merchantId,
    name: `Zone ${zoneId}`,
    city: "Begusarai",
    isActive: true,
    priority: 100,
    geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 5 },
    serviceablePincodes: ["851101"],
    configurationStatus: "CONFIGURED",
    source: "admin",
    ...overrides,
  };
}

describe("Delivery Zone Validation & Normalization (Batch 1)", () => {
  it("normalizes and validates Indian 6-digit pincodes, deduplicating and rejecting malformed entries", () => {
    expect(normalizeIndianPincode(" 851101 ")).toBe("851101");
    expect(normalizeIndianPincode("051101")).toBeNull();
    expect(normalizeIndianPincode("85110")).toBeNull();
    expect(normalizeIndianPincode("8511011")).toBeNull();
    expect(normalizeIndianPincode("abc123")).toBeNull();

    expect(validateAndNormalizePincodes(" 851112, 851101 ; 851101 \n 800001 ")).toEqual({
      ok: true,
      pincodes: ["800001", "851101", "851112"],
    });

    const bad = validateAndNormalizePincodes(["851101", "000000", "12345"]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe("INVALID_PINCODE");
      expect(bad.invalidEntries).toEqual(["000000", "12345"]);
    }

    const tooMany = Array.from({ length: 101 }, (_, i) => String(800001 + i));
    const capRes = validateAndNormalizePincodes(tooMany);
    expect(capRes.ok).toBe(false);
    if (!capRes.ok) expect(capRes.code).toBe("TOO_MANY_PINCODES");
  });

  it("validates GeoFence bounds and rejects malformed coordinates or radius", () => {
    expect(validateGeoFence(null)).toEqual({ ok: true, value: null });
    expect(validateGeoFence({ lat: "25.4182", lng: "86.1272", radiusKm: "8" })).toEqual({
      ok: true,
      value: { lat: 25.4182, lng: 86.1272, radiusKm: 8 },
    });

    expect(validateGeoFence({ lat: 91, lng: 86, radiusKm: 5 }).ok).toBe(false);
    expect(validateGeoFence({ lat: 25, lng: -181, radiusKm: 5 }).ok).toBe(false);
    expect(validateGeoFence({ lat: Number.NaN, lng: 86, radiusKm: 5 }).ok).toBe(false);
    expect(validateGeoFence({ lat: 25, lng: 86, radiusKm: 0.2 }).ok).toBe(false);
    expect(validateGeoFence({ lat: 25, lng: 86, radiusKm: 51 }).ok).toBe(false);
    expect(validateGeoFence("invalid").ok).toBe(false);
  });

  it("enforces zone payload invariants and blocks activating a zone without usable coverage", () => {
    expect(isValidZoneId("begusarai-central")).toBe(true);
    expect(isValidZoneId("Bad Zone!")).toBe(false);
    expect(isValidZoneId("a")).toBe(false);

    const activeNoCoverage = validateDeliveryZonePayload({
      zoneId: "zone-empty",
      merchantId: "m-1",
      name: "Empty Zone",
      city: "Begusarai",
      isActive: true,
      serviceablePincodes: [],
      geoFence: null,
    });
    expect(activeNoCoverage.ok).toBe(false);
    if (!activeNoCoverage.ok) {
      expect(activeNoCoverage.code).toBe("COVERAGE_REQUIRED_FOR_ACTIVE");
    }

    const inactiveNoCoverage = validateDeliveryZonePayload({
      zoneId: "zone-draft",
      merchantId: "m-1",
      name: "Draft Zone",
      city: "Begusarai",
      isActive: false,
      serviceablePincodes: [],
      geoFence: null,
    });
    expect(inactiveNoCoverage.ok).toBe(true);
    if (inactiveNoCoverage.ok) {
      expect(inactiveNoCoverage.value.configurationStatus).toBe("NEEDS_CONFIGURATION");
    }

    expect(hasUsableCoverage(null, [])).toBe(false);
    expect(hasUsableCoverage({ lat: 25.4182, lng: 86.1272, radiusKm: 5 }, [])).toBe(true);
    expect(hasUsableCoverage(null, ["851101"])).toBe(true);
  });
});

describe("Shared Address-to-Zone Contract & Resolver / D2 Parity (Section 4.3)", () => {
  const hybridZone = makeZone("zone-hybrid", "m-hybrid", {
    geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 5 },
    serviceablePincodes: ["851101", "851112"],
  });
  const pincodeOnlyZone = makeZone("zone-pin-only", "m-pin", {
    geoFence: null,
    serviceablePincodes: ["800001"],
  });
  const geoOnlyZone = makeZone("zone-geo-only", "m-geo", {
    geoFence: { lat: 25.5941, lng: 85.1376, radiusKm: 4 },
    serviceablePincodes: [],
  });

  // Case 1: GPS inside GeoFence + matching pincode
  it("1. Hybrid zone: accepts GPS inside GeoFence + matching pincode as geofence match", () => {
    const input = { lat: 25.42, lng: 86.13, pincode: "851101" };
    const evalRes = evaluateZoneCoverageForAddress(hybridZone, input);
    expect(evalRes.accepted).toBe(true);
    if (evalRes.accepted) expect(evalRes.matchType).toBe("geofence");
  });

  // Case 2: GPS inside GeoFence + mismatching valid pincode -> REJECT
  it("2. Hybrid zone: REJECTS GPS inside GeoFence when supplied valid pincode mismatches", () => {
    const input = { lat: 25.4182, lng: 86.1272, pincode: "800001" };
    const evalRes = evaluateZoneCoverageForAddress(hybridZone, input);
    expect(evalRes).toEqual({ accepted: false, reason: "PINCODE_MISMATCH" });

    const branches = new Map([["m-hybrid", makeBranch("m-hybrid")]]);
    const resolved = resolveBranchFromZones({
      zones: [hybridZone],
      branchesByMerchantId: branches,
      input,
    });
    expect(resolved.serviceable).toBe(false);
    expect(resolved.status).toBe("unserviceable");

    const verified = verifyDeliveryAddressForMerchantZones({
      merchantZones: [hybridZone],
      deliveryAddress: input,
    });
    expect(verified.serviceable).toBe(false);
    if (!verified.serviceable) expect(verified.code).toBe("ADDRESS_OUT_OF_DELIVERY_ZONE");
  });

  // Case 3: GPS outside GeoFence + matching pincode -> ACCEPT via pincode fallback
  it("3. Hybrid zone: accepts GPS outside GeoFence when pincode matches (pincode fallback)", () => {
    const input = { lat: 28.6139, lng: 77.209, pincode: "851112" };
    const evalRes = evaluateZoneCoverageForAddress(hybridZone, input);
    expect(evalRes).toEqual({ accepted: true, matchType: "pincode", distanceKm: null });
  });

  // Case 4 & 5: Pincode-only zone
  it("4 & 5. Pincode-only zone: accepts matching pincode and rejects mismatching pincode", () => {
    expect(
      evaluateZoneCoverageForAddress(pincodeOnlyZone, { pincode: "800001", lat: 25.4, lng: 86.1 })
    ).toEqual({ accepted: true, matchType: "pincode", distanceKm: null });

    expect(
      evaluateZoneCoverageForAddress(pincodeOnlyZone, { pincode: "851101", lat: 25.59, lng: 85.13 })
    ).toEqual({ accepted: false, reason: "PINCODE_MISMATCH" });
  });

  // Case 6 & 7: GeoFence-only zone
  it("6 & 7. GeoFence-only zone: accepts valid in-radius coords and rejects missing or outside coords", () => {
    const inside = evaluateZoneCoverageForAddress(geoOnlyZone, {
      lat: 25.595,
      lng: 85.138,
      pincode: "800001",
    });
    expect(inside.accepted).toBe(true);
    if (inside.accepted) expect(inside.matchType).toBe("geofence");

    expect(evaluateZoneCoverageForAddress(geoOnlyZone, { pincode: "800001" })).toEqual({
      accepted: false,
      reason: "COORDINATES_REQUIRED",
    });

    expect(
      evaluateZoneCoverageForAddress(geoOnlyZone, { lat: 26.0, lng: 85.0, pincode: "800001" })
    ).toEqual({
      accepted: false,
      reason: "OUT_OF_GEOFENCE",
    });
  });

  // Malformed non-empty pincode never silently bypassed even with valid GPS coords
  it("rejects malformed non-empty pincode even when GPS coordinates fall inside GeoFence", () => {
    const badInput = { lat: 25.4182, lng: 86.1272, pincode: "000000" };
    expect(evaluateZoneCoverageForAddress(hybridZone, badInput)).toEqual({
      accepted: false,
      reason: "INVALID_PINCODE",
    });

    const branches = new Map([["m-hybrid", makeBranch("m-hybrid")]]);
    const resolved = resolveBranchFromZones({
      zones: [hybridZone],
      branchesByMerchantId: branches,
      input: badInput,
    });
    expect(resolved.serviceable).toBe(false);
    expect(resolved.reason).toBe("INVALID_PINCODE");
  });

  // GPS-only browse works without pincode; checkout strictly requires valid pincode
  it("allows GPS-only browse match on hybrid zone without pincode, while D2 checkout requires pincode", () => {
    const gpsOnly = { lat: 25.4182, lng: 86.1272 };
    const branches = new Map([["m-hybrid", makeBranch("m-hybrid")]]);
    const resolved = resolveBranchFromZones({
      zones: [hybridZone],
      branchesByMerchantId: branches,
      input: gpsOnly,
    });
    expect(resolved.serviceable).toBe(true);
    expect(resolved.branch?.matchType).toBe("geofence");

    const verified = verifyDeliveryAddressForMerchantZones({
      merchantZones: [hybridZone],
      deliveryAddress: gpsOnly,
    });
    expect(verified.serviceable).toBe(false);
    if (!verified.serviceable) expect(verified.code).toBe("INVALID_PINCODE");
  });

  // Case 8: Strict parity matrix between resolveBranchFromZones and verifyDeliveryAddressForMerchantZones
  it("8. maintains 100% accept/reject parity between resolveBranchFromZones and verifyDeliveryAddressForMerchantZones", () => {
    const scenarios: Array<{
      label: string;
      zone: DeliveryZoneRecord;
      address: { pincode: string; lat?: number; lng?: number };
      expectedAccepted: boolean;
    }> = [
      {
        label: "hybrid inside + match",
        zone: hybridZone,
        address: { pincode: "851101", lat: 25.419, lng: 86.128 },
        expectedAccepted: true,
      },
      {
        label: "hybrid inside + mismatch",
        zone: hybridZone,
        address: { pincode: "800001", lat: 25.419, lng: 86.128 },
        expectedAccepted: false,
      },
      {
        label: "hybrid outside + match",
        zone: hybridZone,
        address: { pincode: "851112", lat: 28.61, lng: 77.2 },
        expectedAccepted: true,
      },
      {
        label: "pincode-only match",
        zone: pincodeOnlyZone,
        address: { pincode: "800001" },
        expectedAccepted: true,
      },
      {
        label: "pincode-only mismatch",
        zone: pincodeOnlyZone,
        address: { pincode: "851101" },
        expectedAccepted: false,
      },
      {
        label: "geofence-only valid coords",
        zone: geoOnlyZone,
        address: { pincode: "800001", lat: 25.5941, lng: 85.1376 },
        expectedAccepted: true,
      },
      {
        label: "geofence-only missing coords",
        zone: geoOnlyZone,
        address: { pincode: "800001" },
        expectedAccepted: false,
      },
      {
        label: "geofence-only outside coords",
        zone: geoOnlyZone,
        address: { pincode: "800001", lat: 26.5, lng: 86.5 },
        expectedAccepted: false,
      },
    ];

    for (const s of scenarios) {
      const branches = new Map([[s.zone.merchantId, makeBranch(s.zone.merchantId)]]);
      const resolved = resolveBranchFromZones({
        zones: [s.zone],
        branchesByMerchantId: branches,
        input: s.address,
      });
      const verified = verifyDeliveryAddressForMerchantZones({
        merchantZones: [s.zone],
        deliveryAddress: s.address,
      });

      expect(resolved.serviceable, `${s.label} resolver`).toBe(s.expectedAccepted);
      expect(verified.serviceable, `${s.label} D2 guard`).toBe(s.expectedAccepted);
      expect(resolved.serviceable, `${s.label} parity`).toBe(verified.serviceable);
    }
  });
});

describe("Deterministic Branch Tie-Breaking & Unconfigured Branch Exclusion", () => {
  it("prefers online branch over overlapping offline branch and returns branch_offline when all matches are offline", () => {
    const zOffline = makeZone("zone-a-offline", "m-off", { priority: 900 });
    const zOnline = makeZone("zone-b-online", "m-on", { priority: 100 });
    const branches = new Map([
      ["m-off", makeBranch("m-off", { isOnline: false })],
      ["m-on", makeBranch("m-on", { isOnline: true })],
    ]);

    const res = resolveBranchFromZones({
      zones: [zOffline, zOnline],
      branchesByMerchantId: branches,
      input: { pincode: "851101" },
    });
    expect(res.status).toBe("serviceable");
    expect(res.branch?.merchantId).toBe("m-on");

    const allOff = resolveBranchFromZones({
      zones: [zOffline],
      branchesByMerchantId: branches,
      input: { pincode: "851101" },
    });
    expect(allOff.status).toBe("branch_offline");
    expect(allOff.serviceable).toBe(false);
    expect(allOff.branch?.merchantId).toBe("m-off");
  });

  it("tie-breaks GeoFence matches by nearest distance -> priority DESC -> zoneId ASC", () => {
    const zFar = makeZone("zone-a", "m-far", {
      geoFence: { lat: 25.43, lng: 86.14, radiusKm: 10 },
      serviceablePincodes: ["851101"],
      priority: 500,
    });
    const zNearLowPrio = makeZone("zone-b", "m-near-1", {
      geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 10 },
      serviceablePincodes: ["851101"],
      priority: 100,
    });
    const zNearHighPrio = makeZone("zone-c", "m-near-2", {
      geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 10 },
      serviceablePincodes: ["851101"],
      priority: 200,
    });

    const branches = new Map([
      ["m-far", makeBranch("m-far")],
      ["m-near-1", makeBranch("m-near-1")],
      ["m-near-2", makeBranch("m-near-2")],
    ]);

    const res = resolveBranchFromZones({
      zones: [zFar, zNearLowPrio, zNearHighPrio],
      branchesByMerchantId: branches,
      input: { lat: 25.4182, lng: 86.1272, pincode: "851101" },
    });
    expect(res.branch?.merchantId).toBe("m-near-2");

    // Equal distance and equal priority -> zoneId ASC
    const zSame1 = makeZone("zone-alpha", "m-1", { priority: 200 });
    const zSame2 = makeZone("zone-beta", "m-2", { priority: 200 });
    const tieBranches = new Map([
      ["m-1", makeBranch("m-1")],
      ["m-2", makeBranch("m-2")],
    ]);
    const tieRes = resolveBranchFromZones({
      zones: [zSame2, zSame1],
      branchesByMerchantId: tieBranches,
      input: { pincode: "851101" },
    });
    expect(tieRes.branch?.zoneId).toBe("zone-alpha");
  });

  it("excludes unconfigured, inactive, frozen, or non-LIVE branches and fails closed on D2 verification", () => {
    const inactiveZone = makeZone("z-inact", "m-1", { isActive: false });
    const frozenZone = makeZone("z-frozen", "m-frozen");
    const draftZone = makeZone("z-draft", "m-draft");
    const branches = new Map([
      ["m-1", makeBranch("m-1")],
      ["m-frozen", makeBranch("m-frozen", { isFrozen: true })],
      ["m-draft", makeBranch("m-draft", { merchantOnboardingStatus: "DRAFT" })],
    ]);

    const res = resolveBranchFromZones({
      zones: [inactiveZone, frozenZone, draftZone],
      branchesByMerchantId: branches,
      input: { pincode: "851101", lat: 25.4182, lng: 86.1272 },
    });
    expect(res.status).toBe("unserviceable");
    expect(res.branch).toBeNull();

    const d2NoZones = verifyDeliveryAddressForMerchantZones({
      merchantZones: [inactiveZone],
      deliveryAddress: { pincode: "851101" },
    });
    expect(d2NoZones.serviceable).toBe(false);
    if (!d2NoZones.serviceable) expect(d2NoZones.code).toBe("ZONE_NOT_CONFIGURED");
  });
});
