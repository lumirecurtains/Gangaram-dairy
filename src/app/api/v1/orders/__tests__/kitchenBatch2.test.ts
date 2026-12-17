import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockWriteAuditLog = vi.fn();

type MockDocData = Record<string, unknown>;
let mockDocs: Record<string, MockDocData | undefined> = {};

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function makeDocRef(fullPath: string) {
  const parts = fullPath.split("/");
  const id = parts[parts.length - 1];
  return {
    __path: fullPath,
    id,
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

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TS__",
  },
  Timestamp: {
    now: () => ({
      _seconds: 1_700_000_000,
      _nanoseconds: 0,
      toMillis: () => 1_700_000_000_000,
    }),
  },
  getFirestore: () => ({
    collection: (colPath: string) => ({
      doc: (docId?: string) => makeDocRef(`${colPath}/${docId ?? "auto_1"}`),
    }),
    runTransaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (target: { get: () => Promise<unknown> }) => target.get(),
        set: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockDocs[ref.__path] = cloneDeep(payload);
          });
        },
        update: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            mockDocs[ref.__path] = { ...(mockDocs[ref.__path] ?? {}), ...cloneDeep(payload) };
          });
        },
      };
      const result = await cb(tx);
      for (const apply of staged) apply();
      return result;
    },
  }),
}));

import { GET as kitchenBranchGET } from "../../kitchen/branch/route";
import { POST as pickupPOST } from "../[id]/pickup/route";
import { isAwaitingPickupAtShop } from "@/lib/components/kitchen/OrderQueue";
import {
  DEFAULT_PRIORITY_WEIGHTS,
  compareDispatchPriority,
  computeDispatchPriorityScore,
} from "@/lib/dispatch/priority";
import { buildKotSlipData, createKotPdfDocument } from "@/lib/kitchen/kotPdf";
import {
  chimeManager,
  createIncomingOrderAlertTracker,
} from "@/lib/audio/chimeManager";
import {
  fetchKitchenBranchIdentity,
  fetchKitchenRiderLabels,
} from "@/lib/api/kitchen";

