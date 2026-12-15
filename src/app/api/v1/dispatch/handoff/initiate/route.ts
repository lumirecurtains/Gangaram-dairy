import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  readTwoRidersCapacitySortedTx,
  writeReservedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import {
  HANDOFF_TTL_MS,
  generateHandoffCode,
  resolveOrderCustodyState,
} from "@/lib/dispatch/handoff";
import {
  assertDispatcherForOrder,
  assertTargetRiderEligibleForOrder,
  checkIdempotencyReplayTx,
  extractIdempotencyKey,
  parseJsonObject,
  validateIdValue,
  validateMandatoryReason,
  writeIdempotencyCompletedTx,
} from "@/lib/dispatch/dispatchServer";
import {
  enqueueNotificationOutboxTx,
  flushOutboxNotification,
  resolveActorRoleLabel,
  writeDispatchEventTx,
} from "@/lib/dispatch/outbox";
import type { CreateNotificationParams } from "@/lib/notify/createNotification";

const OPERATION = "dispatch:handoff-initiate";

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json(
        { error: "Forbidden: Hotel Admin or Super Admin access required" },
        { status: 403 }
      );
    }

    const idempotencyKey = extractIdempotencyKey(request);
    const body = await parseJsonObject(request);
    const orderId = validateIdValue(body.orderId, "orderId");
    const toRiderUid = validateIdValue(body.toRiderUid, "toRiderUid");
    const reason = validateMandatoryReason(body.reason, 5);
    const crossZoneOverride = body.crossZoneOverride === true;

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);
    const nowMs = Date.now();
    const { code: handoffCode, codeHash: handoffCodeHash } = generateHandoffCode();

    type InitiateOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | {
          kind: "initiated";
          response: Record<string, unknown>;
          fromRiderId: string;
          isCrossZoneOverride: boolean;
          outboxEventId: string | null;
          notification: CreateNotificationParams | null;
        };

    const outcome = await db.runTransaction<InitiateOutcome>(async (tx) => {
      const [idemSnap, orderSnap] = await Promise.all([tx.get(idemRef), tx.get(orderRef)]);

      const replay = checkIdempotencyReplayTx({
        idemSnap,
        operation: OPERATION,
        fingerprint: `${orderId}:${toRiderUid}`,
      });
      if (replay) {
        return { kind: "replay", response: replay };
      }

      if (!orderSnap.exists) {
        throw new DispatchClaimError("NOT_FOUND", "Order not found", 404);
      }

      const orderData = orderSnap.data()!;
      const orderMerchantId = isValidMerchantId(orderData.merchantId)
        ? String(orderData.merchantId)
        : null;
      assertDispatcherForOrder(user, orderMerchantId);

      if (orderData.status !== "out_for_delivery") {
        throw new DispatchClaimError(
          "INVALID_STATUS",
          `Cannot initiate handoff: order is in '${orderData.status}' state, expected 'out_for_delivery'`,
          400
        );
      }

      const fromRiderId =
        typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;
      if (!fromRiderId) {
        throw new DispatchClaimError("NO_CURRENT_RIDER", "Order has no assigned rider", 400);
      }
      if (fromRiderId === toRiderUid) {
        throw new DispatchClaimError(
          "SAME_RIDER",
          "Cannot initiate handoff to the same rider",
          400
        );
      }

      const custodyState = resolveOrderCustodyState(orderData);
      if (custodyState === "HANDOFF_PENDING") {
        throw new DispatchClaimError(
          "HANDOFF_ALREADY_PENDING",
          "A physical handoff is already pending for this order",
          409
        );
      }
      if (custodyState !== "PICKED_UP_IN_TRANSIT") {
        throw new DispatchClaimError(
          "PRE_PICKUP_USE_REASSIGN",
          "Order has not been picked up yet; use direct reassign instead",
          409
        );
      }

      const [merchantSnap, riders] = await Promise.all([
        tx.get(db.collection("merchants").doc(orderMerchantId!)),
        readTwoRidersCapacitySortedTx(
          tx,
          db,
          fromRiderId,
          toRiderUid,
          orderMerchantId!,
          orderMerchantId!
        ),
      ]);

      const merchantData = merchantSnap.exists
        ? ((merchantSnap.data() as Record<string, unknown>) ?? null)
        : null;

      const { isCrossZoneOverride } = assertTargetRiderEligibleForOrder({
        user,
        riderSnapshot: riders.second,
        merchantData,
        orderMerchantId: orderMerchantId!,
        orderId,
        crossZoneOverride,
        reason,
        nowMs,
      });

      const nowTs = Timestamp.now();
      const expiresAtTs = Timestamp.fromMillis(nowMs + HANDOFF_TTL_MS);

      tx.update(orderRef, {
        custodyState: "HANDOFF_PENDING",
        handoff: {
          status: "PENDING",
          fromRiderId,
          toRiderId: toRiderUid,
          initiatedBy: user.uid,
          reason,
          handoffCodeHash,
          failedAttempts: 0,
          initiatedAt: nowTs,
          expiresAt: expiresAtTs,
        },
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      // Reserve Rider B immediately while Rider A retains active slot until handoff confirms
      const reservedTo = writeReservedRiderSlotTx(tx, db, {
        riderUid: toRiderUid,
        currentOrderIds: riders.second.currentOrderIds,
        orderId,
        wasSeeded: riders.second.wasSeeded,
        actorUid: user.uid,
      });

      const eventId = writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: orderMerchantId,
        eventType: "HANDOFF_INITIATED",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        fromRiderId,
        toRiderId: toRiderUid,
        reason,
        crossZoneOverride: isCrossZoneOverride,
        metadata: { expiresAtMs: nowMs + HANDOFF_TTL_MS },
      });

      const notification: CreateNotificationParams = {
        userId: toRiderUid,
        type: "rider.assigned",
        title: "Physical Handoff Requested",
        body: `Confirm physical pickup handoff for order #${orderId.slice(-8).toUpperCase()}.`,
        link: "/driver",
        metadata: { orderId, fromRiderId },
      };
      enqueueNotificationOutboxTx(tx, db, { eventId, notification });

      const response: Record<string, unknown> = {
        success: true,
        status: "updated",
        orderId,
        custodyState: "HANDOFF_PENDING",
        fromRiderId,
        toRiderId: toRiderUid,
        handoffCode,
        expiresAt: new Date(nowMs + HANDOFF_TTL_MS).toISOString(),
        toRiderActiveOrderCount: reservedTo.activeOrderCount,
        toRiderEffectiveMaxActiveOrders: riders.second.effectiveMaxActiveOrders,
      };

      writeIdempotencyCompletedTx(tx, db, {
        uid: user.uid,
        key: idempotencyKey,
        operation: OPERATION,
        fingerprint: `${orderId}:${toRiderUid}`,
        result: response,
        nowMs,
      });

      return {
        kind: "initiated",
        response,
        fromRiderId,
        isCrossZoneOverride,
        outboxEventId: eventId,
        notification,
      };
    });

    if (outcome.kind === "initiated") {
      await writeAuditLog({
        actorUid: user.uid,
        action: "dispatch.handoff.initiate",
        targetPath: `orders/${orderId}`,
        beforeState: { riderId: outcome.fromRiderId, custodyState: "PICKED_UP_IN_TRANSIT" },
        afterState: {
          custodyState: "HANDOFF_PENDING",
          fromRiderId: outcome.fromRiderId,
          toRiderId: toRiderUid,
          reason,
          crossZoneOverride: outcome.isCrossZoneOverride,
        },
      });
      if (outcome.outboxEventId && outcome.notification) {
        await flushOutboxNotification(outcome.outboxEventId, outcome.notification);
      }
    }

    return NextResponse.json(outcome.response);
  } catch (err: unknown) {
    if (err instanceof DispatchClaimError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
