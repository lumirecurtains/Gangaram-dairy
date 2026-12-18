// ============================================================
// GET /api/v1/together/rooms/[roomId] — Explicit Room Fetch/Refresh
// Strictly one-shot read, capability-verified, zero polling.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import {
  NO_STORE_HEADERS,
  TogetherRoomError,
  assertGuestAuthorized,
  assertTogetherEnabled,
  extractGuestCredentials,
  getTogetherDb,
  isRoomExpired,
  serializeRoomForGuest,
  validateRoomIdFormat,
  type TogetherRoomDoc,
} from "@/lib/together/roomServer";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> }
) {
  try {
    assertTogetherEnabled();
    const { roomId: rawRoomId } = await context.params;
    const roomId = validateRoomIdFormat(rawRoomId);
    const { guestId, guestToken } = extractGuestCredentials(request);

    const db = getTogetherDb();
    const snap = await db.collection("togetherRooms").doc(roomId).get();
    if (!snap.exists) {
      throw new TogetherRoomError("Room not found.", 404, "ROOM_NOT_FOUND");
    }

    const room = snap.data() as TogetherRoomDoc;
    assertGuestAuthorized(roomId, room, guestId, guestToken);

    if (isRoomExpired(room)) {
      throw new TogetherRoomError("This room has expired.", 410, "ROOM_EXPIRED");
    }

    return NextResponse.json(
      { room: serializeRoomForGuest(roomId, room, guestId) },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: NO_STORE_HEADERS }
      );
    }
    console.error("Together room fetch error:", err);
    return NextResponse.json(
      { error: "Failed to load room." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
