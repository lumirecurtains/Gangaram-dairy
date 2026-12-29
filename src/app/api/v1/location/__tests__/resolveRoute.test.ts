import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockCheckRateLimit = vi.fn();

type MockDocData = Record<string, unknown>;
let mockDocs: Record<string, MockDocData | undefined> = {};
let firestoreReadCounts = {
  deliveryZones: 0,
  merchants: 0,
  storefronts: 0,
};

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function makeCollectionQuery(
  colPath: string,
  filters: Array<[string, unknown]> = [],
  orderByField: { field: string; dir: "asc" | "desc" } | null = null
) {
  return {
    where: (field: string, _op: string, value: unknown) =>
      makeCollectionQuery(colPath, [...filters, [field, value]], orderByField),
    orderBy: (field: string, dir: "asc" | "desc" = "asc") =>
      makeCollectionQuery(colPath, filters, { field, dir }),
    limit: () => makeCollectionQuery(colPath, filters, orderByField),
    get: async () => {
      if (colPath === "deliveryZones") firestoreReadCounts.deliveryZones += 1;
      if (colPath === "merchants") firestoreReadCounts.merchants += 1;
      if (colPath === "storefronts") firestoreReadCounts.storefronts += 1;

      const prefix = `${colPath}/`;
      const matched = Object.entries(mockDocs)
        .filter(([p, data]) => {
          if (!data || !p.startsWith(prefix)) return false;
          const rest = p.slice(prefix.length);
          if (rest.includes("/")) return false;
          return filters.every(([f, v]) => data[f] === v);
        })
        .map(([p, data]) => ({
          id: p.slice(prefix.length),
          data: () => cloneDeep(data!),
        }));

      if (orderByField) {
        matched.sort((a, b) => {
          const av = Number(a.data()[orderByField.field] ?? 0);
          const bv = Number(b.data()[orderByField.field] ?? 0);
          return orderByField.dir === "desc" ? bv - av : av - bv;
        });
      }

      return { empty: matched.length === 0, docs: matched };
    },
  };
}

vi.mock("@/lib/security/rateLimiter", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  getFirestore: () => ({
    collection: (colPath: string) => makeCollectionQuery(colPath),
  }),
}));

import { POST as resolvePOST } from "../resolve/route";
import { GET as previewGET } from "../preview-branch/route";
import { invalidateZoneCache, ZONE_CACHE_TTL_MS } from "@/lib/location/zoneServer";

