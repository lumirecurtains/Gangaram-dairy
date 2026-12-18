// ============================================================
// POST /api/v1/together/rooms — Create Zero-Login Shared Room
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  ROOM_TTL_MS,
  NO_STORE_HEADERS,
  TogetherRoomError,
  assertTogetherEnabled,
  enforceRoomCreationQuota,
  extractClientIp,
  generateCapabilityToken,
  generateGuestId,
  generateRoomId,
  getTogetherDb,
  hashGuestCapability,
  hashJoinCapability,
  sanitizeDisplayName,
  serializeRoomForGuest,
  type TogetherRoomDoc,
} from "@/lib/together/roomServer";

export async function POST(request: NextRequest) {
  try {
    assertTogetherEnabled();

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const merchantId = typeof body?.merchantId === "string" ? body.merchantId.trim() : "";
    if (!merchantId || !/^[A-Za-z0-9_-]{1,128}$/.test(merchantId)) {
      return NextResponse.json(
        { error: "Valid merchantId is required." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const hostName = sanitizeDisplayName(body?.hostName, "Host");
    const db = getTogetherDb();
    const clientIp = extractClientIp(request);
    const nowMs = Date.now();

    // Enforce global + per-IP fail-closed Spark quota guardrails BEFORE room creation
    await enforceRoomCreationQuota(db, clientIp, nowMs);

    const [merchantDoc, storefrontDoc] = await Promise.all([
      db.collection("merchants").doc(merchantId).get(),
      db.collection("storefronts").doc(merchantId).get(),
    ]);

    if (
      !merchantDoc.exists ||
      merchantDoc.data()?.onboardingStatus !== "LIVE" ||
      merchantDoc.data()?.isFrozen === true ||
      merchantDoc.data()?.deletedAt
    ) {
      return NextResponse.json(
        { error: "Merchant is not eligible for Together Rooms." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (
      !storefrontDoc.exists ||
      storefrontDoc.data()?.isOnline !== true ||
      storefrontDoc.data()?.onboardingStatus !== "LIVE"
    ) {
      return NextResponse.json(
        { error: "Storefront is currently unavailable." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const merchantName = String(
      storefrontDoc.data()?.name ?? merchantDoc.data()?.name ?? "Restaurant"
    );

    const roomId = generateRoomId();
    const joinToken = generateCapabilityToken();
    const guestId = generateGuestId();
    const guestToken = generateCapabilityToken();

    const nowTs = Timestamp.fromMillis(nowMs);
    const expiresTs = Timestamp.fromMillis(nowMs + ROOM_TTL_MS);

    const roomDoc: TogetherRoomDoc = {
      merchantId,
      merchantName,
      joinTokenHash: hashJoinCapability(roomId, joinToken),
      members: {
        [guestId]: {
          guestId,
          displayName: hostName,
          role: "host",
          tokenHash: hashGuestCapability(roomId, guestId, guestToken),
          joinedAt: nowTs,
        },
      },
      memberCount: 1,
      items: {},
      swipes: {},
      matches: [],
      processedActionIds: [],
      version: 1,
      actionCount: 0,
      createdAt: nowTs,
      updatedAt: nowTs,
      expiresAt: expiresTs,
      ttlAt: expiresTs,
    };

    await db.collection("togetherRooms").doc(roomId).create(roomDoc);

    return NextResponse.json(
      {
        room: serializeRoomForGuest(roomId, roomDoc, guestId),
        joinToken,
        guestCredentials: {
          guestId,
          guestToken,
          displayName: hostName,
          role: "host",
        },
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    console.error("Together room create error:", err);
    return NextResponse.json(
      { error: "Failed to create room." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
