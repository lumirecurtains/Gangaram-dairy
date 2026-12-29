// ============================================================
// GET /api/v1/together/rooms/[roomId] — Explicit Room Fetch/Refresh
// TWP-005, TWP-010, AUD-04, AUD-14 — Strict 4-step verified-identity order:
//   Step 1: Structural validation (0 Firestore reads/writes)
//   Step 2: Pre-room-read IP / anon_global + K=4 Global spillover limiter
//   Step 3: Single room read, closed/expired check & cryptographic auth (0 guest counter writes on fail)
//   Step 4: Verified per-guest quota ([guestRef] only, K=0)
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import {
  NO_STORE_HEADERS,
  TogetherRoomError,
  assertGuestAuthorized,
  assertTogetherEnabled,
  buildTogetherErrorResponse,
  extractGuestCredentials,
  getTogetherDb,
  isRoomClosed,
  isRoomExpired,
  serializeRoomForGuest,
  validateRoomIdFormat,
  type TogetherRoomDoc,
} from "@/lib/together/roomServer";
import { enforceAtomicRateLimit } from "@/lib/security/rateLimiter";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> }
) {
  try {
    // Step 1 — Structural Validation (0 Firestore reads/writes)
    assertTogetherEnabled();
    const { roomId: rawRoomId } = await context.params;
    const roomId = validateRoomIdFormat(rawRoomId);
    const { guestId, guestToken } = extractGuestCredentials(request);

    const db = getTogetherDb();

    // Step 2 — Pre-Room-Read IP / anon_global + K=4 Global Spillover Limiter
    const ipRl = await enforceAtomicRateLimit({
      request,
      scope: "together:rooms:read",
      db,
    });
    if (!ipRl.allowed) {
      return NextResponse.json(
        {
          error: ipRl.error,
          code: ipRl.code,
          ...(ipRl.retryAfterSeconds !== null
            ? { retryAfterSeconds: ipRl.retryAfterSeconds }
            : {}),
        },
        { status: ipRl.status, headers: { ...NO_STORE_HEADERS, ...ipRl.headers } }
      );
    }

    // Step 3 — Single Room Read & Cryptographic Verification (0 per-guest writes on 404/410/403)
    const snap = await db.collection("togetherRooms").doc(roomId).get();
    if (!snap.exists) {
      throw new TogetherRoomError("Room not found.", 404, "ROOM_NOT_FOUND");
    }

    const room = snap.data() as TogetherRoomDoc;

    if (isRoomClosed(room)) {
      throw new TogetherRoomError("This room has been closed by the host.", 410, "ROOM_CLOSED");
    }

    if (isRoomExpired(room)) {
      throw new TogetherRoomError("This room has expired.", 410, "ROOM_EXPIRED");
    }

    const verifiedMember = assertGuestAuthorized(roomId, room, guestId, guestToken);

    // Step 4 — Verified Per-Guest Quota ([guestRef] only, K=0 — zero global doc hit)
    const guestRl = await enforceAtomicRateLimit({
      scope: "together:room-read:guest",
      guestId: `${roomId}:${verifiedMember.guestId}`,
      db,
    });
    if (!guestRl.allowed) {
      return NextResponse.json(
        {
          error: guestRl.error,
          code: guestRl.code,
          ...(guestRl.retryAfterSeconds !== null
            ? { retryAfterSeconds: guestRl.retryAfterSeconds }
            : {}),
        },
        { status: guestRl.status, headers: { ...NO_STORE_HEADERS, ...guestRl.headers } }
      );
    }

    return NextResponse.json(
      { room: serializeRoomForGuest(roomId, room, verifiedMember.guestId) },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      return buildTogetherErrorResponse(err);
    }
    console.error("Together room fetch error:", err);
    return NextResponse.json(
      { error: "Failed to load room." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