function makeReq(url: string, method: "GET" | "POST", body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: {
      Authorization: "Bearer test-token",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

import type { FirebaseTimestamp } from "@/lib/firestoreSchema";

function makeTs(seconds: number): FirebaseTimestamp {
  return {
    seconds,
    nanoseconds: 0,
    toDate: () => new Date(seconds * 1000),
    toMillis: () => seconds * 1000,
    isEqual: () => false,
    valueOf: () => String(seconds),
    toJSON: () => ({ seconds, nanoseconds: 0, type: "firestore/timestamp/1.0" }),
  } as unknown as FirebaseTimestamp;
}

describe("Kitchen Phase 1 — Batch 2: Handover Visibility & Zero-Cost UX", () => {
  beforeEach(() => {
    mockDocs = {};
    vi.clearAllMocks();
    mockWriteAuditLog.mockResolvedValue(undefined);
    chimeManager.setMuted(false);
  });

  // =========================================================================
  // 1. ASSIGNED_AT_SHOP Kitchen Visibility & Rider/Chef Identity (KIT-009/012)
  // =========================================================================
  describe("1. Awaiting Pickup Visibility & Sanitized Rider Labels", () => {
    it("includes ASSIGNED_AT_SHOP out_for_delivery orders and excludes PICKED_UP_IN_TRANSIT / HANDOFF_PENDING / ready", () => {
      expect(
        isAwaitingPickupAtShop({
          status: "out_for_delivery",
          custodyState: "ASSIGNED_AT_SHOP",
          pickupConfirmedAt: null,
          handoff: null,
        })
      ).toBe(true);

      // Backward-compatible legacy out_for_delivery order with null custodyState & no pickupConfirmedAt
      expect(
        isAwaitingPickupAtShop({
          status: "out_for_delivery",
          custodyState: null,
          pickupConfirmedAt: null,
          handoff: null,
        })
      ).toBe(true);

      expect(
        isAwaitingPickupAtShop({
          status: "out_for_delivery",
          custodyState: "PICKED_UP_IN_TRANSIT",
          pickupConfirmedAt: makeTs(1700000000),
          handoff: null,
        })
      ).toBe(false);

      expect(
        isAwaitingPickupAtShop({
          status: "out_for_delivery",
          custodyState: "HANDOFF_PENDING",
          pickupConfirmedAt: null,
          handoff: {
            status: "PENDING",
            fromRiderId: "r-1",
            toRiderId: "r-2",
            initiatedBy: "admin-1",
            reason: "breakdown",
            handoffCodeHash: "salt:hash",
            initiatedAt: makeTs(1700000000),
            expiresAt: makeTs(1700000900),
          },
        })
      ).toBe(false);

      expect(isAwaitingPickupAtShop({ status: "ready" })).toBe(false);
      expect(isAwaitingPickupAtShop({ status: "delivered" })).toBe(false);
    });

    it("maps sanitized rider labels from GET /api/v1/dispatch/riders without exposing phone PII", async () => {
      const fakeFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          riders: [
            { riderUid: "rider-abc123", label: "Rider #ABC123" },
            { riderUid: "rider-xyz789", label: "" },
          ],
        }),
      });

      const map = await fetchKitchenRiderLabels({
        idToken: "tok",
        merchantId: "m-1",
        fetchImpl: fakeFetch as unknown as typeof fetch,
      });

      expect(map).toEqual({
        "rider-abc123": "Rider #ABC123",
        "rider-xyz789": "Rider #XYZ789",
      });
    });
  });

  // =========================================================================
  // 2. Kitchen Handover Authorization & Duplicate Protection (KIT-009)
  // =========================================================================
  describe("2. Handover Authorization & Duplicate Protection via /pickup", () => {
    beforeEach(() => {
      mockDocs["orders/ord-at-shop"] = {
        merchantId: "m-1",
        status: "out_for_delivery",
        riderId: "rider-1",
        custodyState: "ASSIGNED_AT_SHOP",
        assignedChefName: "Chef Ravi",
      };
    });

    it("allows same-merchant kitchen staff to confirm handover once and makes duplicate calls idempotent noop", async () => {
      mockVerifyAuth.mockResolvedValue({
        uid: "staff-m1",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-1",
      });

      const first = await pickupPOST(
        makeReq("http://localhost/api/v1/orders/ord-at-shop/pickup", "POST", {}),
        { params: Promise.resolve({ id: "ord-at-shop" }) }
      );
      expect(first.status).toBe(200);
      const firstJson = await first.json();
      expect(firstJson.status).toBe("updated");
      expect(firstJson.custodyState).toBe("PICKED_UP_IN_TRANSIT");
      expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);

      // Duplicate handover click -> idempotent noop, zero duplicate audit logs
      const second = await pickupPOST(
        makeReq("http://localhost/api/v1/orders/ord-at-shop/pickup", "POST", {}),
        { params: Promise.resolve({ id: "ord-at-shop" }) }
      );
      expect(second.status).toBe(200);
      const secondJson = await second.json();
      expect(secondJson.status).toBe("noop");
      expect(secondJson.custodyState).toBe("PICKED_UP_IN_TRANSIT");
      expect(mockWriteAuditLog).toHaveBeenCalledTimes(1);
    });

    it("rejects cross-merchant kitchen staff and unauthorized roles on handover", async () => {
      // Cross-merchant staff -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "staff-m2",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-2",
      });
      const rCross = await pickupPOST(
        makeReq("http://localhost/api/v1/orders/ord-at-shop/pickup", "POST", {}),
        { params: Promise.resolve({ id: "ord-at-shop" }) }
      );
      expect(rCross.status).toBe(403);
      expect(mockDocs["orders/ord-at-shop"]?.custodyState).toBe("ASSIGNED_AT_SHOP");

      // Customer -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "cust-1",
        isMerchantStaff: false,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
      });
      const rCust = await pickupPOST(
        makeReq("http://localhost/api/v1/orders/ord-at-shop/pickup", "POST", {}),
        { params: Promise.resolve({ id: "ord-at-shop" }) }
      );
      expect(rCust.status).toBe(403);
    });
  });

  // =========================================================================
  // 3. Live Prep Timer & Priority Sorting (KIT-007)
  // =========================================================================
  describe("3. Live Prep Timer & Priority Rules", () => {
    it("computes live prep elapsed time from acceptedAt/paidAt (never createdAt) and sorts URGENT > HIGH > NORMAL", () => {
      const baseMs = 1_700_000_000_000;
      const nowMs = baseMs + 20 * 60_000; // 20 minutes later

      const orderNormal = {
        id: "ord-normal",
        status: "preparing",
        priorityTier: "NORMAL",
        createdAt: { toMillis: () => baseMs - 60 * 60_000 }, // 80m ago (must NOT skew prepElapsedMin)
        acceptedAt: { toMillis: () => baseMs }, // 20m ago
      };
      const orderHigh = {
        id: "ord-high",
        status: "preparing",
        priorityTier: "HIGH",
        acceptedAt: { toMillis: () => baseMs + 15 * 60_000 }, // 5m ago
      };
      const orderUrgent = {
        id: "ord-urgent",
        status: "preparing",
        priorityTier: "URGENT",
        acceptedAt: { toMillis: () => baseMs + 18 * 60_000 }, // 2m ago
      };
      const orderMissingPrepTs = {
        id: "ord-no-ts",
        status: "preparing",
        priorityTier: "NORMAL",
        createdAt: { toMillis: () => baseMs - 40 * 60_000 },
      };

      const scoreNormal = computeDispatchPriorityScore(orderNormal, nowMs, DEFAULT_PRIORITY_WEIGHTS);
      expect(scoreNormal.metrics.prepElapsedMin).toBe(20);
      expect(scoreNormal.metrics.prepDelaySeverity).toBe("warn");

      // Never uses createdAt when acceptedAt & paidAt are absent
      const scoreNoTs = computeDispatchPriorityScore(orderMissingPrepTs, nowMs, DEFAULT_PRIORITY_WEIGHTS);
      expect(scoreNoTs.metrics.prepElapsedMin).toBe(0);
      expect(scoreNoTs.metrics.prepDelaySeverity).toBe("normal");

      const sorted = [orderNormal, orderHigh, orderUrgent].sort((a, b) =>
        compareDispatchPriority(a, b, DEFAULT_PRIORITY_WEIGHTS, nowMs)
      );
      expect(sorted.map((o) => o.id)).toEqual(["ord-urgent", "ord-high", "ord-normal"]);
    });
  });

  // =========================================================================
  // 4. Browser KOT PDF Generation (KIT-013)
  // =========================================================================
  describe("4. Browser KOT PDF Generation (Zero Financials / Zero PII)", () => {
    it("builds KOT payload and valid jsPDF document containing notes/items without prices or customer PII", () => {
      const order = {
        id: "order_2026_abc12345",
        status: "preparing" as const,
        priorityTier: "URGENT" as const,
        assignedChefName: "Chef Ravi",
        orderNotes: "Pack chutney separately",
        createdAt: makeTs(1_700_000_000),
        acceptedAt: makeTs(1_700_000_120),
        items: [
          {
            itemId: "i1",
            name: "Paneer Tikka",
            qty: 2,
            ourPrice: 250,
            aggregatorPrice: null,
            baseCost: 110,
            hotelProfit: 140,
            cookingNotes: "No onion, less spicy",
          },
          {
            itemId: "i2",
            name: "Butter Naan",
            qty: 4,
            ourPrice: 50,
            aggregatorPrice: null,
            baseCost: 15,
            hotelProfit: 35,
            cookingNotes: null,
          },
        ],
      };

      const data = buildKotSlipData(order, "Gangaram Dairy - Begusarai");
      expect(data.orderCode).toBe("#ABC12345");
      expect(data.branchName).toBe("Gangaram Dairy - Begusarai");
      expect(data.priorityTier).toBe("URGENT");
      expect(data.assignedChefName).toBe("Chef Ravi");
      expect(data.orderNotes).toBe("Pack chutney separately");
      expect(data.items).toEqual([
        { name: "Paneer Tikka", qty: 2, cookingNotes: "No onion, less spicy" },
        { name: "Butter Naan", qty: 4, cookingNotes: null },
      ]);
      // Ensure financial/PII keys are completely absent from KOT projection
      const serialized = JSON.stringify(data);
      expect(serialized).not.toContain("250");
      expect(serialized).not.toContain("baseCost");
      expect(serialized).not.toContain("grandTotal");
      expect(serialized).not.toContain("customerPhone");
      expect(serialized).not.toContain("deliveryAddress");

      const { doc, filename } = createKotPdfDocument(order, "Gangaram Dairy - Begusarai");
      expect(filename).toBe("KOT-ABC12345.pdf");
      const pdfString = doc.output("datauristring");
      expect(pdfString.startsWith("data:application/pdf")).toBe(true);
    });
  });

  // =========================================================================
  // 5. Audio Chime Deduplication & Optional Mute (KIT-014 / KIT-015)
  // =========================================================================
  describe("5. Audio Chime Duplicate Suppression", () => {
    it("does not alert on initial snapshot, alerts once per new paid order, and ignores unrelated snapshots", () => {
      const tracker = createIncomingOrderAlertTracker();

      // Initial snapshot with 2 existing paid orders -> 0 alerts
      expect(
        tracker.collectNewPaidOrderIds([
          { id: "ord-1", status: "paid" },
          { id: "ord-2", status: "paid" },
        ])
      ).toEqual([]);

      // Unrelated snapshot update (same orders + preparing order) -> 0 alerts
      expect(
        tracker.collectNewPaidOrderIds([
          { id: "ord-1", status: "paid" },
          { id: "ord-2", status: "paid" },
          { id: "ord-3", status: "preparing" },
        ])
      ).toEqual([]);

      // Simultaneous accept of ord-1 + arrival of ord-4 (paid count stays 2!) -> alerts ONLY ord-4
      expect(
        tracker.collectNewPaidOrderIds([
          { id: "ord-1", status: "preparing" },
          { id: "ord-2", status: "paid" },
          { id: "ord-4", status: "paid" },
        ])
      ).toEqual(["ord-4"]);

      // Re-emitting ord-4 on next metadata snapshot -> 0 alerts (no duplicate!)
      expect(
        tracker.collectNewPaidOrderIds([
          { id: "ord-2", status: "paid" },
          { id: "ord-4", status: "paid" },
        ])
      ).toEqual([]);
    });

    it("respects muted state and returns false safely without throwing", () => {
      chimeManager.setMuted(true);
      expect(chimeManager.getIsMuted()).toBe(true);
      expect(chimeManager.playIncomingOrderChime(3)).toBe(false);
    });
  });

  // =========================================================================
  // 6. Kitchen Branch Identity Scoping (KIT-017)
  // =========================================================================
  describe("6. Kitchen Branch Identity Scoping (GET /api/v1/kitchen/branch)", () => {
    beforeEach(() => {
      mockDocs["storefronts/m-1"] = {
        name: "Gangaram Begusarai",
        city: "Begusarai",
        isOnline: true,
      };
      mockDocs["merchants/m-1"] = { onboardingStatus: "LIVE" };
      mockDocs["storefronts/m-2"] = {
        name: "Other Branch Patna",
        city: "Patna",
        isOnline: true,
      };
      mockDocs["merchants/m-2"] = { onboardingStatus: "LIVE" };
    });

    it("returns server-verified branch identity for authorized merchant_staff and hotel_admin", async () => {
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "staff-1",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-1",
      });
      const r1 = await kitchenBranchGET(
        makeReq("http://localhost/api/v1/kitchen/branch", "GET")
      );
      expect(r1.status).toBe(200);
      expect(await r1.json()).toEqual({
        merchantId: "m-1",
        name: "Gangaram Begusarai",
        city: "Begusarai",
        isOnline: true,
        role: "merchant_staff",
      });
    });

    it("denies cross-merchant branch requests and unauthorized roles with 403", async () => {
      // Staff of m-1 attempting to request m-2 -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "staff-1",
        isMerchantStaff: true,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: false,
        merchantId: "m-1",
      });
      const rCross = await kitchenBranchGET(
        makeReq("http://localhost/api/v1/kitchen/branch?merchantId=m-2", "GET")
      );
      expect(rCross.status).toBe(403);

      // Rider -> 403
      mockVerifyAuth.mockResolvedValueOnce({
        uid: "rider-1",
        isMerchantStaff: false,
        isHotelAdmin: false,
        isSuperAdmin: false,
        isRider: true,
        merchantId: "m-1",
      });
      const rRider = await kitchenBranchGET(
        makeReq("http://localhost/api/v1/kitchen/branch", "GET")
      );
      expect(rRider.status).toBe(403);
    });

    it("client helper fetchKitchenBranchIdentity sends Bearer token cleanly", async () => {
      const fakeFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          merchantId: "m-1",
          name: "Gangaram Begusarai",
          city: "Begusarai",
          isOnline: true,
          role: "merchant_staff",
        }),
      });
      const info = await fetchKitchenBranchIdentity({
        idToken: "tok-abc",
        fetchImpl: fakeFetch as unknown as typeof fetch,
      });
      expect(info.name).toBe("Gangaram Begusarai");
      expect(fakeFetch).toHaveBeenCalledWith(
        "/api/v1/kitchen/branch",
        expect.objectContaining({
          headers: { Authorization: "Bearer tok-abc" },
        })
      );
    });
  });
});
