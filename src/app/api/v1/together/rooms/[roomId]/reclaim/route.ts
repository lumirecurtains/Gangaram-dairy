// ============================================================
// POST /api/v1/together/rooms/[roomId]/reclaim — Dual-Factor Guest Reclaim
// TWP-005, TWP-010, AUD-06, AUD-15, AUD-17c, AUD-18b
// Atomically rotates BOTH guestToken AND recoveryToken while keeping
// exact guestId & memberCount unchanged (succeeds even at 4/4 capacity).
// Host sessions are unconditionally forbidden from reclaim (AUD-06).
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  NO_STORE_HEADERS,
  TogetherRoomError,
  assertTogetherEnabled,
  buildTogetherErrorResponse,
  generateCapabilityToken,
  generateRecoveryToken,
  getTogetherDb,
  hashClientJoinKey,
  hashGuestCapability,
  hashJoinCapability,
  hashRecoveryCapability,
  isRoomClosed,
  isRoomExpired,
  isValidClientJoinKey,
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

const VALID_GUEST_ID = /^[A-Za-z0-9_-]{4,64}$/;

function toMillis(ts: unknown): number | null {
  if (!ts || typeof ts !== "object") return null;
  const rec = ts as { toMillis?: () => number; seconds?: number };
  if (typeof rec.toMillis === "function") {
    const ms = rec.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof rec.seconds === "number" && Number.isFinite(rec.seconds)) {
    return rec.seconds * 1000;
  }
  return null;
}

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

    // Strict 4-key allowlist (AUD-17c): ignore role, tokenHash, recoveryGeneration, memberCount, etc.
    const rawBody = parsedBody.body;
    const guestId = typeof rawBody.guestId === "string" ? rawBody.guestId.trim() : "";
    const clientJoinKey =
      typeof rawBody.clientJoinKey === "string" ? rawBody.clientJoinKey.trim() : "";
    const recoveryToken =
      typeof rawBody.recoveryToken === "string" ? rawBody.recoveryToken.trim() : "";
    const joinToken = typeof rawBody.joinToken === "string" ? rawBody.joinToken.trim() : "";

    if (!VALID_GUEST_ID.test(guestId) || !isValidClientJoinKey(clientJoinKey)) {
      return NextResponse.json(
        {
          error: "Valid guestId and clientJoinKey are required.",
          code: "INVALID_RECOVERY_REQUEST",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    // Dual-factor requirement: clientJoinKey alone MUST fail with 400 INVALID_RECOVERY_REQUEST
    if (!recoveryToken && !joinToken) {
      return NextResponse.json(
        {
          error: "Either recoveryToken or joinToken is required alongside clientJoinKey.",
          code: "INVALID_RECOVERY_REQUEST",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const roomRef = db.collection("togetherRooms").doc(roomId);
    const candidateJoinKeyHash = hashClientJoinKey(roomId, clientJoinKey);
    const candidateRecoveryHash = recoveryToken
      ? hashRecoveryCapability(roomId, guestId, recoveryToken)
      : "";
    const candidateJoinTokenHash = !recoveryToken && joinToken
      ? hashJoinCapability(roomId, joinToken)
      : "";

    const nextGuestToken = generateCapabilityToken();
    const nextRecoveryToken = generateRecoveryToken();
    const nextGuestTokenHash = hashGuestCapability(roomId, guestId, nextGuestToken);
    const nextRecoveryTokenHash = hashRecoveryCapability(roomId, guestId, nextRecoveryToken);
    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);

    let updatedRoom: TogetherRoomDoc | null = null;
    let nextGeneration = 1;
    let memberDisplayName = "Partner";

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) {
        throw new TogetherRoomError("Room not found.", 404, "ROOM_NOT_FOUND");
      }

      const room = snap.data() as TogetherRoomDoc;

      if (isRoomClosed(room)) {
        throw new TogetherRoomError("This room has been closed by the host.", 410, "ROOM_CLOSED");
      }

      if (isRoomExpired(room, nowMs)) {
        throw new TogetherRoomError("This room has expired.", 410, "ROOM_EXPIRED");
      }

      const existingMembers = room.members ?? {};
      const member = existingMembers[guestId];
      if (!member) {
        throw new TogetherRoomError("Guest is not a member of this room.", 403, "NOT_ROOM_MEMBER");
      }

      // Host isolation (AUD-06): unconditionally forbid host reclaim regardless of supplied credentials
      if (member.role === "host") {
        throw new TogetherRoomError(
          "Host sessions cannot be reclaimed.",
          403,
          "HOST_RECLAIM_FORBIDDEN"
        );
      }

      const recoveryExpiresMs = toMillis(member.recoveryExpiresAt);
      if (recoveryExpiresMs !== null && recoveryExpiresMs <= nowMs) {
        throw new TogetherRoomError(
          "Recovery credential has expired.",
          410,
          "RECOVERY_EXPIRED"
        );
      }

      if (!member.joinKeyHash || !timingSafeHashEquals(candidateJoinKeyHash, member.joinKeyHash)) {
        throw new TogetherRoomError(
          "Invalid recovery credentials.",
          403,
          "INVALID_RECOVERY_CREDENTIAL"
        );
      }

      // Dual-factor second verification
      if (recoveryToken) {
        if (
          !member.recoveryTokenHash ||
          !timingSafeHashEquals(candidateRecoveryHash, member.recoveryTokenHash)
        ) {
          throw new TogetherRoomError(
            "Invalid recovery credentials.",
            403,
            "INVALID_RECOVERY_CREDENTIAL"
          );
        }
      } else {
        if (
          !room.joinTokenHash ||
          !timingSafeHashEquals(candidateJoinTokenHash, room.joinTokenHash)
        ) {
          throw new TogetherRoomError(
            "Invalid recovery credentials.",
            403,
            "INVALID_RECOVERY_CREDENTIAL"
          );
        }
      }

      nextGeneration = Number(member.recoveryGeneration ?? 0) + 1;
      memberDisplayName = member.displayName;

      const nextMembers = {
        ...existingMembers,
        [guestId]: {
          ...member,
          role: "guest" as const,
          tokenHash: nextGuestTokenHash,
          recoveryTokenHash: nextRecoveryTokenHash,
          recoveryGeneration: nextGeneration,
        },
      };

      const nextVersion = Number(room.version ?? 1) + 1;
      // Preserve memberCount unchanged (succeeds even when memberCount === 4)
      const preservedMemberCount = Object.keys(existingMembers).length;

      tx.update(roomRef, {
        members: nextMembers,
        memberCount: preservedMemberCount,
        version: nextVersion,
        updatedAt: nowTs,
      });

      updatedRoom = {
        ...room,
        members: nextMembers,
        memberCount: preservedMemberCount,
        version: nextVersion,
        updatedAt: nowTs,
      };
    });

    if (!updatedRoom) {
      throw new TogetherRoomError("Could not reclaim guest session.", 500, "RECLAIM_FAILED");
    }

    return NextResponse.json(
      {
        room: serializeRoomForGuest(roomId, updatedRoom, guestId),
        guestCredentials: {
          guestId,
          guestToken: nextGuestToken,
          recoveryToken: nextRecoveryToken,
          recoveryGeneration: nextGeneration,
          displayName: memberDisplayName,
          role: "guest",
        },
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      return buildTogetherErrorResponse(err);
    }
    console.error("Together room reclaim error:", err);
    return NextResponse.json(
      { error: "Failed to reclaim room session." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
