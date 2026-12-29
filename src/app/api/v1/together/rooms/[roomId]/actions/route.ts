// ============================================================
// POST /api/v1/together/rooms/[roomId]/actions — Transactional Room Actions
// Supports: ADD_ITEM, REMOVE_ITEM, COPY_PARTNER_ITEM, SWIPE_BATCH (5 per write)
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  MAX_ROOM_ACTIONS,
  NO_STORE_HEADERS,
  SWIPE_BATCH_SIZE,
  TogetherRoomError,
  assertGuestAuthorized,
  assertTogetherEnabled,
  buildTogetherErrorResponse,
  computeRoomMatches,
  extractGuestCredentials,
  getTogetherDb,
  isRoomClosed,
  isRoomExpired,
  serializeRoomForGuest,
  validateActionId,
  validateRoomIdFormat,
  type TogetherRoomDoc,
} from "@/lib/together/roomServer";
import {
  computeRetryAfterSeconds,
  enforceAtomicRateLimit,
  MAX_JSON_BODY_BYTES,
  readBoundedJsonBody,
} from "@/lib/security/rateLimiter";

const VALID_ITEM_ID = /^[^/]{1,150}$/;
const VALID_GUEST_ID = /^[A-Za-z0-9_-]{4,64}$/;
const ADD_ITEM_ALLOWED_KEYS = new Set([
  "actionId",
  "type",
  "itemId",
  "mode",
  "qty",
  "delta",
  "guestId",
  "merchantId",
]);

type AddItemMode = "set" | "increment";

type RoomActionType =
  | "ADD_ITEM"
  | "REMOVE_ITEM"
  | "COPY_PARTNER_ITEM"
  | "SWIPE_BATCH"
  | "CLOSE_ROOM"
  | "REMOVE_GUEST";

interface SwipeEntry {
  itemId: string;
  decision: "like" | "pass";
}

