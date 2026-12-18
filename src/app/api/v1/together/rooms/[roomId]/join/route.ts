// ============================================================
// POST /api/v1/together/rooms/[roomId]/join — Join Shared Room
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  MAX_ROOM_GUESTS,
  NO_STORE_HEADERS,
  TogetherRoomError,
  assertTogetherEnabled,
  generateCapabilityToken,
  generateGuestId,
  getTogetherDb,
  hashGuestCapability,
  hashJoinCapability,
  isRoomExpired,
  sanitizeDisplayName,
  serializeRoomForGuest,
  timingSafeHashEquals,
  validateRoomIdFormat,
  type TogetherRoomDoc,
} from "@/lib/together/roomServer";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> }
) {
  try {
    assertTogetherEnabled();
    const { roomId: rawRoomId } = await context.params;
    const roomId = validateRoomIdFormat(rawRoomId);

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const joinToken = typeof body?.joinToken === "string" ? body.joinToken.trim() : "";
    if (!joinToken || joinToken.length < 16 || joinToken.length > 128) {
      return NextResponse.json(
        { error: "Valid joinToken is required.", code: "INVALID_JOIN_TOKEN" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const guestName = sanitizeDisplayName(body?.displayName, "Partner");
    const db = getTogetherDb();
    const roomRef = db.collection("togetherRooms").doc(roomId);
    const candidateJoinHash = hashJoinCapability(roomId, joinToken);

    const guestId = generateGuestId();
    const guestToken = generateCapabilityToken();
    const guestTokenHash = hashGuestCapability(roomId, guestId, guestToken);
    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);

    let updatedRoom: TogetherRoomDoc | null = null;

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) {
        throw new TogetherRoomError("Room not found.", 404, "ROOM_NOT_FOUND");
      }

      const room = snap.data() as TogetherRoomDoc;

      if (!timingSafeHashEquals(candidateJoinHash, room.joinTokenHash)) {
        throw new TogetherRoomError("Invalid room invite link.", 403, "INVALID_JOIN_TOKEN");
      }

      if (isRoomExpired(room, nowMs)) {
        throw new TogetherRoomError("This room has expired.", 410, "ROOM_EXPIRED");
      }

      const existingMembers = room.members ?? {};
      const currentCount = Object.keys(existingMembers).length;
      if (currentCount >= MAX_ROOM_GUESTS) {
        throw new TogetherRoomError(
          `Room is full (maximum ${MAX_ROOM_GUESTS} guests).`,
          409,
          "ROOM_FULL"
        );
      }

      const nextMembers = {
        ...existingMembers,
        [guestId]: {
          guestId,
          displayName: guestName,
          role: "guest" as const,
          tokenHash: guestTokenHash,
          joinedAt: nowTs,
        },
      };

      const nextVersion = Number(room.version ?? 1) + 1;

      tx.update(roomRef, {
        members: nextMembers,
        memberCount: currentCount + 1,
        version: nextVersion,
        updatedAt: nowTs,
      });

      updatedRoom = {
        ...room,
        members: nextMembers,
        memberCount: currentCount + 1,
        version: nextVersion,
        updatedAt: nowTs,
      };
    });

    if (!updatedRoom) {
      throw new TogetherRoomError("Could not join room.", 500, "JOIN_FAILED");
    }

    return NextResponse.json(
      {
        room: serializeRoomForGuest(roomId, updatedRoom, guestId),
        guestCredentials: {
          guestId,
          guestToken,
          displayName: guestName,
          role: "guest",
        },
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    console.error("Together room join error:", err);
    return NextResponse.json(
      { error: "Failed to join room." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
