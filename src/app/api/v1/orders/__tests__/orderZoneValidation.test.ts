import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockCreateNotification = vi.fn();
const mockCheckRateLimit = vi.fn();

type MockDocData = Record<string, unknown>;
let mockDocs: Record<string, MockDocData | undefined> = {};
let autoDocSeq = 0;
let txZoneQueries: Array<{ colPath: string; filters: Array<[string, unknown]> }> = [];

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function makeDocRef(fullPath: string) {
  const parts = fullPath.split("/");
  const id = parts[parts.length - 1];
  return {
    __path: fullPath,
    id,
    collection: (subCol: string) => makeCollectionRef(`${fullPath}/${subCol}`),
    get: async () => {
      const data = mockDocs[fullPath];
      return {
        exists: Boolean(data),
        id,
        data: () => (data ? cloneDeep(data) : undefined),
      };
    },
  };
}

function makeQueryRef(colPath: string, filters: Array<[string, unknown]>) {
  return {
    __colPath: colPath,
    __filters: filters,
    where: (field: string, _op: string, value: unknown) =>
      makeQueryRef(colPath, [...filters, [field, value]]),
    limit: () => makeQueryRef(colPath, filters),
    get: async () => {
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
      return { empty: matched.length === 0, docs: matched };
    },
  };
}

function makeCollectionRef(colPath: string) {
  return {
    doc: (docId?: string) => makeDocRef(`${colPath}/${docId ?? `ord_${++autoDocSeq}`}`),
    where: (field: string, _op: string, value: unknown) =>
      makeQueryRef(colPath, [[field, value]]),
  };
}

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("@/lib/security/rateLimiter", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  Timestamp: {
    now: () => ({
      _seconds: 1_766_571_000,
      _nanoseconds: 0,
      toMillis: () => 1_766_571_000_000,
    }),
    fromMillis: (ms: number) => ({
      _seconds: Math.floor(ms / 1000),
      _nanoseconds: 0,
      toMillis: () => ms,
    }),
  },
  getFirestore: () => ({
    collection: (colPath: string) => makeCollectionRef(colPath),
    doc: (fullPath: string) => makeDocRef(fullPath),
    runTransaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (target: {
          __path?: string;
          __colPath?: string;
          __filters?: Array<[string, unknown]>;
          get: () => Promise<unknown>;
        }) => {
          if (target.__colPath === "deliveryZones") {
            txZoneQueries.push({
              colPath: target.__colPath,
              filters: target.__filters ?? [],
            });
          }
          return target.get();
        },
        create: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockDocs[ref.__path] = cloneDeep(payload);
          });
        },
        set: (
          ref: { __path: string },
          payload: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) => {
          staged.push(() => {
            if (opts?.merge && mockDocs[ref.__path]) {
              mockDocs[ref.__path] = { ...mockDocs[ref.__path], ...cloneDeep(payload) };
            } else {
              mockDocs[ref.__path] = cloneDeep(payload);
            }
          });
        },
      };
      const result = await cb(tx);
      for (const apply of staged) apply();
      return result;
    },
  }),
}));

import { POST as createOrderPOST } from "../route";
import {
  resolveBranchFromZones,
  verifyDeliveryAddressForMerchantZones,
  type ResolvableBranchMetadata,
} from "@/lib/location/zoneResolver";
import type { DeliveryZoneRecord } from "@/lib/location/types";