function parseSwipeBatch(rawSwipes: unknown, finalBatch: boolean): SwipeEntry[] {
  if (!Array.isArray(rawSwipes)) {
    throw new TogetherRoomError("swipes must be an array.", 400, "INVALID_SWIPE_BATCH");
  }

  const seen = new Set<string>();
  const parsed: SwipeEntry[] = [];
  for (const entry of rawSwipes) {
    if (!entry || typeof entry !== "object") {
      throw new TogetherRoomError("Invalid swipe item.", 400, "INVALID_SWIPE_BATCH");
    }
    const itemId = typeof (entry as Record<string, unknown>).itemId === "string"
      ? String((entry as Record<string, unknown>).itemId).trim()
      : "";
    const decision = (entry as Record<string, unknown>).decision;
    if (!VALID_ITEM_ID.test(itemId) || (decision !== "like" && decision !== "pass")) {
      throw new TogetherRoomError("Invalid swipe itemId or decision.", 400, "INVALID_SWIPE_BATCH");
    }
    if (seen.has(itemId)) {
      throw new TogetherRoomError("Duplicate itemId in swipe batch.", 400, "INVALID_SWIPE_BATCH");
    }
    seen.add(itemId);
    parsed.push({ itemId, decision });
  }

  if (parsed.length === 0 || parsed.length > SWIPE_BATCH_SIZE) {
    throw new TogetherRoomError(
      `Swipe batch must contain between 1 and ${SWIPE_BATCH_SIZE} items.`,
      400,
      "INVALID_SWIPE_BATCH"
    );
  }

  if (!finalBatch && parsed.length !== SWIPE_BATCH_SIZE) {
    throw new TogetherRoomError(
      `Swipes must be batched in groups of ${SWIPE_BATCH_SIZE} (or mark finalBatch: true for the final remaining cards).`,
      400,
      "SWIPE_BATCH_TOO_SMALL"
    );
  }

  return parsed;
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> }
) {
  try {
    assertTogetherEnabled();
    const { roomId: rawRoomId } = await context.params;
    const roomId = validateRoomIdFormat(rawRoomId);
    const { guestId, guestToken } = extractGuestCredentials(request);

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
      scope: "together:rooms:actions",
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

    // Prevent spoofing another guest via request body
    if (
      body.guestId !== undefined &&
      (typeof body.guestId !== "string" || body.guestId.trim() !== guestId)
    ) {
      throw new TogetherRoomError(
        "Guest identity mismatch: cannot act on behalf of another guest.",
        403,
        "GUEST_IMPERSONATION_BLOCKED"
      );
    }

    const actionId = validateActionId(body?.actionId);
    const type = body?.type as RoomActionType;
    if (
      type !== "ADD_ITEM" &&
      type !== "REMOVE_ITEM" &&
      type !== "COPY_PARTNER_ITEM" &&
      type !== "SWIPE_BATCH" &&
      type !== "CLOSE_ROOM" &&
      type !== "REMOVE_GUEST"
    ) {
      throw new TogetherRoomError("Unsupported room action type.", 400, "INVALID_ACTION_TYPE");
    }

    // Pre-validate action payload outside transaction
    let targetItemId = "";
    let addItemMode: AddItemMode = "set";
    let targetQty = 1;
    let targetDelta = 1;
    let sourceGuestId = "";
    let targetGuestId = "";
    let swipeEntries: SwipeEntry[] = [];

    if (type === "ADD_ITEM") {
      // Strict top-level key allowlist for ADD_ITEM (AUD-17c / TWP-009)
      const unknownKeys = Object.keys(body).filter((k) => !ADD_ITEM_ALLOWED_KEYS.has(k));
      if (unknownKeys.length > 0) {
        throw new TogetherRoomError(
          `Unknown field(s) in ADD_ITEM payload: ${unknownKeys.join(", ")}.`,
          400,
          "UNKNOWN_ACTION_FIELDS"
        );
      }

      targetItemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
      if (!VALID_ITEM_ID.test(targetItemId)) {
        throw new TogetherRoomError("Valid itemId is required.", 400, "INVALID_ITEM_ID");
      }

      const rawMode = body.mode;
      if (rawMode === undefined || rawMode === "set") {
        addItemMode = "set";
        if (body.delta !== undefined) {
          throw new TogetherRoomError(
            "delta is not allowed when mode is 'set'; provide qty instead.",
            400,
            "INVALID_QTY"
          );
        }
        if (body.qty === undefined) {
          targetQty = 1;
        } else {
          if (
            typeof body.qty !== "number" ||
            !Number.isInteger(body.qty) ||
            body.qty < 1 ||
            body.qty > 10
          ) {
            throw new TogetherRoomError(
              "qty must be an integer between 1 and 10.",
              400,
              "INVALID_QTY"
            );
          }
          targetQty = body.qty;
        }
      } else if (rawMode === "increment") {
        addItemMode = "increment";
        if (body.qty !== undefined) {
          throw new TogetherRoomError(
            "qty is not allowed when mode is 'increment'; provide delta instead.",
            400,
            "INVALID_QTY"
          );
        }
        if (
          typeof body.delta !== "number" ||
          !Number.isInteger(body.delta) ||
          body.delta < 1 ||
          body.delta > 10
        ) {
          throw new TogetherRoomError(
            "delta must be an integer between 1 and 10.",
            400,
            "INVALID_QTY"
          );
        }
        targetDelta = body.delta;
      } else {
        throw new TogetherRoomError(
          "Invalid mode for ADD_ITEM. Must be 'set' or 'increment'.",
          400,
          "INVALID_ADD_MODE"
        );
      }
    } else if (type === "REMOVE_ITEM") {
      targetItemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
      if (!VALID_ITEM_ID.test(targetItemId)) {
        throw new TogetherRoomError("Valid itemId is required.", 400, "INVALID_ITEM_ID");
      }
    } else if (type === "COPY_PARTNER_ITEM") {
      targetItemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
      sourceGuestId = typeof body.sourceGuestId === "string" ? body.sourceGuestId.trim() : "";
      if (!VALID_ITEM_ID.test(targetItemId) || !sourceGuestId) {
        throw new TogetherRoomError(
          "Valid itemId and sourceGuestId are required.",
          400,
          "INVALID_COPY_PAYLOAD"
        );
      }
      if (sourceGuestId === guestId) {
        throw new TogetherRoomError(
          "Choose a partner's dish to copy.",
          400,
          "CANNOT_COPY_SELF"
        );
      }
    } else if (type === "SWIPE_BATCH") {
      swipeEntries = parseSwipeBatch(body.swipes, body.finalBatch === true);
    } else if (type === "REMOVE_GUEST") {
      targetGuestId = typeof body.targetGuestId === "string" ? body.targetGuestId.trim() : "";
      if (!VALID_GUEST_ID.test(targetGuestId)) {
        throw new TogetherRoomError("Valid targetGuestId is required.", 400, "INVALID_TARGET_GUEST");
      }
      if (targetGuestId === guestId) {
        throw new TogetherRoomError(
          "Host cannot remove themselves; use CLOSE_ROOM instead.",
          400,
          "CANNOT_REMOVE_HOST"
        );
      }
    }

    const roomRef = db.collection("togetherRooms").doc(roomId);
    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);

    let resultRoom: TogetherRoomDoc | null = null;
    let deduplicated = false;

    await db.runTransaction(async (tx) => {
      const roomSnap = await tx.get(roomRef);
      if (!roomSnap.exists) {
        throw new TogetherRoomError("Room not found.", 404, "ROOM_NOT_FOUND");
      }

      const room = roomSnap.data() as TogetherRoomDoc;

      // Cross-merchant tampering guard if caller supplied merchantId
      if (
        body.merchantId !== undefined &&
        (typeof body.merchantId !== "string" || body.merchantId.trim() !== room.merchantId)
      ) {
        throw new TogetherRoomError(
          "Merchant mismatch for this room.",
          403,
          "MERCHANT_SCOPE_MISMATCH"
        );
      }

      if (isRoomClosed(room)) {
        throw new TogetherRoomError("This room has been closed by the host.", 410, "ROOM_CLOSED");
      }

      const callerMember = assertGuestAuthorized(roomId, room, guestId, guestToken);

      if (isRoomExpired(room, nowMs)) {
        throw new TogetherRoomError("This room has expired.", 410, "ROOM_EXPIRED");
      }

      const processed = Array.isArray(room.processedActionIds) ? room.processedActionIds : [];
      if (processed.includes(actionId)) {
        // Idempotent replay — zero writes, zero actionCount bump
        deduplicated = true;
        resultRoom = room;
        return;
      }

      const isHostModerationAction = type === "CLOSE_ROOM" || type === "REMOVE_GUEST";

      if (isHostModerationAction) {
        if (callerMember.role !== "host") {
          throw new TogetherRoomError(
            "Only the room host can perform this action.",
            403,
            "HOST_ONLY_ACTION"
          );
        }

        const nextProcessed = [...processed, actionId].slice(-MAX_ROOM_ACTIONS);
        const nextVersion = Number(room.version ?? 1) + 1;

        if (type === "CLOSE_ROOM") {
          tx.update(roomRef, {
            closedAt: nowTs,
            closedBy: guestId,
            expiresAt: nowTs,
            joinTokenHash: "",
            processedActionIds: nextProcessed,
            version: nextVersion,
            updatedAt: nowTs,
          });
          resultRoom = {
            ...room,
            closedAt: nowTs,
            closedBy: guestId,
            expiresAt: nowTs,
            joinTokenHash: "",
            processedActionIds: nextProcessed,
            version: nextVersion,
            updatedAt: nowTs,
          };
          return;
        }

        // REMOVE_GUEST: bypasses MAX_ROOM_ACTIONS (AUD-18a), deletes guest + their items & swipes
        const existingMembers = { ...(room.members ?? {}) };
        if (!existingMembers[targetGuestId]) {
          throw new TogetherRoomError("Target guest not found in room.", 404, "GUEST_NOT_FOUND");
        }
        delete existingMembers[targetGuestId];

        const nextItems = { ...(room.items ?? {}) };
        for (const [selKey, sel] of Object.entries(nextItems)) {
          if (sel.guestId === targetGuestId) {
            delete nextItems[selKey];
          }
        }

        const nextSwipes: Record<string, Record<string, "like" | "pass">> = {
          ...(room.swipes ?? {}),
        };
        delete nextSwipes[targetGuestId];

        const nextMatches = computeRoomMatches(nextSwipes);
        const nextMemberCount = Object.keys(existingMembers).length;

        tx.update(roomRef, {
          members: existingMembers,
          memberCount: nextMemberCount,
          items: nextItems,
          swipes: nextSwipes,
          matches: nextMatches,
          processedActionIds: nextProcessed,
          version: nextVersion,
          updatedAt: nowTs,
        });

        resultRoom = {
          ...room,
          members: existingMembers,
          memberCount: nextMemberCount,
          items: nextItems,
          swipes: nextSwipes,
          matches: nextMatches,
          processedActionIds: nextProcessed,
          version: nextVersion,
          updatedAt: nowTs,
        };
        return;
      }

      const currentActionCount = Number(room.actionCount ?? 0);
      if (currentActionCount >= MAX_ROOM_ACTIONS) {
        const roomExpiresMs =
          typeof room.expiresAt?.toMillis === "function" ? room.expiresAt.toMillis() : nowMs + 60_000;
        throw new TogetherRoomError(
          `Room action limit (${MAX_ROOM_ACTIONS}) reached.`,
          429,
          "ROOM_ACTION_LIMIT_REACHED",
          computeRetryAfterSeconds(roomExpiresMs, nowMs)
        );
      }

      // Perform ALL Firestore reads BEFORE writes
      const nextItems = { ...(room.items ?? {}) };
      const nextSwipes: Record<string, Record<string, "like" | "pass">> = {
        ...(room.swipes ?? {}),
      };

      if (type === "ADD_ITEM") {
        const menuRef = db.doc(`merchants/${room.merchantId}/menus/${targetItemId}`);
        const menuSnap = await tx.get(menuRef);
        if (!menuSnap.exists || menuSnap.data()?.isAvailable !== true) {
          throw new TogetherRoomError(
            "Menu item is not available at this restaurant.",
            400,
            "ITEM_UNAVAILABLE_OR_WRONG_MERCHANT"
          );
        }
        const m = menuSnap.data()!;
        const ourPrice = Number(m.ourPrice);
        if (!Number.isFinite(ourPrice) || ourPrice < 0) {
          throw new TogetherRoomError("Invalid menu item price.", 400, "INVALID_MENU_PRICE");
        }
        const selectionKey = `${guestId}:${targetItemId}`;
        const existingSelection = nextItems[selectionKey];
        let nextQty = targetQty;
        if (addItemMode === "increment") {
          const existingQty = existingSelection?.qty ?? 0;
          nextQty = existingQty + targetDelta;
          if (nextQty > 10) {
            throw new TogetherRoomError(
              "Maximum quantity per item is 10.",
              400,
              "MAX_ITEM_QTY_EXCEEDED"
            );
          }
        }
        nextItems[selectionKey] = {
          selectionKey,
          guestId,
          itemId: targetItemId,
          name: String(m.name),
          ourPrice,
          qty: nextQty,
          copiedFromGuestId: existingSelection?.copiedFromGuestId ?? null,
          updatedAt: nowTs,
        };
      } else if (type === "REMOVE_ITEM") {
        const selectionKey = `${guestId}:${targetItemId}`;
        if (!nextItems[selectionKey]) {
          throw new TogetherRoomError(
            "Selection not found for this guest.",
            404,
            "SELECTION_NOT_FOUND"
          );
        }
        delete nextItems[selectionKey];
      } else if (type === "COPY_PARTNER_ITEM") {
        const sourceKey = `${sourceGuestId}:${targetItemId}`;
        const partnerSelection = nextItems[sourceKey];
        if (!partnerSelection) {
          throw new TogetherRoomError(
            "Partner selection not found in this room.",
            404,
            "PARTNER_SELECTION_NOT_FOUND"
          );
        }
        const menuRef = db.doc(`merchants/${room.merchantId}/menus/${targetItemId}`);
        const menuSnap = await tx.get(menuRef);
        if (!menuSnap.exists || menuSnap.data()?.isAvailable !== true) {
          throw new TogetherRoomError(
            "This item is currently unavailable at the restaurant.",
            400,
            "ITEM_UNAVAILABLE_OR_WRONG_MERCHANT"
          );
        }
        const m = menuSnap.data()!;
        const selectionKey = `${guestId}:${targetItemId}`;
        const existingQty = nextItems[selectionKey]?.qty ?? 0;
        nextItems[selectionKey] = {
          selectionKey,
          guestId,
          itemId: targetItemId,
          name: String(m.name),
          ourPrice: Number(m.ourPrice),
          qty: Math.min(10, existingQty + 1),
          copiedFromGuestId: sourceGuestId,
          updatedAt: nowTs,
        };
      } else if (type === "SWIPE_BATCH") {
        const menuRefs = swipeEntries.map((entry) =>
          db.doc(`merchants/${room.merchantId}/menus/${entry.itemId}`)
        );
        const menuSnaps = await Promise.all(menuRefs.map((ref) => tx.get(ref)));
        const unavailableItemIds: string[] = [];
        for (let i = 0; i < menuSnaps.length; i++) {
          const snap = menuSnaps[i];
          if (!snap.exists || snap.data()?.isAvailable !== true) {
            unavailableItemIds.push(swipeEntries[i].itemId);
          }
        }
        if (unavailableItemIds.length > 0) {
          throw new TogetherRoomError(
            "One or more menu items are not available at this restaurant.",
            400,
            "ITEM_UNAVAILABLE_OR_WRONG_MERCHANT",
            undefined,
            undefined,
            { unavailableItemIds }
          );
        }
        const guestSwipeMap = { ...(nextSwipes[guestId] ?? {}) };
        for (const entry of swipeEntries) {
          guestSwipeMap[entry.itemId] = entry.decision;
        }
        nextSwipes[guestId] = guestSwipeMap;
      }

      const nextMatches = computeRoomMatches(nextSwipes);
      const nextProcessed = [...processed, actionId].slice(-MAX_ROOM_ACTIONS);
      const nextVersion = Number(room.version ?? 1) + 1;
      const nextActionCount = currentActionCount + 1;

      tx.update(roomRef, {
        items: nextItems,
        swipes: nextSwipes,
        matches: nextMatches,
        processedActionIds: nextProcessed,
        version: nextVersion,
        actionCount: nextActionCount,
        updatedAt: nowTs,
      });

      resultRoom = {
        ...room,
        items: nextItems,
        swipes: nextSwipes,
        matches: nextMatches,
        processedActionIds: nextProcessed,
        version: nextVersion,
        actionCount: nextActionCount,
        updatedAt: nowTs,
      };
    });

    if (!resultRoom) {
      throw new TogetherRoomError("Action could not be completed.", 500, "ACTION_FAILED");
    }

    return NextResponse.json(
      {
        room: serializeRoomForGuest(roomId, resultRoom, guestId),
        deduplicated,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      return buildTogetherErrorResponse(err);
    }
    console.error("Together room action error:", err);
    return NextResponse.json(
      { error: "Failed to process room action." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
