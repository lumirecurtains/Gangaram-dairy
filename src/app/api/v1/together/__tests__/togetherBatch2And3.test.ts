import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { VegIndicator } from "@/lib/components/menu/DishCardShell";

// ---- In-memory Firestore mock supporting doc(), collection(), get(), set(), create(), update(), runTransaction() ----

type DocData = Record<string, unknown>;

const store = new Map<string, DocData>();
let forceTransactionError = false;

function clone<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (val instanceof Timestamp) return val;
  if (Array.isArray(val)) return val.map((v) => clone(v)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    out[k] = clone(v);
  }
  return out as T;
}

function applyIncrement(target: DocData, patch: DocData): DocData {
  const next = clone(target);
  for (const [k, v] of Object.entries(patch)) {
    if (
      v &&
      typeof v === "object" &&
      "operand" in (v as Record<string, unknown>) &&
      typeof (v as { operand?: unknown }).operand === "number"
    ) {
      next[k] = Number(next[k] ?? 0) + Number((v as { operand: number }).operand);
    } else {
      next[k] = clone(v);
    }
  }
  return next;
}

function makeDocRef(path: string) {
  return {
    path,
    id: path.split("/").pop() ?? "",
    collection(sub: string) {
      return makeCollectionRef(`${path}/${sub}`);
    },
    async get() {
      const data = store.get(path);
      return {
        exists: data !== undefined,
        id: path.split("/").pop() ?? "",
        data: () => (data !== undefined ? clone(data) : undefined),
      };
    },
    async create(data: DocData) {
      if (store.has(path)) throw new Error(`Document already exists: ${path}`);
      store.set(path, clone(data));
    },
    async set(data: DocData, opts?: { merge?: boolean }) {
      if (opts?.merge && store.has(path)) {
        store.set(path, { ...clone(store.get(path)!), ...clone(data) });
      } else {
        store.set(path, clone(data));
      }
    },
    async update(patch: DocData) {
      if (!store.has(path)) throw new Error(`Document does not exist: ${path}`);
      store.set(path, applyIncrement(store.get(path)!, patch));
    },
  };
}

function makeCollectionRef(path: string) {
  return {
    doc(id: string) {
      return makeDocRef(`${path}/${id}`);
    },
  };
}

const mockDb = {
  collection: (name: string) => makeCollectionRef(name),
  doc: (fullPath: string) => makeDocRef(fullPath),
  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    if (forceTransactionError) {
      throw new Error("Simulated Firestore failure");
    }
    const tx = {
      get: (ref: ReturnType<typeof makeDocRef>) => ref.get(),
      create: (ref: ReturnType<typeof makeDocRef>, data: DocData) => {
        if (store.has(ref.path)) throw new Error("ALREADY_EXISTS");
        store.set(ref.path, clone(data));
      },
      set: (ref: ReturnType<typeof makeDocRef>, data: DocData, opts?: { merge?: boolean }) => {
        if (opts?.merge && store.has(ref.path)) {
          store.set(ref.path, { ...clone(store.get(ref.path)!), ...clone(data) });
        } else {
          store.set(ref.path, clone(data));
        }
      },
      update: (ref: ReturnType<typeof makeDocRef>, patch: DocData) => {
        if (!store.has(ref.path)) throw new Error("NOT_FOUND");
        store.set(ref.path, applyIncrement(store.get(ref.path)!, patch));
      },
    };
    return fn(tx);
  },
};

let mockAuthUser: { uid: string; isSuperAdmin: boolean } = {
  uid: "customer-owner-1",
  isSuperAdmin: false,
};

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", async () => {
  const actual = await vi.importActual<typeof import("firebase-admin/firestore")>(
    "firebase-admin/firestore"
  );
  return {
    ...actual,
    getFirestore: () => mockDb,
    FieldValue: {
      increment: (n: number) => ({ operand: n }),
    },
  };
});

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: vi.fn(async () => ({
      uid: mockAuthUser.uid,
      isSuperAdmin: mockAuthUser.isSuperAdmin,
      isSupportAgent: false,
      isHotelAdmin: false,
      isMerchantStaff: false,
      isRider: false,
    })),
  };
});

import { POST as createRoomPOST } from "../rooms/route";
import { POST as joinRoomPOST } from "../rooms/[roomId]/join/route";
import { POST as reclaimRoomPOST } from "../rooms/[roomId]/reclaim/route";
import { GET as getRoomGET } from "../rooms/[roomId]/route";
import { POST as actionRoomPOST } from "../rooms/[roomId]/actions/route";
import {
  GET as partnerShareGET,
  POST as partnerSharePOST,
  DELETE as partnerShareDELETE,
} from "../../orders/[id]/partner-share/route";
import { POST as partnerTrackPOST } from "../partner-track/route";
import { resetLocalRateLimitCacheForTests } from "@/lib/together/roomServer";
import { MAX_JSON_BODY_BYTES, resetAtomicL1CacheForTests } from "@/lib/security/rateLimiter";
import { sanitizeSurpriseNote } from "@/lib/together/trackingMagic";

function seedMerchantAndMenus(merchantId = "demo-merchant-1") {
  store.set(`merchants/${merchantId}`, {
    onboardingStatus: "LIVE",
    isFrozen: false,
    name: "Gangaram Restaurant",
  });
  store.set(`storefronts/${merchantId}`, {
    onboardingStatus: "LIVE",
    isOnline: true,
    name: "Gangaram Restaurant",
  });
  for (let i = 1; i <= 6; i++) {
    store.set(`merchants/${merchantId}/menus/dish-${i}`, {
      name: `Dish ${i}`,
      ourPrice: 100 + i * 20,
      isAvailable: true,
      category: "Main",
    });
  }
  store.set(`merchants/other-merchant-2/menus/foreign-dish-1`, {
    name: "Foreign Dish",
    ourPrice: 250,
    isAvailable: true,
    category: "Main",
  });
}