function makeResolveReq(body: unknown, headers?: Record<string, string>) {
  return new NextRequest("http://localhost/api/v1/location/resolve", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.10",
      ...(headers ?? {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("Batch 2 — POST /api/v1/location/resolve & GET /api/v1/location/preview-branch", () => {
  beforeEach(() => {
    mockDocs = {};
    firestoreReadCounts = { deliveryZones: 0, merchants: 0, storefronts: 0 };
    vi.clearAllMocks();
    invalidateZoneCache();
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 119, resetAt: Date.now() + 60_000 });

    // Seed merchants with sensitive private fields that must NEVER leak
    mockDocs["merchants/branch-hybrid"] = {
      onboardingStatus: "LIVE",
      isFrozen: false,
      billing: { gstNumber: "10AAAAA0000A1Z5", fssaiNumber: "12345678901234", pincode: "851101" },
      razorpayAccountId: "acc_secret_hybrid",
      minimumProfitFloor: 42,
      ownerUid: "owner-secret-uid",
    };
    mockDocs["storefronts/branch-hybrid"] = {
      name: "Gangaram Begusarai Central",
      slug: "gangaram-begusarai",
      city: "Begusarai",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["deliveryZones/zone-hybrid"] = {
      zoneId: "zone-hybrid",
      merchantId: "branch-hybrid",
      name: "Begusarai Hybrid Zone",
      city: "Begusarai",
      isActive: true,
      priority: 100,
      geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 8 },
      serviceablePincodes: ["851101", "851112"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    mockDocs["merchants/branch-pin-only"] = {
      onboardingStatus: "LIVE",
      isFrozen: false,
      razorpayAccountId: "acc_secret_pin",
    };
    mockDocs["storefronts/branch-pin-only"] = {
      name: "Gangaram Patna Pin Branch",
      slug: "gangaram-patna-pin",
      city: "Patna",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["deliveryZones/zone-pin-only"] = {
      zoneId: "zone-pin-only",
      merchantId: "branch-pin-only",
      name: "Patna Pincode Only",
      city: "Patna",
      isActive: true,
      priority: 90,
      geoFence: null,
      serviceablePincodes: ["800001"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    mockDocs["merchants/branch-geo-only"] = {
      onboardingStatus: "LIVE",
      isFrozen: false,
      razorpayAccountId: "acc_secret_geo",
    };
    mockDocs["storefronts/branch-geo-only"] = {
      name: "Gangaram Gaya Geo Branch",
      slug: "gangaram-gaya-geo",
      city: "Gaya",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["deliveryZones/zone-geo-only"] = {
      zoneId: "zone-geo-only",
      merchantId: "branch-geo-only",
      name: "Gaya GeoFence Only",
      city: "Gaya",
      isActive: true,
      priority: 80,
      geoFence: { lat: 24.7914, lng: 85.0002, radiusKm: 5 },
      serviceablePincodes: [],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    mockDocs["merchants/branch-offline"] = {
      onboardingStatus: "LIVE",
      isFrozen: false,
      razorpayAccountId: "acc_secret_offline",
    };
    mockDocs["storefronts/branch-offline"] = {
      name: "Gangaram Darbhanga Closed",
      slug: "gangaram-darbhanga",
      city: "Darbhanga",
      onboardingStatus: "LIVE",
      isOnline: false,
    };
    mockDocs["deliveryZones/zone-offline"] = {
      zoneId: "zone-offline",
      merchantId: "branch-offline",
      name: "Darbhanga Zone",
      city: "Darbhanga",
      isActive: true,
      priority: 120,
      geoFence: null,
      serviceablePincodes: ["846004"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hybrid zone: accepts GPS inside + matching PIN as geofence match", async () => {
    const res = await resolvePOST(
      makeResolveReq({ source: "gps", lat: 25.42, lng: 86.13, pincode: "851101" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("serviceable");
    expect(json.serviceable).toBe(true);
    expect(json.branch.merchantId).toBe("branch-hybrid");
    expect(json.branch.matchType).toBe("geofence");
    expect(typeof json.branch.distanceKm).toBe("number");
    expect(json.reason).toBeNull();
  });

  it("hybrid zone: rejects GPS inside + mismatching valid PIN as unserviceable", async () => {
    const res = await resolvePOST(
      makeResolveReq({ source: "gps", lat: 25.4182, lng: 86.1272, pincode: "999999" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("unserviceable");
    expect(json.serviceable).toBe(false);
    expect(json.branch).toBeNull();
    expect(json.reason).toBe("OUT_OF_DELIVERY_AREA");
  });

  it("hybrid zone: accepts GPS outside + matching PIN via approved pincode fallback", async () => {
    const res = await resolvePOST(
      makeResolveReq({ source: "saved_address", lat: 28.6139, lng: 77.209, pincode: "851101" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("serviceable");
    expect(json.serviceable).toBe(true);
    expect(json.branch.merchantId).toBe("branch-hybrid");
    expect(json.branch.matchType).toBe("pincode");
    expect(json.branch.distanceKm).toBeNull();
  });

  it("pincode-only zone: accepts matching PIN and rejects mismatching PIN", async () => {
    const okRes = await resolvePOST(makeResolveReq({ source: "pincode", pincode: "800001" }));
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.status).toBe("serviceable");
    expect(okJson.branch.merchantId).toBe("branch-pin-only");
    expect(okJson.branch.matchType).toBe("pincode");

    const badRes = await resolvePOST(makeResolveReq({ source: "pincode", pincode: "800099" }));
    expect(badRes.status).toBe(200);
    const badJson = await badRes.json();
    expect(badJson.status).toBe("unserviceable");
    expect(badJson.branch).toBeNull();
  });

  it("geofence-only zone: accepts valid inside coords and rejects missing/outside coords", async () => {
    const okRes = await resolvePOST(
      makeResolveReq({ source: "gps", lat: 24.792, lng: 85.001 })
    );
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.status).toBe("serviceable");
    expect(okJson.branch.merchantId).toBe("branch-geo-only");
    expect(okJson.branch.matchType).toBe("geofence");

    // Valid pincode but missing coords cannot satisfy GeoFence-only zone
    const noCoordsRes = await resolvePOST(
      makeResolveReq({ source: "pincode", pincode: "823001" })
    );
    expect(noCoordsRes.status).toBe(200);
    const noCoordsJson = await noCoordsRes.json();
    expect(noCoordsJson.status).toBe("unserviceable");
    expect(noCoordsJson.branch).toBeNull();

    // Out-of-range coordinates return 400
    const badCoordsRes = await resolvePOST(
      makeResolveReq({ source: "gps", lat: 120, lng: 85.0 })
    );
    expect(badCoordsRes.status).toBe(400);
    const badCoordsJson = await badCoordsRes.json();
    expect(badCoordsJson.code).toBe("INVALID_COORDINATES");
  });

  it("rejects malformed non-empty PIN and invalid request payloads with HTTP 400", async () => {
    const malformedPin = await resolvePOST(
      makeResolveReq({ lat: 25.4182, lng: 86.1272, pincode: "000123" })
    );
    expect(malformedPin.status).toBe(400);
    expect((await malformedPin.json()).code).toBe("INVALID_PINCODE");

    const badJson = await resolvePOST(makeResolveReq("{not-json"));
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).code).toBe("INVALID_PAYLOAD");

    const emptyInput = await resolvePOST(makeResolveReq({ source: "pincode" }));
    expect(emptyInput.status).toBe(400);
    expect((await emptyInput.json()).code).toBe("LOCATION_INPUT_REQUIRED");

    const partialCoords = await resolvePOST(makeResolveReq({ lat: 25.4 }));
    expect(partialCoords.status).toBe(400);
    expect((await partialCoords.json()).code).toBe("INVALID_COORDINATES");

    const badSource = await resolvePOST(makeResolveReq({ source: "spoof", pincode: "851101" }));
    expect(badSource.status).toBe(400);
    expect((await badSource.json()).code).toBe("INVALID_SOURCE");
  });

  it("returns branch_offline when matched LIVE branch is offline", async () => {
    const res = await resolvePOST(makeResolveReq({ source: "pincode", pincode: "846004" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("branch_offline");
    expect(json.serviceable).toBe(false);
    expect(json.reason).toBe("BRANCH_OFFLINE");
    expect(json.branch.merchantId).toBe("branch-offline");
    expect(json.branch.isOnline).toBe(false);
  });

  it("enforces location:resolve:ip rate limit and returns HTTP 429 when exceeded", async () => {
    mockCheckRateLimit.mockResolvedValueOnce({ allowed: false, remaining: 0, resetAt: Date.now() + 60_000 });
    const res = await resolvePOST(
      makeResolveReq({ source: "pincode", pincode: "851101" }, { "x-forwarded-for": "198.51.100.42, 10.0.0.1" })
    );
    expect(res.status).toBe(429);
    expect(mockCheckRateLimit).toHaveBeenCalledWith("198.51.100.42", "location:resolve:ip");
    const json = await res.json();
    expect(json.code).toBe("RATE_LIMITED");
  });

  it("never leaks private merchant fields in resolve or preview-branch responses", async () => {
    const resResolve = await resolvePOST(
      makeResolveReq({ source: "gps", lat: 25.4182, lng: 86.1272, pincode: "851101" })
    );
    expect(resResolve.status).toBe(200);
    const resolveText = JSON.stringify(await resResolve.json());
    for (const forbidden of [
      "acc_secret",
      "gstNumber",
      "fssaiNumber",
      "minimumProfitFloor",
      "ownerUid",
      "billing",
    ]) {
      expect(resolveText).not.toContain(forbidden);
    }

    const resPreview = await previewGET();
    expect(resPreview.status).toBe(200);
    const previewJson = await resPreview.json();
    expect(previewJson.browseOnly).toBe(true);
    expect(previewJson.serviceable).toBeUndefined();
    expect(previewJson.branch).toEqual({
      merchantId: "branch-hybrid",
      branchName: "Gangaram Begusarai Central",
      slug: "gangaram-begusarai",
      city: "Begusarai",
      isOnline: true,
    });
    const previewText = JSON.stringify(previewJson);
    for (const forbidden of [
      "acc_secret",
      "gstNumber",
      "fssaiNumber",
      "minimumProfitFloor",
      "ownerUid",
      "billing",
      "zoneId",
    ]) {
      expect(previewText).not.toContain(forbidden);
    }
  });

  it("preserves deterministic multi-branch tie-breaking (online > distance > priority > zoneId)", async () => {
    // Add an overlapping closer OFFLINE branch and a farther lower-priority ONLINE branch
    mockDocs["merchants/branch-closer-offline"] = { onboardingStatus: "LIVE", isFrozen: false };
    mockDocs["storefronts/branch-closer-offline"] = {
      name: "Offline Closer",
      slug: "offline-closer",
      city: "Begusarai",
      onboardingStatus: "LIVE",
      isOnline: false,
    };
    mockDocs["deliveryZones/zone-closer-offline"] = {
      zoneId: "zone-closer-offline",
      merchantId: "branch-closer-offline",
      name: "Closer Offline",
      city: "Begusarai",
      isActive: true,
      priority: 500,
      geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 8 },
      serviceablePincodes: ["851101"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    mockDocs["merchants/branch-online-higher-prio"] = { onboardingStatus: "LIVE", isFrozen: false };
    mockDocs["storefronts/branch-online-higher-prio"] = {
      name: "Online Higher Prio",
      slug: "online-higher-prio",
      city: "Begusarai",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["deliveryZones/zone-online-higher-prio"] = {
      zoneId: "zone-online-higher-prio",
      merchantId: "branch-online-higher-prio",
      name: "Online Higher Prio Zone",
      city: "Begusarai",
      isActive: true,
      priority: 250,
      geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 8 },
      serviceablePincodes: ["851101"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    const res = await resolvePOST(
      makeResolveReq({ source: "gps", lat: 25.4182, lng: 86.1272, pincode: "851101" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("serviceable");
    // Online beats closer/higher-priority offline; equal distance -> priority 250 beats priority 100
    expect(json.branch.merchantId).toBe("branch-online-higher-prio");
    expect(json.branch.zoneId).toBe("zone-online-higher-prio");
  });

  it("caches active zone snapshot for 30s and refreshes immediately after invalidateZoneCache()", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));

    await resolvePOST(makeResolveReq({ source: "pincode", pincode: "851101" }));
    expect(firestoreReadCounts.deliveryZones).toBe(1);

    // Within 30s TTL -> zero additional Firestore reads
    vi.advanceTimersByTime(ZONE_CACHE_TTL_MS - 1_000);
    await resolvePOST(makeResolveReq({ source: "pincode", pincode: "800001" }));
    expect(firestoreReadCounts.deliveryZones).toBe(1);

    // Manual invalidation after admin write -> immediate fresh read
    invalidateZoneCache();
    await resolvePOST(makeResolveReq({ source: "pincode", pincode: "800001" }));
    expect(firestoreReadCounts.deliveryZones).toBe(2);

    // Past 30s TTL -> expires and reloads automatically
    vi.advanceTimersByTime(ZONE_CACHE_TTL_MS + 1_000);
    await resolvePOST(makeResolveReq({ source: "pincode", pincode: "851101" }));
    expect(firestoreReadCounts.deliveryZones).toBe(3);
  });
});
