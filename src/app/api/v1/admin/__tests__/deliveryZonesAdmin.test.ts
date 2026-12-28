import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { AuthError } from "@/lib/api/verifyAuth";

const mockRequireSuperAdmin = vi.fn();
const mockWriteAuditLog = vi.fn();

type MockDocData = Record<string, unknown>;
let mockCollections: Record<string, Record<string, MockDocData | undefined>> = {};

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

function cloneDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function makeQuery(colName: string, filters: Array<[string, unknown]>, limitCount?: number) {
  return {
    where: (f: string, _op: string, v: unknown) => makeQuery(colName, [...filters, [f, v]], limitCount),
    limit: (n: number) => makeQuery(colName, filters, n),
    get: async () => {
      const map = mockCollections[colName] ?? {};
      let entries = Object.entries(map).filter(
        ([, d]) => d && filters.every(([f, v]) => d[f] === v)
      );
      if (typeof limitCount === "number") entries = entries.slice(0, limitCount);
      const docs = entries.map(([id, d]) => ({
        id,
        ref: { __col: colName, id },
        data: () => cloneDeep(d!),
      }));
      return { empty: docs.length === 0, docs };
    },
  };
}

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => ({ seconds: Math.floor(Date.now() / 1000) }),
  },
  getFirestore: () => ({
    collection: (colName: string) => ({
      doc: (docId: string) => ({
        __col: colName,
        id: docId,
        get: async () => {
          const d = mockCollections[colName]?.[docId];
          return { exists: Boolean(d), id: docId, data: () => (d ? cloneDeep(d) : undefined) };
        },
      }),
      where: (f: string, _op: string, v: unknown) => makeQuery(colName, [[f, v]]),
      limit: (n: number) => makeQuery(colName, [], n),
    }),
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (ref: { __col: string; id: string }) => {
          const d = mockCollections[ref.__col]?.[ref.id];
          return { exists: Boolean(d), id: ref.id, data: () => (d ? cloneDeep(d) : undefined) };
        },
        set: (
          ref: { __col: string; id: string },
          data: Record<string, unknown>,
          options?: { merge?: boolean }
        ) => {
          staged.push(() => {
            mockCollections[ref.__col] ??= {};
            const existing = mockCollections[ref.__col][ref.id];
            mockCollections[ref.__col][ref.id] =
              options?.merge && existing
                ? { ...existing, ...cloneDeep(data) }
                : cloneDeep(data);
          });
        },
        update: (ref: { __col: string; id: string }, data: Record<string, unknown>) => {
          staged.push(() => {
            mockCollections[ref.__col] ??= {};
            const existing = mockCollections[ref.__col][ref.id];
            if (existing) {
              mockCollections[ref.__col][ref.id] = { ...existing, ...cloneDeep(data) };
            }
          });
        },
        delete: (ref: { __col: string; id: string }) => {
          staged.push(() => {
            if (mockCollections[ref.__col]) {
              delete mockCollections[ref.__col][ref.id];
            }
          });
        },
      };
      const result = await callback(tx);
      for (const fn of staged) fn();
      return result;
    },
  }),
}));

import { GET, POST } from "../delivery-zones/route";

