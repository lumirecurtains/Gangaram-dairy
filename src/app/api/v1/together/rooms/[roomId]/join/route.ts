// ============================================================
// POST /api/v1/together/rooms/[roomId]/join — Atomic Guest Join
// TWP-005, TWP-010, AUD-18b — Enforces 16 KiB cap, atomic join
// rate limit, clientJoinKey dedup BEFORE capacity check, 4-participant
// cap (including host), and 256-bit recoveryToken issuance.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  MAX_ROOM_GUESTS,
  NO_STORE_HEADERS,
  ROOM_TTL_MS,
  TogetherRoomError,
  assertTogetherEnabled,
  buildTogetherErrorResponse,
  generateCapabilityToken,
  generateGuestId,
  generateRecoveryToken,
  getTogetherDb,
  hashClientJoinKey,
  hashGuestCapability,
  hashJoinCapability,
  hashRecoveryCapability,
  isRoomClosed,
  isRoomExpired,
  isValidClientJoinKey,
  sanitizeDisplayName,
  serializeRoomForGuest,
  timingSafeHashEquals,
  validateRoomIdFormat,
  type TogetherRoomDoc,
} from "@/lib/together/roomServer";
import {
  enforceAtomicRateLimit,
  MAX_JSON_BODY_BYTES,
  readBoundedJsonBody,
} from "@/lib/security/rateLimiter";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> }
) {
  try {
    assertTogetherEnabled();
    const { roomId: rawRoomId } = await context.params;
    const roomId = validateRoomIdFormat(rawRoomId);

    const parsedBody = await readBoundedJsonBody(request, MAX_JSON_BODY_BYTES);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error, code: parsedBody.code },
        { status: parsedBody.status, headers: NO_STORE_HEADERS }
      );
    }
    const body = parsedBody.body;

    const db = getTogetherDb();
    const rl = await enforceAtomicRateLimit({
      request,
      scope: "together:rooms:join",
      db,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: rl.error,
          code: rl.code,
          ...(rl.retryAfterSeconds !== null ? { retryAfterSeconds: rl.retryAfterSeconds } : {}),
        },
        { status: rl.status, headers: { ...NO_STORE_HEADERS, ...rl.headers } }
      );
    }

    const joinToken = typeof body?.joinToken === "string" ? body.joinToken.trim() : "";
    if (!joinToken || joinToken.length < 16 || joinToken.length > 128) {
      return NextResponse.json(
        { error: "Valid joinToken is required.", code: "INVALID_JOIN_TOKEN" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const clientJoinKey = typeof body?.clientJoinKey === "string" ? body.clientJoinKey.trim() : "";
    if (!isValidClientJoinKey(clientJoinKey)) {
      return NextResponse.json(
        {
          error: "A valid clientJoinKey (32-128 URL-safe characters) is required.",
          code: "INVALID_CLIENT_JOIN_KEY",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const guestName = sanitizeDisplayName(body?.displayName, "Partner");
    const roomRef = db.collection("togetherRooms").doc(roomId);
    const candidateJoinHash = hashJoinCapability(roomId, joinToken);
    const joinKeyHash = hashClientJoinKey(roomId, clientJoinKey);

    const guestId = generateGuestId();
    const guestToken = generateCapabilityToken();
    const recoveryToken = generateRecoveryToken();
    const guestTokenHash = hashGuestCapability(roomId, guestId, guestToken);
    const recoveryTokenHash = hashRecoveryCapability(roomId, guestId, recoveryToken);
    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);

    let updatedRoom: TogetherRoomDoc | null = null;

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) {
        throw new TogetherRoomError("Room not found.", 404, "ROOM_NOT_FOUND");
      }

      const room = snap.data() as TogetherRoomDoc;

      if (isRoomClosed(room)) {
        throw new TogetherRoomError("This room has been closed by the host.", 410, "ROOM_CLOSED");
      }

      if (!timingSafeHashEquals(candidateJoinHash, room.joinTokenHash)) {
        throw new TogetherRoomError("Invalid room invite link.", 403, "INVALID_JOIN_TOKEN");
      }

      if (isRoomExpired(room, nowMs)) {
        throw new TogetherRoomError("This room has expired.", 410, "ROOM_EXPIRED");
      }

      const existingMembers = room.members ?? {};

      // Scan joinKeyHash BEFORE capacity check: duplicate clientJoinKey -> 409 ALREADY_JOINED
      // (consumes 0 slots, NEVER leaks guestToken or recoveryToken)
      for (const existing of Object.values(existingMembers)) {
        if (
          existing.joinKeyHash &&
          timingSafeHashEquals(joinKeyHash, existing.joinKeyHash)
        ) {
          throw new TogetherRoomError(
            "You have already joined this room.",
            409,
            "ALREADY_JOINED",
            undefined,
            {
              existingGuestId: existing.guestId,
              existingDisplayName: existing.displayName,
              canReclaimWithInvite: true,
            }
          );
        }
      }

      const currentCount = Object.keys(existingMembers).length;
      if (currentCount >= MAX_ROOM_GUESTS) {
        throw new TogetherRoomError(
          `Room is full (maximum ${MAX_ROOM_GUESTS} participants including the host).`,
          409,
          "ROOM_FULL"
        );
      }

      const roomExpiresMs =
        typeof room.expiresAt?.toMillis === "function"
          ? room.expiresAt.toMillis()
          : nowMs + ROOM_TTL_MS;
      const boundedRecoveryExpiresAt = Timestamp.fromMillis(
        Math.min(roomExpiresMs, nowMs + ROOM_TTL_MS)
      );

      const nextMembers = {
        ...existingMembers,
        [guestId]: {
          guestId,
          displayName: guestName,
          role: "guest" as const,
          tokenHash: guestTokenHash,
          joinKeyHash,
          recoveryTokenHash,
          recoveryExpiresAt: boundedRecoveryExpiresAt,
          recoveryGeneration: 1,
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
          recoveryToken,
          displayName: guestName,
          role: "guest",
        },
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      return buildTogetherErrorResponse(err);
    }
    console.error("Together room join error:", err);
    return NextResponse.json(
      { error: "Failed to join room." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
