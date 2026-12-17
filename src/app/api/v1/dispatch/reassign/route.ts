import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  readTwoRidersCapacitySortedTx,
  writeReleasedRiderSlotTx,
  writeReservedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import { resolveOrderCustodyState } from "@/lib/dispatch/handoff";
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
import { resolveOrderAlertLocksBestEffort } from "@/lib/dispatch/alerts";
import type { CreateNotificationParams } from "@/lib/notify/createNotification";

const OPERATION = "dispatch:reassign";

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

    type ReassignOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | { kind: "noop"; response: Record<string, unknown> }
      | {
          kind: "reassigned";
          response: Record<string, unknown>;
          fromRiderId: string;
          isCrossZoneOverride: boolean;
          outboxEventId: string | null;
          notification: CreateNotificationParams | null;
        };

    const outcome = await db.runTransaction<ReassignOutcome>(async (tx) => {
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
          `Cannot reassign: order is in '${orderData.status}' state, expected 'out_for_delivery'`,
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
        return {
          kind: "noop",
          response: {
            status: "noop",
            orderId,
            riderId: toRiderUid,
            currentStatus: orderData.status,
          },
        };
      }

      const custodyState = resolveOrderCustodyState(orderData);
      if (custodyState === "PICKED_UP_IN_TRANSIT") {
        throw new DispatchClaimError(
          "HANDOFF_REQUIRED",
          "Order has already been picked up physically. Initiate a two-step physical handoff instead.",
          409
        );
      }
      if (custodyState === "HANDOFF_PENDING") {
        throw new DispatchClaimError(
          "HANDOFF_IN_PROGRESS",
          "A physical handoff is already pending for this order",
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

      const nextVersion = Number(orderData.assignmentVersion || 0) + 1;
      tx.update(orderRef, {
        riderId: toRiderUid,
        custodyState: "ASSIGNED_AT_SHOP",
        pickupConfirmedAt: null,
        pickupConfirmedBy: null,
        handoff: null,
        assignmentVersion: nextVersion,
        assignedAt: FieldValue.serverTimestamp(),
        assignmentSource: "MANUAL_REASSIGN",
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      writeReleasedRiderSlotTx(tx, db, {
        riderUid: fromRiderId,
        riderExists: riders.first.riderExists,
        currentOrderIds: riders.first.currentOrderIds,
        orderId,
        wasSeeded: riders.first.wasSeeded,
        actorUid: user.uid,
        currentDeliverFirstOrderId: riders.first.riderData?.deliverFirstOrderId,
      });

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
        eventType: "PRE_PICKUP_REASSIGNED",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        fromRiderId,
        toRiderId: toRiderUid,
        reason,
        crossZoneOverride: isCrossZoneOverride,
        metadata: { assignmentVersion: nextVersion },
      });

      const notification: CreateNotificationParams | null =
        typeof orderData.userId === "string" && orderData.userId
          ? {
              userId: orderData.userId,
              type: "rider.assigned",
              title: "Delivery Partner Updated",
              body: "A delivery partner has been reassigned to your order.",
              link: `/track/${orderId}`,
              metadata: { orderId },
            }
          : null;

      if (notification) {
        enqueueNotificationOutboxTx(tx, db, { eventId, notification });
      }

      const response: Record<string, unknown> = {
        success: true,
        status: "updated",
        orderId,
        fromRiderId,
        toRiderId: toRiderUid,
        currentStatus: "out_for_delivery",
        custodyState: "ASSIGNED_AT_SHOP",
        toRiderActiveOrderCount: reservedTo.activeOrderCount,
        assignmentVersion: nextVersion,
        crossZoneOverride: isCrossZoneOverride,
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
        kind: "reassigned",
        response,
        fromRiderId,
        isCrossZoneOverride,
        outboxEventId: notification ? eventId : null,
        notification,
      };
    });

    if (outcome.kind === "reassigned") {
      await writeAuditLog({
        actorUid: user.uid,
        action: outcome.isCrossZoneOverride
          ? "dispatch.reassign.cross-zone"
          : "dispatch.reassign",
        targetPath: `orders/${orderId}`,
        beforeState: { riderId: outcome.fromRiderId, custodyState: "ASSIGNED_AT_SHOP" },
        afterState: {
          riderId: toRiderUid,
          custodyState: "ASSIGNED_AT_SHOP",
          reason,
          crossZoneOverride: outcome.isCrossZoneOverride,
        },
      });
      if (outcome.outboxEventId && outcome.notification) {
        await flushOutboxNotification(outcome.outboxEventId, outcome.notification);
      }
      await resolveOrderAlertLocksBestEffort(
        db,
        orderId,
        user.uid,
        ["rider_offline"],
        "Order reassigned to online rider"
      );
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