function makeClientKey(tag: string): string {
  return `client_join_key_${tag}_0123456789abcdef0123456789`;
}

function makeJsonReq(url: string, method: string, body?: unknown, headers?: Record<string, string>) {
  return new NextRequest(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.10",
      ...(headers ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("/together Batch 2 & Batch 3 — Security, Quota & Privacy Suite", () => {
  beforeEach(() => {
    store.clear();
    forceTransactionError = false;
    resetLocalRateLimitCacheForTests();
    resetAtomicL1CacheForTests();
    process.env.TRUSTED_PROXY_HOPS = "1";
    delete process.env.TOGETHER_ENABLED;
    delete process.env.TOGETHER_MAX_ROOMS_PER_HOUR;
    delete process.env.TOGETHER_MAX_ROOMS_PER_IP_HOUR;
    mockAuthUser = { uid: "customer-owner-1", isSuperAdmin: false };
    seedMerchantAndMenus();
  });

  afterEach(() => {
    delete process.env.TRUSTED_PROXY_HOPS;
    delete process.env.TOGETHER_ENABLED;
    delete process.env.TOGETHER_MAX_ROOMS_PER_HOUR;
    delete process.env.TOGETHER_MAX_ROOMS_PER_IP_HOUR;
  });

  it("enforces room capability authorization, strips stored hashes, and blocks guest impersonation", async () => {
    const createRes = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", {
        merchantId: "demo-merchant-1",
        hostName: "Aarav",
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const roomId: string = created.room.roomId;
    const joinToken: string = created.joinToken;
    const hostCreds = created.guestCredentials;

    // Raw capability hashes must NEVER leak in API response
    const serialized = JSON.stringify(created.room);
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain("joinTokenHash");

    // Stored room must NOT contain raw joinToken or raw guestToken
    const rawStored = JSON.stringify(store.get(`togetherRooms/${roomId}`));
    expect(rawStored).not.toContain(joinToken);
    expect(rawStored).not.toContain(hostCreds.guestToken);

    // Invalid join token rejected
    const badJoinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", {
        joinToken: "wrong-token-00000000000000000000",
        clientJoinKey: makeClientKey("intruder1"),
        displayName: "Intruder",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(badJoinRes.status).toBe(403);

    // Valid partner join
    const joinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", {
        joinToken,
        clientJoinKey: makeClientKey("partner1"),
        displayName: "Diya",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(joinRes.status).toBe(200);
    const joined = await joinRes.json();
    const partnerCreds = joined.guestCredentials;

    // Wrong guestToken for host rejected
    const badGet = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-together-guest-id": hostCreds.guestId,
          "x-together-guest-token": partnerCreds.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(badGet.status).toBe(403);

    // Guest A cannot spoof Guest B in action payload
    const spoofRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        {
          actionId: "action_spoof_0001",
          guestId: hostCreds.guestId,
          type: "ADD_ITEM",
          itemId: "dish-1",
        },
        {
          "x-together-guest-id": partnerCreds.guestId,
          "x-together-guest-token": partnerCreds.guestToken,
        }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(spoofRes.status).toBe(403);

    // Host adds dish-1, partner CANNOT remove host's dish-1, partner CAN "I'll Have That Too"
    const addRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "action_add_host_001", type: "ADD_ITEM", itemId: "dish-1", qty: 1 },
        {
          "x-together-guest-id": hostCreds.guestId,
          "x-together-guest-token": hostCreds.guestToken,
        }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(addRes.status).toBe(200);

    const partnerRemoveHostRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "action_rm_other_001", type: "REMOVE_ITEM", itemId: "dish-1" },
        {
          "x-together-guest-id": partnerCreds.guestId,
          "x-together-guest-token": partnerCreds.guestToken,
        }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(partnerRemoveHostRes.status).toBe(404);

    const copyRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        {
          actionId: "action_copy_00001",
          type: "COPY_PARTNER_ITEM",
          itemId: "dish-1",
          sourceGuestId: hostCreds.guestId,
        },
        {
          "x-together-guest-id": partnerCreds.guestId,
          "x-together-guest-token": partnerCreds.guestToken,
        }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(copyRes.status).toBe(200);
    const copiedData = await copyRes.json();
    expect(copiedData.room.items).toHaveLength(2);
    expect(
      copiedData.room.items.some(
        (i: { guestId: string; copiedFromGuestId: string | null }) =>
          i.guestId === partnerCreds.guestId && i.copiedFromGuestId === hostCreds.guestId
      )
    ).toBe(true);
  });

  it("enforces max 4 guests, max 30 actions, duplicate action replay protection, and 410 expiry", async () => {
    const createRes = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", {
        merchantId: "demo-merchant-1",
      })
    );
    const { room, joinToken, guestCredentials: host } = await createRes.json();
    const roomId = room.roomId as string;

    // 3 more guests join (total 4)
    for (let i = 2; i <= 4; i++) {
      const r = await joinRoomPOST(
        makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", {
          joinToken,
          clientJoinKey: makeClientKey(`guest_${i}`),
          displayName: `Guest ${i}`,
        }),
        { params: Promise.resolve({ roomId }) }
      );
      expect(r.status).toBe(200);
    }

    // 5th guest blocked with 409 ROOM_FULL
    const fifth = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", {
        joinToken,
        clientJoinKey: makeClientKey("guest_5"),
        displayName: "Guest 5",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(fifth.status).toBe(409);

    // Replay / duplicate actionId protection
    const firstAct = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "dup_action_id_12345", type: "ADD_ITEM", itemId: "dish-1", qty: 1 },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(firstAct.status).toBe(200);
    expect((await firstAct.json()).room.actionCount).toBe(1);

    const replayAct = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "dup_action_id_12345", type: "ADD_ITEM", itemId: "dish-1", qty: 1 },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(replayAct.status).toBe(200);
    const replayJson = await replayAct.json();
    expect(replayJson.deduplicated).toBe(true);
    expect(replayJson.room.actionCount).toBe(1);

    // Action cap = 30
    const roomDoc = store.get(`togetherRooms/${roomId}`)!;
    roomDoc.actionCount = 30;
    const capRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "action_over_cap_001", type: "ADD_ITEM", itemId: "dish-2", qty: 1 },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(capRes.status).toBe(429);

    // Expired room returns 410 on GET and POST
    roomDoc.actionCount = 5;
    roomDoc.expiresAt = Timestamp.fromMillis(Date.now() - 1000);
    const expiredGet = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-together-guest-id": host.guestId,
          "x-together-guest-token": host.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(expiredGet.status).toBe(410);

    const expiredAction = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "action_after_expiry", type: "ADD_ITEM", itemId: "dish-2", qty: 1 },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(expiredAction.status).toBe(410);
  });

  it("enforces 5-swipe batching, mutual-only match visibility, and cross-merchant item isolation", async () => {
    const createRes = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", {
        merchantId: "demo-merchant-1",
      })
    );
    const { room, joinToken, guestCredentials: host } = await createRes.json();
    const roomId = room.roomId as string;

    const joinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", {
        joinToken,
        clientJoinKey: makeClientKey("swipe_partner"),
        displayName: "Partner",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    const { guestCredentials: partner } = await joinRes.json();

    // Non-final batch of 1 swipe is rejected (enforces 5-per-write batching)
    const singleSwipeRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        {
          actionId: "swipe_single_reject1",
          type: "SWIPE_BATCH",
          swipes: [{ itemId: "dish-1", decision: "like" }],
        },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(singleSwipeRes.status).toBe(400);

    // Cross-merchant menu item rejected
    const foreignItemRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "add_foreign_item_01", type: "ADD_ITEM", itemId: "foreign-dish-1" },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(foreignItemRes.status).toBe(400);

    // Cross-merchant merchantId tampering rejected with 403
    const mismatchMerchantRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        {
          actionId: "wrong_merchant_0001",
          merchantId: "other-merchant-2",
          type: "ADD_ITEM",
          itemId: "dish-1",
        },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(mismatchMerchantRes.status).toBe(403);

    // Host submits 5-swipe batch (likes dish-1 and dish-2) -> still ZERO matches until partner likes
    const hostSwipeRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        {
          actionId: "host_swipe_batch_01",
          type: "SWIPE_BATCH",
          swipes: [
            { itemId: "dish-1", decision: "like" },
            { itemId: "dish-2", decision: "like" },
            { itemId: "dish-3", decision: "pass" },
            { itemId: "dish-4", decision: "pass" },
            { itemId: "dish-5", decision: "pass" },
          ],
        },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(hostSwipeRes.status).toBe(200);
    expect((await hostSwipeRes.json()).room.matches).toEqual([]);

    // Partner submits 5-swipe batch (likes dish-2 and dish-3) -> ONLY dish-2 matches!
    const partnerSwipeRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        {
          actionId: "part_swipe_batch_01",
          type: "SWIPE_BATCH",
          swipes: [
            { itemId: "dish-1", decision: "pass" },
            { itemId: "dish-2", decision: "like" },
            { itemId: "dish-3", decision: "like" },
            { itemId: "dish-4", decision: "pass" },
            { itemId: "dish-5", decision: "pass" },
          ],
        },
        { "x-together-guest-id": partner.guestId, "x-together-guest-token": partner.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(partnerSwipeRes.status).toBe(200);
    expect((await partnerSwipeRes.json()).room.matches).toEqual(["dish-2"]);
  });

  it("fails closed when TOGETHER_ENABLED=false and enforces per-IP + global room creation caps", async () => {
    process.env.TOGETHER_ENABLED = "false";
    const disabledCreate = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", {
        merchantId: "demo-merchant-1",
      })
    );
    expect(disabledCreate.status).toBe(503);

    delete process.env.TOGETHER_ENABLED;
    process.env.TOGETHER_MAX_ROOMS_PER_IP_HOUR = "2";
    process.env.TOGETHER_MAX_ROOMS_PER_HOUR = "3";

    const r1 = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", { merchantId: "demo-merchant-1" })
    );
    const r2 = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", { merchantId: "demo-merchant-1" })
    );
    const r3SameIp = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", { merchantId: "demo-merchant-1" })
    );
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3SameIp.status).toBe(429);

    // Different IP gets 3rd global slot, 4th global slot blocked
    const r3OtherIp = await createRoomPOST(
      makeJsonReq(
        "http://localhost/api/v1/together/rooms",
        "POST",
        { merchantId: "demo-merchant-1" },
        { "x-forwarded-for": "198.51.100.22" }
      )
    );
    const r4GlobalCap = await createRoomPOST(
      makeJsonReq(
        "http://localhost/api/v1/together/rooms",
        "POST",
        { merchantId: "demo-merchant-1" },
        { "x-forwarded-for": "198.51.100.23" }
      )
    );
    expect(r3OtherIp.status).toBe(201);
    expect(r4GlobalCap.status).toBe(429);

    // Quota check fails CLOSED if Firestore throws
    forceTransactionError = true;
    const failClosedRes = await createRoomPOST(
      makeJsonReq(
        "http://localhost/api/v1/together/rooms",
        "POST",
        { merchantId: "demo-merchant-1" },
        { "x-forwarded-for": "198.51.100.99" }
      )
    );
    expect(failClosedRes.status).toBe(503);
  });

  it("enforces Batch 3 partner tracking token security, zero PII/PIN leakage, expiry, and revocation", async () => {
    const orderId = "order_safe_partner_1";
    store.set(`orders/${orderId}`, {
      userId: "customer-owner-1",
      merchantId: "demo-merchant-1",
      status: "out_for_delivery",
      riderId: "rider-secret-99",
      customerName: "Private Customer Name",
      deliveryPinHash: "salt:supersecrethash",
      deliveryAddress: {
        flat: "Flat 402",
        street: "Secret Street",
        city: "Begusarai",
        pincode: "851101",
      },
      paymentId: "pay_live_secret123",
      razorpayOrderId: "order_rzp_secret123",
      grandTotal: 499,
      orderNotes: "Ring bell quietly",
      updatedAt: Timestamp.now(),
    });
    store.set(`orders/${orderId}/private/secrets`, { deliveryPin: "7391" });
    store.set(`orders/${orderId}/private/customerContact`, {
      customerName: "Private Customer Name",
      customerPhone: "+919876543210",
    });

    // Surprise note sanitization rules
    expect(sanitizeSurpriseNote("<b>Hello</b> ❤️")).toEqual({ ok: true, value: "bHello/b ❤️" });
    expect(sanitizeSurpriseNote("x".repeat(201)).ok).toBe(false);

    // Non-owner cannot create or inspect share link
    mockAuthUser = { uid: "stranger-uid", isSuperAdmin: false };
    const strangerPost = await partnerSharePOST(
      makeJsonReq(`http://localhost/api/v1/orders/${orderId}/partner-share`, "POST", {
        surpriseNote: "Hi!",
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(strangerPost.status).toBe(403);

    // Order owner creates partner tracking link with surprise note
    mockAuthUser = { uid: "customer-owner-1", isSuperAdmin: false };
    const createShare = await partnerSharePOST(
      makeJsonReq(`http://localhost/api/v1/orders/${orderId}/partner-share`, "POST", {
        surpriseNote: "Khana aa raha hai — smile please! ❤️",
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(createShare.status).toBe(201);
    const { shareToken } = await createShare.json();
    expect(typeof shareToken).toBe("string");

    // Stored doc holds ONLY tokenHash, never raw secret
    const storedShare = store.get(`orders/${orderId}/private/partnerShare`)!;
    expect(typeof storedShare.tokenHash).toBe("string");
    expect(JSON.stringify(storedShare)).not.toContain(shareToken.split(".")[1]);

    // Order ID alone MUST NOT authorize partner tracking
    const orderIdOnly = await partnerTrackPOST(
      makeJsonReq("http://localhost/api/v1/together/partner-track", "POST", {
        token: orderId,
      })
    );
    expect(orderIdOnly.status).toBe(403);

    // Valid token returns ONLY safe public status, surpriseNote, and static trivia — ZERO PII/PIN
    const trackRes = await partnerTrackPOST(
      makeJsonReq("http://localhost/api/v1/together/partner-track", "POST", {
        token: shareToken,
      })
    );
    expect(trackRes.status).toBe(200);
    expect(trackRes.headers.get("cache-control")).toContain("no-store");
    expect(trackRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(trackRes.headers.get("x-robots-tag")).toContain("noindex");

    const payload = await trackRes.json();
    expect(Object.keys(payload).sort()).toEqual([
      "expiresAt",
      "status",
      "statusLabel",
      "surpriseNote",
      "trivia",
      "updatedAt",
    ]);
    expect(payload.status).toBe("out_for_delivery");
    expect(payload.surpriseNote).toBe("Khana aa raha hai — smile please! ❤️");
    expect(Array.isArray(payload.trivia)).toBe(true);

    const payloadText = JSON.stringify(payload);
    for (const forbidden of [
      "7391",
      "deliveryPin",
      "supersecrethash",
      "+919876543210",
      "Private Customer Name",
      "Flat 402",
      "Secret Street",
      "851101",
      "pay_live_secret123",
      "order_rzp_secret123",
      "rider-secret-99",
      "customer-owner-1",
      "demo-merchant-1",
      orderId,
      "Ring bell quietly",
    ]) {
      expect(payloadText).not.toContain(forbidden);
    }

    // Expired token returns 410
    storedShare.expiresAt = Timestamp.fromMillis(Date.now() - 1000);
    const expiredTrack = await partnerTrackPOST(
      makeJsonReq("http://localhost/api/v1/together/partner-track", "POST", {
        token: shareToken,
      })
    );
    expect(expiredTrack.status).toBe(410);

    // Restore expiry, then revoke via owner DELETE -> keeps tokenHash + sets docType & ttlAt (TWP-011)
    storedShare.expiresAt = Timestamp.fromMillis(Date.now() + 60_000);
    const revokeRes = await partnerShareDELETE(
      makeJsonReq(`http://localhost/api/v1/orders/${orderId}/partner-share`, "DELETE"),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(revokeRes.status).toBe(200);

    const shareAfterRevoke = store.get(`orders/${orderId}/private/partnerShare`)!;
    expect(typeof shareAfterRevoke.tokenHash).toBe("string");
    expect(shareAfterRevoke.docType).toBe("partnerShare");
    expect(shareAfterRevoke.ttlAt).toBeInstanceOf(Timestamp);

    const statusAfterRevoke = await partnerShareGET(
      makeJsonReq(`http://localhost/api/v1/orders/${orderId}/partner-share`, "GET"),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect((await statusAfterRevoke.json()).active).toBe(false);

    // TWP-011: Genuine revoked token returns 410 PARTNER_TOKEN_REVOKED
    const revokedTrack = await partnerTrackPOST(
      makeJsonReq("http://localhost/api/v1/together/partner-track", "POST", {
        token: shareToken,
      })
    );
    expect(revokedTrack.status).toBe(410);
    expect((await revokedTrack.json()).code).toBe("PARTNER_TOKEN_REVOKED");

    // TWP-011: Forged token against the SAME revoked share returns 403 INVALID_PARTNER_TOKEN (no revocation oracle)
    const forgedAgainstRevoked = await partnerTrackPOST(
      makeJsonReq("http://localhost/api/v1/together/partner-track", "POST", {
        token: `${orderId}.forged-secret-000000000000000000000000000`,
      })
    );
    expect(forgedAgainstRevoked.status).toBe(403);
    expect((await forgedAgainstRevoked.json()).code).toBe("INVALID_PARTNER_TOKEN");
  });

  it("enforces Part 2B 16 KiB body cap (413), atomic rate limits (429 + Retry-After >= 1 & 503 fail-closed), and /track/partner sessionStorage + Refresh gating (TWP-003, TWP-005, TWP-011, AUD-18b)", async () => {
    const orderId = "order_partner_rl_1";
    store.set(`orders/${orderId}`, {
      userId: "customer-owner-1",
      merchantId: "demo-merchant-1",
      status: "preparing",
      updatedAt: Timestamp.now(),
    });

    // 1. 16 KiB body cap on partner-share POST & partner-track POST -> 413 PAYLOAD_TOO_LARGE
    const hugeBody = { surpriseNote: "a".repeat(MAX_JSON_BODY_BYTES + 256) };
    const share413 = await partnerSharePOST(
      makeJsonReq(`http://localhost/api/v1/orders/${orderId}/partner-share`, "POST", hugeBody),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(share413.status).toBe(413);
    expect((await share413.json()).code).toBe("PAYLOAD_TOO_LARGE");

    const track413 = await partnerTrackPOST(
      makeJsonReq("http://localhost/api/v1/together/partner-track", "POST", {
        token: "x".repeat(MAX_JSON_BODY_BYTES + 256),
      })
    );
    expect(track413.status).toBe(413);
    expect((await track413.json()).code).toBe("PAYLOAD_TOO_LARGE");

    // 2. partner-share enforces atomic per-UID limit (20/hr) -> 21st returns 429 UID_RATE_LIMITED with Retry-After >= 1
    for (let i = 0; i < 20; i++) {
      const r = await partnerSharePOST(
        makeJsonReq(`http://localhost/api/v1/orders/${orderId}/partner-share`, "POST", {}),
        { params: Promise.resolve({ id: orderId }) }
      );
      expect(r.status).toBe(201);
    }
    const share429 = await partnerSharePOST(
      makeJsonReq(`http://localhost/api/v1/orders/${orderId}/partner-share`, "POST", {}),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(share429.status).toBe(429);
    expect((await share429.json()).code).toBe("UID_RATE_LIMITED");
    expect(Number(share429.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(share429.headers.get("cache-control")).toContain("no-store");

    // 3. partner-track fails closed with 503 QUOTA_CHECK_FAILED on Firestore failure
    forceTransactionError = true;
    const track503 = await partnerTrackPOST(
      makeJsonReq(
        "http://localhost/api/v1/together/partner-track",
        "POST",
        { token: `${orderId}.some-token-00000000000000000000000` },
        { "x-forwarded-for": "198.51.100.88" }
      )
    );
    expect(track503.status).toBe(503);
    expect((await track503.json()).code).toBe("QUOTA_CHECK_FAILED");

    // 4. /track/partner page persists #t= to sessionStorage BEFORE history.replaceState,
    //    hydrates on reload, listens to hashchange, clears on 403/410, and gates Refresh Status on token && data && !error
    const partnerPageSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/track/partner/page.tsx"),
      "utf8"
    );
    expect(partnerPageSource).toContain('const PARTNER_TRACK_STORAGE_KEY = "gangaram_partner_track_token"');
    const persistIdx = partnerPageSource.indexOf("writeStoredPartnerToken(fromHash)");
    const scrubIdx = partnerPageSource.indexOf('window.history.replaceState(null, "", window.location.pathname)');
    expect(persistIdx).toBeGreaterThan(-1);
    expect(scrubIdx).toBeGreaterThan(persistIdx);
    expect(partnerPageSource).toContain('window.addEventListener("hashchange", handleHashChange)');
    expect(partnerPageSource).toContain("res.status === 403 || res.status === 410");
    expect(partnerPageSource).toContain("clearStoredPartnerToken()");
    expect(partnerPageSource).toContain("Boolean(token && data && !error)");
  });

  it("Part 2C (AUD-04, AUD-09, AUD-17c, AUD-18a, AUD-18b, TWP-003): verified-guest Step 4 ordering, shared-NAT 300/hr, 16 KiB caps, host 30/30 moderation exemption, reclaim allowlist, and room page guards", async () => {
    const createRes = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", {
        merchantId: "demo-merchant-1",
        hostName: "Aarav",
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const roomId: string = created.room.roomId;
    const host = created.guestCredentials;

    const guestKey = makeClientKey("part2c_guest");
    const joinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", {
        joinToken: created.joinToken,
        clientJoinKey: guestKey,
        displayName: "Diya",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(joinRes.status).toBe(200);
    const guest = (await joinRes.json()).guestCredentials;

    // 1. AUD-04: 20 GET requests rotating arbitrary x-together-guest-id with forged tokens -> 403 with 0 per-guest counter docs written!
    for (let i = 0; i < 20; i++) {
      const forged = await getRoomGET(
        new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
          headers: {
            "x-forwarded-for": `198.51.100.${i + 10}`,
            "x-together-guest-id": `forged_guest_${i}`,
            "x-together-guest-token": "forged_token_000000000000000000000",
          },
        }),
        { params: Promise.resolve({ roomId }) }
      );
      expect(forged.status).toBe(403);
    }
    const guestCounterDocs = [...store.keys()].filter((k) =>
      k.includes("together_room-read_guest_guest_")
    );
    expect(guestCounterDocs).toHaveLength(0);

    // Valid verified guest writes [guestRef] only and hits L1 15/min burst on 16th call
    resetAtomicL1CacheForTests();
    for (let i = 0; i < 15; i++) {
      const okGet = await getRoomGET(
        new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
          headers: {
            "x-forwarded-for": `198.51.100.${i + 50}`,
            "x-together-guest-id": guest.guestId,
            "x-together-guest-token": guest.guestToken,
          },
        }),
        { params: Promise.resolve({ roomId }) }
      );
      expect(okGet.status).toBe(200);
    }
    const burstGuest = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-forwarded-for": "198.51.100.200",
          "x-together-guest-id": guest.guestId,
          "x-together-guest-token": guest.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(burstGuest.status).toBe(429);
    expect((await burstGuest.json()).code).toBe("BURST_RATE_LIMITED");
    expect(Number(burstGuest.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    // 2. AUD-09: Shared-NAT proof (1 IP, 240 GET/hr <= 300/hr passes; 301st GET/hr -> 429 IP_RATE_LIMITED + Retry-After >= 1)
    resetAtomicL1CacheForTests();
    const natIp = "203.0.113.77";
    const { hashClientIpKey } = await import("@/lib/security/clientIp");
    const { formatUtcHourBucket } = await import("@/lib/security/rateLimiter");
    const bucket = formatUtcHourBucket(Date.now());
    const natIpHash = hashClientIpKey(natIp, "together:rooms:read");
    const natDocKey = `rateLimitCounters/together_rooms_read_ip_${natIpHash}_${bucket}`;

    // Pre-seed NAT IP at 239 (representing 3 concurrent 4-member rooms = 240 GET/hr total) -> 240th succeeds!
    store.set(natDocKey, { count: 239 });
    const nat240 = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-forwarded-for": natIp,
          "x-together-guest-id": host.guestId,
          "x-together-guest-token": host.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(nat240.status).toBe(200);

    // At 300 -> 301st GET/hr returns 429 IP_RATE_LIMITED with clamped Retry-After >= 1
    store.set(natDocKey, { count: 300 });
    const nat301 = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-forwarded-for": natIp,
          "x-together-guest-id": host.guestId,
          "x-together-guest-token": host.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(nat301.status).toBe(429);
    expect((await nat301.json()).code).toBe("IP_RATE_LIMITED");
    expect(Number(nat301.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    // 3. AUD-18b: 16 KiB body cap (413 PAYLOAD_TOO_LARGE) across POST /rooms, /join, /reclaim, /actions
    const huge = { pad: "x".repeat(MAX_JSON_BODY_BYTES + 128) };
    expect(
      (await createRoomPOST(makeJsonReq("http://localhost/api/v1/together/rooms", "POST", huge))).status
    ).toBe(413);
    expect(
      (
        await joinRoomPOST(
          makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", huge),
          { params: Promise.resolve({ roomId }) }
        )
      ).status
    ).toBe(413);
    expect(
      (
        await reclaimRoomPOST(
          makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, "POST", huge),
          { params: Promise.resolve({ roomId }) }
        )
      ).status
    ).toBe(413);
    expect(
      (
        await actionRoomPOST(
          makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/actions`, "POST", huge, {
            "x-together-guest-id": host.guestId,
            "x-together-guest-token": host.guestToken,
          }),
          { params: Promise.resolve({ roomId }) }
        )
      ).status
    ).toBe(413);

    // 4. AUD-17c: Strict 4-key allowlist on POST /reclaim ignores injected role:"host" / memberCount:1
    const reclaimRes = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, "POST", {
        guestId: guest.guestId,
        clientJoinKey: guestKey,
        recoveryToken: guest.recoveryToken,
        role: "host",
        memberCount: 1,
        recoveryGeneration: 999,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(reclaimRes.status).toBe(200);
    const reclaimedJson = await reclaimRes.json();
    expect(reclaimedJson.guestCredentials.role).toBe("guest");
    expect(reclaimedJson.guestCredentials.recoveryGeneration).toBe(2);
    expect(store.get(`togetherRooms/${roomId}`)?.memberCount).toBe(2);
    const updatedGuest = reclaimedJson.guestCredentials;

    // 5. AUD-18a: Host moderation exemption at actionCount === 30/30
    store.get(`togetherRooms/${roomId}`)!.actionCount = 30;
    const guestRemoveFail = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "non_host_remove_0001", type: "REMOVE_GUEST", targetGuestId: host.guestId },
        { "x-together-guest-id": updatedGuest.guestId, "x-together-guest-token": updatedGuest.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(guestRemoveFail.status).toBe(403);
    expect((await guestRemoveFail.json()).code).toBe("HOST_ONLY_ACTION");

    // Host REMOVE_GUEST succeeds at 30/30 and evicts guest (subsequent GET -> 403 NOT_ROOM_MEMBER)
    const hostRemove = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "host_remove_at_30_01", type: "REMOVE_GUEST", targetGuestId: updatedGuest.guestId },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(hostRemove.status).toBe(200);
    const evictedGet = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-forwarded-for": "198.51.100.210",
          "x-together-guest-id": updatedGuest.guestId,
          "x-together-guest-token": updatedGuest.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(evictedGet.status).toBe(403);
    expect((await evictedGet.json()).code).toBe("NOT_ROOM_MEMBER");

    // Host CLOSE_ROOM succeeds at 30/30 -> GET / join / reclaim / actions all return 410 ROOM_CLOSED
    const hostClose = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "host_close_at_30_001", type: "CLOSE_ROOM" },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(hostClose.status).toBe(200);

    const closedGet = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-forwarded-for": "198.51.100.211",
          "x-together-guest-id": host.guestId,
          "x-together-guest-token": host.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(closedGet.status).toBe(410);
    expect((await closedGet.json()).code).toBe("ROOM_CLOSED");

    const closedJoin = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, "POST", {
        joinToken: created.joinToken,
        clientJoinKey: makeClientKey("after_close"),
        displayName: "Late",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(closedJoin.status).toBe(410);
    expect((await closedJoin.json()).code).toBe("ROOM_CLOSED");

    const closedReclaim = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, "POST", {
        guestId: updatedGuest.guestId,
        clientJoinKey: guestKey,
        recoveryToken: updatedGuest.recoveryToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(closedReclaim.status).toBe(410);
    expect((await closedReclaim.json()).code).toBe("ROOM_CLOSED");

    const closedAction = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "action_after_close_1", type: "ADD_ITEM", itemId: "dish-1", qty: 1 },
        { "x-together-guest-id": host.guestId, "x-together-guest-token": host.guestToken }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(closedAction.status).toBe(410);
    expect((await closedAction.json()).code).toBe("ROOM_CLOSED");

    // 6. TWP-003 & AUD-06/15 room page static contract checks
    const roomPageSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/together/room/[roomId]/page.tsx"),
      "utf8"
    );
    expect(roomPageSource).toContain('if (sp.has("join"))');
    expect(roomPageSource).toContain("setQueryJoinRejected(true)");
    const pendingWriteIdx = roomPageSource.indexOf("writePendingJoinToken(roomId, fragmentToken)");
    const hashScrubIdx = roomPageSource.indexOf('window.history.replaceState(null, "", window.location.pathname)');
    expect(pendingWriteIdx).toBeGreaterThan(-1);
    expect(hashScrubIdx).toBeGreaterThan(pendingWriteIdx);
    expect(roomPageSource).toContain('window.addEventListener("hashchange", handleHashChange)');
    expect(roomPageSource).toContain('session?.role !== "host" || !session.joinToken');
    expect(roomPageSource).toContain("Host Session Ended");
    expect(roomPageSource).toContain('recoveryDurability === "tab_only"');
    expect(roomPageSource).toContain('recoveryDurability === "memory_only"');
    expect(roomPageSource).toContain("Retry Storage Check");
    expect(roomPageSource).toContain("participants");
    // Stale recovery trap fix: clears reclaimCandidate, durableIdentity, and calls clearRoomIdentity on 403 recovery rejection
    expect(roomPageSource).toContain('data.code === "INVALID_RECOVERY_CREDENTIAL"');
    expect(roomPageSource).toContain('data.code === "HOST_RECLAIM_FORBIDDEN"');
    expect(roomPageSource).toContain("setReclaimCandidate(null)");
    expect(roomPageSource).toContain("setDurableIdentity(null)");
    expect(roomPageSource).toContain("setInMemoryRoomSession(roomId, probed)");
  });

  it("Batch 3 (TWP-006, TWP-007, TWP-009): backward-compatible ADD_ITEM set/increment + strict allowlist, SWIPE_BATCH unavailableItemIds, VegIndicator, and UI contracts", async () => {
    const createRes = await createRoomPOST(
      makeJsonReq("http://localhost/api/v1/together/rooms", "POST", {
        merchantId: "demo-merchant-1",
        hostName: "Aarav",
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const roomId: string = created.room.roomId;
    const host = created.guestCredentials;
    const hostHeaders = {
      "x-together-guest-id": host.guestId,
      "x-together-guest-token": host.guestToken,
    };

    // 1. Legacy ADD_ITEM (omitted mode) sets exact qty (default 1, or explicit qty) — NEVER increments on repeat
    const legacy1 = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "b3_legacy_set_00001", type: "ADD_ITEM", itemId: "dish-1" },
        hostHeaders
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(legacy1.status).toBe(200);
    expect((await legacy1.json()).room.items[0].qty).toBe(1);

    const legacyRepeat = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "b3_legacy_set_00002", type: "ADD_ITEM", itemId: "dish-1" },
        hostHeaders
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(legacyRepeat.status).toBe(200);
    expect((await legacyRepeat.json()).room.items[0].qty).toBe(1);

    // 2. Explicit mode: "increment" increments 1 -> 2, and overflow > 10 returns 400 MAX_ITEM_QTY_EXCEEDED
    const inc1 = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "b3_increment_000001", type: "ADD_ITEM", itemId: "dish-1", mode: "increment", delta: 1 },
        hostHeaders
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(inc1.status).toBe(200);
    expect((await inc1.json()).room.items[0].qty).toBe(2);

    const incOverflow = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "b3_increment_over01", type: "ADD_ITEM", itemId: "dish-1", mode: "increment", delta: 9 },
        hostHeaders
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(incOverflow.status).toBe(400);
    expect((await incOverflow.json()).code).toBe("MAX_ITEM_QTY_EXCEEDED");

    // 3. Explicit mode: "set" updates qty cleanly (2 -> 5) and REMOVE_ITEM removes it
    const explicitSet = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "b3_explicit_set_001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: 5 },
        hostHeaders
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(explicitSet.status).toBe(200);
    expect((await explicitSet.json()).room.items[0].qty).toBe(5);

    const removeOk = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        { actionId: "b3_remove_item_0001", type: "REMOVE_ITEM", itemId: "dish-1" },
        hostHeaders
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(removeOk.status).toBe(200);
    expect((await removeOk.json()).room.items).toHaveLength(0);

    // 4. Reject invalid mode, invalid qty/delta, conflicting qty+delta, and unknown top-level keys
    const invalidCases: Array<{ payload: Record<string, unknown>; expectedCode: string }> = [
      {
        payload: { actionId: "b3_bad_mode_0000001", type: "ADD_ITEM", itemId: "dish-1", mode: "multiply", qty: 2 },
        expectedCode: "INVALID_ADD_MODE",
      },
      {
        payload: { actionId: "b3_bad_qty_zero0001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: 0 },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_bad_qty_neg00001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: -1 },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_bad_qty_frac0001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: 1.5 },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_bad_qty_over0001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: 11 },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_bad_qty_str00001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: "bad" },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_conflict_set0001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: 1, delta: 1 },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_conflict_inc0001", type: "ADD_ITEM", itemId: "dish-1", mode: "increment", qty: 1, delta: 1 },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_bad_delta_000001", type: "ADD_ITEM", itemId: "dish-1", mode: "increment", delta: 0 },
        expectedCode: "INVALID_QTY",
      },
      {
        payload: { actionId: "b3_unknown_key_0001", type: "ADD_ITEM", itemId: "dish-1", mode: "set", qty: 1, ourPrice: 0 },
        expectedCode: "UNKNOWN_ACTION_FIELDS",
      },
    ];
    for (const tc of invalidCases) {
      const r = await actionRoomPOST(
        makeJsonReq(
          `http://localhost/api/v1/together/rooms/${roomId}/actions`,
          "POST",
          tc.payload,
          hostHeaders
        ),
        { params: Promise.resolve({ roomId }) }
      );
      expect(r.status, tc.expectedCode).toBe(400);
      expect(r.headers.get("cache-control")).toContain("no-store");
      expect((await r.json()).code).toBe(tc.expectedCode);
    }

    // 5. SWIPE_BATCH returns HTTP 400 with exact unavailableItemIds collecting ALL unavailable items (no short-circuit)
    store.get("merchants/demo-merchant-1/menus/dish-2")!.isAvailable = false;
    store.get("merchants/demo-merchant-1/menus/dish-4")!.isAvailable = false;
    const swipeErr = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        "POST",
        {
          actionId: "b3_swipe_unavail_01",
          type: "SWIPE_BATCH",
          swipes: [
            { itemId: "dish-1", decision: "like" },
            { itemId: "dish-2", decision: "like" },
            { itemId: "dish-3", decision: "pass" },
            { itemId: "dish-4", decision: "like" },
            { itemId: "dish-5", decision: "pass" },
          ],
        },
        hostHeaders
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(swipeErr.status).toBe(400);
    const swipeErrJson = await swipeErr.json();
    expect(swipeErrJson.code).toBe("ITEM_UNAVAILABLE_OR_WRONG_MERCHANT");
    expect(swipeErrJson.unavailableItemIds).toEqual(["dish-2", "dish-4"]);

    // 6. Reusable VegIndicator renders accessible Vegetarian / Non-vegetarian markers
    const vegHtml = renderToStaticMarkup(React.createElement(VegIndicator, { veg: true }));
    const nonVegHtml = renderToStaticMarkup(React.createElement(VegIndicator, { veg: false }));
    expect(vegHtml).toContain('aria-label="Vegetarian"');
    expect(nonVegHtml).toContain('aria-label="Non-vegetarian"');

    // 7. UI contract checks for /together (TWP-006 & TWP-007) and /together/room/[roomId] (TWP-009)
    const togetherPageSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/together/page.tsx"),
      "utf8"
    );
    expect(togetherPageSource).toContain('viewBox="0 0 240 240"');
    expect(togetherPageSource).toContain("buildWheelSliceGeometry(activeWheelLabels)");
    expect(togetherPageSource).toContain("spinTimerRef");
    expect(togetherPageSource).toContain("spinGenerationRef");
    expect(togetherPageSource).toContain("(prefers-reduced-motion: reduce)");
    expect(togetherPageSource).toContain("validateSplitTotalInput(customSplitTotal, activeCartGrandTotal)");
    expect(togetherPageSource).toContain("Using your current cart total");
    expect(togetherPageSource).toContain("Using ₹499 sample total");
    expect(togetherPageSource).toContain("for whole-rupee UPI split.");

    const roomPageSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/together/room/[roomId]/page.tsx"),
      "utf8"
    );
    expect(roomPageSource).toContain('mode: "increment", delta: 1');
    expect(roomPageSource).toContain('mode: "set"');
    expect(roomPageSource).toContain("min-h-[44px] min-w-[44px]");
    expect(roomPageSource).toContain("together_room_swipes_");
    expect(roomPageSource).toContain("unavailableItemIds");
    expect(roomPageSource).toContain("Removed unavailable dish from swipe batch");
    expect(roomPageSource).toContain("Matches appear when 2+ guests like a dish");
    expect(roomPageSource).not.toContain("Matches show only when both like");
    expect(roomPageSource).toContain("<SafeFoodImage");
    expect(roomPageSource).toContain("<VegIndicator");
    expect(roomPageSource).toContain('touchAction: "pan-y"');
    expect(roomPageSource).toContain("onPointerDown={handleSwipePointerDown}");
  });
});