function makeReq(method: "GET" | "POST", url: string, body?: Record<string, unknown>) {
  return new NextRequest(url, {
    method,
    headers: {
      Authorization: "Bearer super-admin-token",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Super Admin /api/v1/admin/delivery-zones API (Batch 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSuperAdmin.mockResolvedValue({
      uid: "super-admin-1",
      isSuperAdmin: true,
    });
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockCollections = {
      merchants: {
        "m-live-geo": {
          onboardingStatus: "LIVE",
          geoFence: { lat: 25.5941, lng: 85.1376, radiusKm: 8 },
        },
        "m-live-billing-only": {
          onboardingStatus: "LIVE",
          billing: { pincode: "851101", city: "Begusarai" },
        },
        "m-draft-geo": {
          onboardingStatus: "DRAFT",
          geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 5 },
        },
      },
      storefronts: {
        "m-live-geo": { name: "Gangaram Patna", city: "Patna", slug: "patna", isOnline: true },
        "m-live-billing-only": {
          name: "Gangaram Begusarai",
          city: "Begusarai",
          slug: "begusarai",
          isOnline: true,
        },
        "m-draft-geo": { name: "Gangaram Draft", city: "Begusarai", slug: "draft", isOnline: false },
      },
      deliveryZones: {},
    };
  });

  it("denies non-super-admin callers (hotel_admin, merchant_staff, customer) with 403", async () => {
    mockRequireSuperAdmin.mockRejectedValueOnce(
      new AuthError("Forbidden: super_admin access required", 403)
    );
    const getRes = await GET(makeReq("GET", "http://localhost/api/v1/admin/delivery-zones"));
    expect(getRes.status).toBe(403);

    mockRequireSuperAdmin.mockRejectedValueOnce(
      new AuthError("Forbidden: super_admin access required", 403)
    );
    const postRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "upsert_zone",
        zone: {
          zoneId: "patna-central",
          merchantId: "m-live-geo",
          name: "Patna Central",
          city: "Patna",
          isActive: true,
          serviceablePincodes: ["800001"],
        },
      })
    );
    expect(postRes.status).toBe(403);
  });

  it("GET lists zones and surfaces LIVE branches missing active coverage without counting billing.pincode", async () => {
    const res = await GET(makeReq("GET", "http://localhost/api/v1/admin/delivery-zones"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.zones).toEqual([]);
    expect(json.branches).toHaveLength(3);

    const billingOnly = json.branches.find(
      (b: { merchantId: string }) => b.merchantId === "m-live-billing-only"
    );
    expect(billingOnly.requiresConfiguration).toBe(true);
    expect(billingOnly.hasLegacyGeoFence).toBe(false);
    expect(billingOnly.hasDesignatedLegacyPincodes).toBe(false);
  });

  it("upsert_zone validates inputs, rejects missing merchant & ownership conflict, creates/updates with audit log", async () => {
    // Reject non-existent merchant
    const missingRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "upsert_zone",
        zone: {
          zoneId: "ghost-zone",
          merchantId: "m-does-not-exist",
          name: "Ghost",
          city: "Patna",
          isActive: true,
          serviceablePincodes: ["800001"],
        },
      })
    );
    expect(missingRes.status).toBe(404);

    // Reject active zone with empty coverage
    const emptyActiveRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "upsert_zone",
        zone: {
          zoneId: "empty-active",
          merchantId: "m-live-geo",
          name: "Empty",
          city: "Patna",
          isActive: true,
          serviceablePincodes: [],
          geoFence: null,
        },
      })
    );
    expect(emptyActiveRes.status).toBe(400);

    // Create valid zone
    const createRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "upsert_zone",
        zone: {
          zoneId: "patna-central",
          merchantId: "m-live-geo",
          name: "Patna Central",
          city: "Patna",
          isActive: true,
          priority: 120,
          serviceablePincodes: ["800001", "800001"],
          geoFence: { lat: 25.5941, lng: 85.1376, radiusKm: 8 },
        },
      })
    );
    expect(createRes.status).toBe(200);
    const createdJson = await createRes.json();
    expect(createdJson.created).toBe(true);
    expect(mockCollections.deliveryZones["patna-central"]?.serviceablePincodes).toEqual(["800001"]);
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);

    // Reject cross-merchant hijack of same zoneId
    const conflictRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "upsert_zone",
        zone: {
          zoneId: "patna-central",
          merchantId: "m-live-billing-only",
          name: "Hijack",
          city: "Begusarai",
          isActive: true,
          serviceablePincodes: ["851101"],
        },
      })
    );
    expect(conflictRes.status).toBe(409);
  });

  it("toggle_active blocks activating an unconfigured zone and delete_zone removes zone with audit", async () => {
    mockCollections.deliveryZones["unconfigured-zone"] = {
      zoneId: "unconfigured-zone",
      merchantId: "m-live-billing-only",
      name: "Unconfigured",
      city: "Begusarai",
      isActive: false,
      priority: 100,
      geoFence: null,
      serviceablePincodes: [],
      configurationStatus: "NEEDS_CONFIGURATION",
      source: "legacy_migration",
    };

    const failActivate = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "toggle_active",
        zoneId: "unconfigured-zone",
        isActive: true,
      })
    );
    expect(failActivate.status).toBe(400);

    const delRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "delete_zone",
        zoneId: "unconfigured-zone",
      })
    );
    expect(delRes.status).toBe(200);
    expect(mockCollections.deliveryZones["unconfigured-zone"]).toBeUndefined();
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
  });

  it("import_legacy_geofences supports dryRun, applies idempotently, and never activates billing.pincode-only LIVE branches", async () => {
    // 1. Dry run creates 0 docs
    const dryRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "import_legacy_geofences",
        dryRun: true,
      })
    );
    expect(dryRes.status).toBe(200);
    const dryJson = await dryRes.json();
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.summary.createdCount).toBe(0);
    expect(dryJson.summary.migratedActive).toBe(1);
    expect(dryJson.summary.migratedInactiveNonLive).toBe(1);
    expect(dryJson.summary.needsConfiguration).toBe(1);
    expect(Object.keys(mockCollections.deliveryZones)).toHaveLength(0);
    expect(mockWriteAuditLog).not.toHaveBeenCalled();

    // 2. Apply creates all 3 zones safely
    const applyRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "import_legacy_geofences",
        dryRun: false,
      })
    );
    expect(applyRes.status).toBe(200);
    const applyJson = await applyRes.json();
    expect(applyJson.summary.createdCount).toBe(3);

    expect(mockCollections.deliveryZones["m-live-geo-default"]?.isActive).toBe(true);
    expect(mockCollections.deliveryZones["m-live-billing-only-default"]?.isActive).toBe(false);
    expect(mockCollections.deliveryZones["m-live-billing-only-default"]?.serviceablePincodes).toEqual([]);
    expect(
      mockCollections.deliveryZones["m-live-billing-only-default"]?.configurationStatus
    ).toBe("NEEDS_CONFIGURATION");
    expect(mockCollections.deliveryZones["m-draft-geo-default"]?.isActive).toBe(false);
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);

    // 3. Re-running apply is strictly idempotent (0 created, all skipped)
    const rerunRes = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "import_legacy_geofences",
        dryRun: false,
      })
    );
    expect(rerunRes.status).toBe(200);
    const rerunJson = await rerunRes.json();
    expect(rerunJson.summary.createdCount).toBe(0);
    expect(rerunJson.summary.skippedExisting).toBe(3);
  });

  it("F-014: sets Cache-Control: private, no-store on GET and POST across 401, 403, 400, and 200 responses", async () => {
    // 401 Unauthenticated GET & POST
    mockRequireSuperAdmin.mockRejectedValueOnce(new AuthError("Missing Authorization", 401));
    const get401 = await GET(makeReq("GET", "http://localhost/api/v1/admin/delivery-zones"));
    expect(get401.status).toBe(401);
    expect(get401.headers.get("cache-control")).toBe("private, no-store");

    mockRequireSuperAdmin.mockRejectedValueOnce(new AuthError("Missing Authorization", 401));
    const post401 = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", { action: "delete_zone" })
    );
    expect(post401.status).toBe(401);
    expect(post401.headers.get("cache-control")).toBe("private, no-store");

    // 403 Forbidden GET
    mockRequireSuperAdmin.mockRejectedValueOnce(new AuthError("Forbidden", 403));
    const get403 = await GET(makeReq("GET", "http://localhost/api/v1/admin/delivery-zones"));
    expect(get403.status).toBe(403);
    expect(get403.headers.get("cache-control")).toBe("private, no-store");

    // 400 Validation error GET & POST
    const get400 = await GET(
      makeReq("GET", "http://localhost/api/v1/admin/delivery-zones?merchantId=bad/id")
    );
    expect(get400.status).toBe(400);
    expect(get400.headers.get("cache-control")).toBe("private, no-store");

    const post400 = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", { action: "invalid_action" })
    );
    expect(post400.status).toBe(400);
    expect(post400.headers.get("cache-control")).toBe("private, no-store");

    // 200 Authorized GET & POST
    const get200 = await GET(makeReq("GET", "http://localhost/api/v1/admin/delivery-zones"));
    expect(get200.status).toBe(200);
    expect(get200.headers.get("cache-control")).toBe("private, no-store");

    const post200 = await POST(
      makeReq("POST", "http://localhost/api/v1/admin/delivery-zones", {
        action: "import_legacy_geofences",
        dryRun: true,
      })
    );
    expect(post200.status).toBe(200);
    expect(post200.headers.get("cache-control")).toBe("private, no-store");
  });
});