function makeOrderReq(body: unknown, idempotencyKey: string) {
  return new NextRequest("http://localhost/api/v1/orders", {
    method: "POST",
    headers: {
      Authorization: "Bearer test-token",
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}

describe("Batch 2 — POST /api/v1/orders Narrow D2 Delivery-Zone Validation Guard", () => {
  beforeEach(() => {
    mockDocs = {};
    autoDocSeq = 0;
    txZoneQueries = [];
    vi.clearAllMocks();
    mockVerifyAuth.mockResolvedValue({
      uid: "cust-1",
      phoneNumber: "+919800112233",
      displayName: "Asha Devi",
      isSuperAdmin: false,
      isHotelAdmin: false,
      isMerchantStaff: false,
      isRider: false,
    });
    mockCheckRateLimit.mockResolvedValue({ allowed: true });
    mockCreateNotification.mockResolvedValue(undefined);

    mockDocs["users/cust-1"] = { name: "Asha Devi", phone: "+919800112233" };

    // Branch A: Hybrid zone (GeoFence + serviceablePincodes)
    mockDocs["merchants/branch-a"] = {
      onboardingStatus: "LIVE",
      isFrozen: false,
      minimumProfitFloor: 10,
    };
    mockDocs["storefronts/branch-a"] = {
      name: "Gangaram Branch A",
      slug: "branch-a",
      city: "Begusarai",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["merchants/branch-a/menus/item-1"] = {
      name: "Fresh Milk 1L",
      ourPrice: 100,
      baseCost: 60,
      hotelProfit: 40,
      isAvailable: true,
      category: "Dairy",
    };
    mockDocs["deliveryZones/zone-a-hybrid"] = {
      zoneId: "zone-a-hybrid",
      merchantId: "branch-a",
      name: "Branch A Hybrid",
      city: "Begusarai",
      isActive: true,
      priority: 100,
      geoFence: { lat: 25.4182, lng: 86.1272, radiusKm: 8 },
      serviceablePincodes: ["851101"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    // Branch B: Pincode-only zone
    mockDocs["merchants/branch-b"] = { onboardingStatus: "LIVE", isFrozen: false };
    mockDocs["storefronts/branch-b"] = {
      name: "Gangaram Branch B",
      slug: "branch-b",
      city: "Patna",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["merchants/branch-b/menus/item-1"] = {
      name: "Paneer 500g",
      ourPrice: 200,
      baseCost: 120,
      hotelProfit: 80,
      isAvailable: true,
      category: "Dairy",
    };
    mockDocs["deliveryZones/zone-b-pin"] = {
      zoneId: "zone-b-pin",
      merchantId: "branch-b",
      name: "Branch B Pincode Only",
      city: "Patna",
      isActive: true,
      priority: 100,
      geoFence: null,
      serviceablePincodes: ["800001"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    // Branch C: GeoFence-only zone
    mockDocs["merchants/branch-c"] = { onboardingStatus: "LIVE", isFrozen: false };
    mockDocs["storefronts/branch-c"] = {
      name: "Gangaram Branch C",
      slug: "branch-c",
      city: "Gaya",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["merchants/branch-c/menus/item-1"] = {
      name: "Dahi 1kg",
      ourPrice: 120,
      baseCost: 70,
      hotelProfit: 50,
      isAvailable: true,
      category: "Dairy",
    };
    mockDocs["deliveryZones/zone-c-geo"] = {
      zoneId: "zone-c-geo",
      merchantId: "branch-c",
      name: "Branch C Geo Only",
      city: "Gaya",
      isActive: true,
      priority: 100,
      geoFence: { lat: 24.7914, lng: 85.0002, radiusKm: 5 },
      serviceablePincodes: [],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };

    // Branch D: Unconfigured LIVE branch (zero active zones)
    mockDocs["merchants/branch-unconfigured"] = { onboardingStatus: "LIVE", isFrozen: false };
    mockDocs["storefronts/branch-unconfigured"] = {
      name: "Gangaram Unconfigured",
      slug: "unconfigured",
      city: "Patna",
      onboardingStatus: "LIVE",
      isOnline: true,
    };
    mockDocs["merchants/branch-unconfigured/menus/item-1"] = {
      name: "Ghee 500ml",
      ourPrice: 350,
      baseCost: 250,
      hotelProfit: 100,
      isAvailable: true,
      category: "Dairy",
    };
    // Only an INACTIVE zone exists for branch-unconfigured -> must fail closed
    mockDocs["deliveryZones/zone-unconfigured-inactive"] = {
      zoneId: "zone-unconfigured-inactive",
      merchantId: "branch-unconfigured",
      name: "Inactive Zone",
      city: "Patna",
      isActive: false,
      priority: 100,
      geoFence: null,
      serviceablePincodes: ["800001"],
      configurationStatus: "CONFIGURED",
      source: "admin",
    };
  });

  it("passes hybrid matching PIN + inside GeoFence and executes transactional deliveryZones read", async () => {
    const res = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-a",
          items: [{ itemId: "item-1", qty: 2 }],
          deliveryAddress: {
            flat: "10A",
            street: "Main Road",
            city: "Begusarai",
            pincode: "851101",
            lat: 25.419,
            lng: 86.128,
          },
        },
        "d2-hybrid-valid-key-0001"
      )
    );
    expect(res.status).toBe(200);
    expect(txZoneQueries).toHaveLength(1);
    expect(txZoneQueries[0]).toEqual({
      colPath: "deliveryZones",
      filters: [
        ["merchantId", "branch-a"],
        ["isActive", true],
      ],
    });
  });

  it("rejects hybrid mismatching PIN even with spoofed inside-GeoFence coords and writes zero docs", async () => {
    const res = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-a",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: {
            flat: "10A",
            street: "Spoofed Street",
            city: "Patna",
            pincode: "800001", // Branch B's pincode, NOT in Branch A's zone
            lat: 25.4182, // Spoofed coordinates right on top of Branch A!
            lng: 86.1272,
          },
        },
        "d2-spoof-hybrid-key-0001"
      )
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe("ADDRESS_OUT_OF_DELIVERY_ZONE");
    expect(mockDocs["idempotencyKeys/cust-1_d2-spoof-hybrid-key-0001"]).toBeUndefined();
    expect(Object.keys(mockDocs).filter((k) => k.startsWith("orders/"))).toHaveLength(0);
  });

  it("passes hybrid matching PIN + outside GeoFence via approved pincode fallback", async () => {
    const res = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-a",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: {
            flat: "10A",
            street: "Outer Road",
            city: "Begusarai",
            pincode: "851101",
            lat: 28.6139,
            lng: 77.209,
          },
        },
        "d2-hybrid-fallback-0001"
      )
    );
    expect(res.status).toBe(200);
  });

  it("rejects malformed PIN and invalid optional coordinates with HTTP 400 before transaction", async () => {
    const badPin = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-a",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: { flat: "1", street: "St", city: "Begusarai", pincode: "000000" },
        },
        "d2-bad-pin-key-0001"
      )
    );
    expect(badPin.status).toBe(400);
    expect((await badPin.json()).code).toBe("INVALID_PINCODE");
    expect(txZoneQueries).toHaveLength(0);

    const badCoords = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-a",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: {
            flat: "1",
            street: "St",
            city: "Begusarai",
            pincode: "851101",
            lat: 999,
            lng: 86.12,
          },
        },
        "d2-bad-coords-key-0001"
      )
    );
    expect(badCoords.status).toBe(400);
    expect((await badCoords.json()).code).toBe("INVALID_COORDINATES");
    expect(txZoneQueries).toHaveLength(0);
  });

  it("enforces pincode-only match and rejects mismatching PIN", async () => {
    const okRes = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-b",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: { flat: "2", street: "Boring Rd", city: "Patna", pincode: "800001" },
        },
        "d2-pin-only-ok-0001"
      )
    );
    expect(okRes.status).toBe(200);

    const badRes = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-b",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: { flat: "2", street: "Other Rd", city: "Begusarai", pincode: "851101" },
        },
        "d2-pin-only-bad-0001"
      )
    );
    expect(badRes.status).toBe(400);
    expect((await badRes.json()).code).toBe("ADDRESS_OUT_OF_DELIVERY_ZONE");
  });

  it("enforces geofence-only valid coords and rejects missing or outside coords", async () => {
    const okRes = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-c",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: {
            flat: "3",
            street: "Station Rd",
            city: "Gaya",
            pincode: "823001",
            lat: 24.792,
            lng: 85.001,
          },
        },
        "d2-geo-only-ok-0001"
      )
    );
    expect(okRes.status).toBe(200);

    const missingCoords = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-c",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: { flat: "3", street: "Station Rd", city: "Gaya", pincode: "823001" },
        },
        "d2-geo-only-missing-0001"
      )
    );
    expect(missingCoords.status).toBe(400);
    expect((await missingCoords.json()).code).toBe("ADDRESS_OUT_OF_DELIVERY_ZONE");

    const outsideCoords = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-c",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: {
            flat: "3",
            street: "Far Rd",
            city: "Gaya",
            pincode: "823001",
            lat: 25.5,
            lng: 85.0,
          },
        },
        "d2-geo-only-outside-0001"
      )
    );
    expect(outsideCoords.status).toBe(400);
    expect((await outsideCoords.json()).code).toBe("ADDRESS_OUT_OF_DELIVERY_ZONE");
  });

  it("fails closed with 400 ZONE_NOT_CONFIGURED when branch has zero active zones", async () => {
    const res = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-unconfigured",
          items: [{ itemId: "item-1", qty: 1 }],
          deliveryAddress: { flat: "4", street: "Main Rd", city: "Patna", pincode: "800001" },
        },
        "d2-unconfigured-key-0001"
      )
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe("ZONE_NOT_CONFIGURED");
    expect(Object.keys(mockDocs).filter((k) => k.startsWith("orders/"))).toHaveLength(0);
  });

  it("maintains 100% resolver-vs-D2 parity across equivalent complete address inputs", async () => {
    const scenarios: Array<{
      label: string;
      merchantId: string;
      zone: DeliveryZoneRecord;
      address: { flat: string; street: string; city: string; pincode: string; lat?: number; lng?: number };
      expectedAccepted: boolean;
    }> = [
      {
        label: "hybrid inside + matching pin",
        merchantId: "branch-a",
        zone: mockDocs["deliveryZones/zone-a-hybrid"] as unknown as DeliveryZoneRecord,
        address: { flat: "1", street: "A", city: "Begusarai", pincode: "851101", lat: 25.419, lng: 86.128 },
        expectedAccepted: true,
      },
      {
        label: "hybrid inside + mismatching pin",
        merchantId: "branch-a",
        zone: mockDocs["deliveryZones/zone-a-hybrid"] as unknown as DeliveryZoneRecord,
        address: { flat: "1", street: "A", city: "Begusarai", pincode: "800001", lat: 25.419, lng: 86.128 },
        expectedAccepted: false,
      },
      {
        label: "hybrid outside + matching pin",
        merchantId: "branch-a",
        zone: mockDocs["deliveryZones/zone-a-hybrid"] as unknown as DeliveryZoneRecord,
        address: { flat: "1", street: "A", city: "Begusarai", pincode: "851101", lat: 28.61, lng: 77.2 },
        expectedAccepted: true,
      },
      {
        label: "pincode-only match",
        merchantId: "branch-b",
        zone: mockDocs["deliveryZones/zone-b-pin"] as unknown as DeliveryZoneRecord,
        address: { flat: "1", street: "B", city: "Patna", pincode: "800001" },
        expectedAccepted: true,
      },
      {
        label: "pincode-only mismatch",
        merchantId: "branch-b",
        zone: mockDocs["deliveryZones/zone-b-pin"] as unknown as DeliveryZoneRecord,
        address: { flat: "1", street: "B", city: "Patna", pincode: "851101" },
        expectedAccepted: false,
      },
      {
        label: "geofence-only valid coords",
        merchantId: "branch-c",
        zone: mockDocs["deliveryZones/zone-c-geo"] as unknown as DeliveryZoneRecord,
        address: { flat: "1", street: "C", city: "Gaya", pincode: "823001", lat: 24.792, lng: 85.001 },
        expectedAccepted: true,
      },
      {
        label: "geofence-only missing coords",
        merchantId: "branch-c",
        zone: mockDocs["deliveryZones/zone-c-geo"] as unknown as DeliveryZoneRecord,
        address: { flat: "1", street: "C", city: "Gaya", pincode: "823001" },
        expectedAccepted: false,
      },
    ];

    for (let i = 0; i < scenarios.length; i++) {
      const s = scenarios[i];
      const branchesByMerchantId = new Map<string, ResolvableBranchMetadata>([
        [
          s.merchantId,
          {
            merchantId: s.merchantId,
            branchName: s.merchantId,
            slug: s.merchantId,
            city: s.address.city,
            isOnline: true,
            merchantOnboardingStatus: "LIVE",
            storefrontOnboardingStatus: "LIVE",
          },
        ],
      ]);

      const resolved = resolveBranchFromZones({
        zones: [s.zone],
        branchesByMerchantId,
        input: { pincode: s.address.pincode, lat: s.address.lat, lng: s.address.lng },
      });
      const verified = verifyDeliveryAddressForMerchantZones({
        merchantZones: [s.zone],
        deliveryAddress: s.address,
      });
      const apiRes = await createOrderPOST(
        makeOrderReq(
          {
            merchantId: s.merchantId,
            items: [{ itemId: "item-1", qty: 1 }],
            deliveryAddress: s.address,
          },
          `d2-parity-case-key-000${i}`
        )
      );

      expect(resolved.serviceable, s.label).toBe(s.expectedAccepted);
      expect(verified.serviceable, s.label).toBe(s.expectedAccepted);
      expect(apiRes.status === 200, s.label).toBe(s.expectedAccepted);
    }
  });

  it("regression: preserves exact order totals, splits, coupon discount, and idempotency for valid orders", async () => {
    mockDocs["coupons/SAVE10"] = {
      isActive: true,
      discountPercent: 10,
      usesCount: 0,
      maxUsesTotal: 100,
      maxUsesPerUser: 5,
      merchantId: "branch-a",
      scope: "global",
    };

    const payload = {
      merchantId: "branch-a",
      items: [{ itemId: "item-1", qty: 3 }], // 3 * 100 = 300
      couponCode: "SAVE10", // 10% -> discount 30, netSubTotal 270
      deliveryAddress: {
        flat: "12B",
        street: "Station Road",
        city: "Begusarai",
        pincode: "851101",
      },
    };

    const r1 = await createOrderPOST(makeOrderReq(payload, "d2-regression-idem-0001"));
    expect(r1.status).toBe(200);
    const j1 = await r1.json();

    // Exact unchanged financial math:
    // subTotal = 300, discountAmount = floor(300 * 0.1) = 30, netSubTotal = 270
    // deliveryFee = 30, hotelShare = round(270 * 0.7) = 189, riderShare = 30, grandTotal = 300
    expect(j1.subTotal).toBe(300);
    expect(j1.deliveryFee).toBe(30);
    expect(j1.hotelShare).toBe(189);
    expect(j1.riderShare).toBe(30);
    expect(j1.grandTotal).toBe(300);

    // Identical idempotency replay returns exact same result without creating a second order
    const rReplay = await createOrderPOST(makeOrderReq(payload, "d2-regression-idem-0001"));
    expect(rReplay.status).toBe(200);
    const jReplay = await rReplay.json();
    expect(jReplay).toEqual(j1);
    expect(Object.keys(mockDocs).filter((k) => k.startsWith("orders/") && !k.includes("/private/"))).toHaveLength(1);

    // Same idempotency key with different payload returns 409 conflict
    const rConflict = await createOrderPOST(
      makeOrderReq({ ...payload, items: [{ itemId: "item-1", qty: 4 }] }, "d2-regression-idem-0001")
    );
    expect(rConflict.status).toBe(409);
  });

  it("Part 2B (AUD-17a + TWP-004): strips unknown/nested deliveryAddress keys to strict 7-key allowlist and stamps docType + ttlAt on pre-seeded partnerShare", async () => {
    const res = await createOrderPOST(
      makeOrderReq(
        {
          merchantId: "branch-a",
          items: [{ itemId: "item-1", qty: 1 }],
          surpriseNote: "Enjoy your paneer! ❤️",
          deliveryAddress: {
            flat: "  12B  ",
            street: " Station Road ",
            city: " Begusarai ",
            pincode: "851101",
            landmark: " Near Clock Tower ",
            lat: 25.419,
            lng: 86.128,
            // Unknown / nested spoofed properties MUST be stripped
            injectedRole: "super_admin",
            nestedBomb: { huge: [1, 2, 3] },
            discountOverride: 100,
          },
        },
        "part2b-allowlist-idem-0001"
      )
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    const orderId = json.orderId as string;

    const savedOrder = mockDocs[`orders/${orderId}`] as Record<string, unknown>;
    expect(savedOrder).toBeDefined();
    expect(savedOrder.deliveryAddress).toEqual({
      flat: "12B",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
      landmark: "Near Clock Tower",
      lat: 25.419,
      lng: 86.128,
    });
    expect("injectedRole" in (savedOrder.deliveryAddress as Record<string, unknown>)).toBe(false);
    expect("nestedBomb" in (savedOrder.deliveryAddress as Record<string, unknown>)).toBe(false);
    expect("discountOverride" in (savedOrder.deliveryAddress as Record<string, unknown>)).toBe(false);

    const savedPartnerShare = mockDocs[`orders/${orderId}/private/partnerShare`] as Record<
      string,
      unknown
    >;
    expect(savedPartnerShare).toBeDefined();
    expect(savedPartnerShare.docType).toBe("partnerShare");
    expect(savedPartnerShare.ttlAt).toBeDefined();
    expect(savedPartnerShare.surpriseNote).toBe("Enjoy your paneer! ❤️");
  });
});
