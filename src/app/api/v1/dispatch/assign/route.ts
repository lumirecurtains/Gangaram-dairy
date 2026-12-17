import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  readRiderCapacitySnapshotTx,
  writeReservedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import {
  assertDispatcherForOrder,
  assertTargetRiderEligibleForOrder,
  checkIdempotencyReplayTx,
  extractIdempotencyKey,
  parseJsonObject,
  validateIdValue,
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

const OPERATION = "dispatch:assign";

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
    const riderUid = validateIdValue(body.riderUid, "riderUid");
    const reason = typeof body.reason === "string" ? body.reason.trim() : undefined;
    const crossZoneOverride = body.crossZoneOverride === true;

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);
    const nowMs = Date.now();

    type AssignOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | { kind: "noop"; response: Record<string, unknown> }
      | {
          kind: "assigned";
          response: Record<string, unknown>;
          merchantId: string;
          isCrossZoneOverride: boolean;
          outboxEventId: string | null;
          notification: CreateNotificationParams | null;
        };

    const outcome = await db.runTransaction<AssignOutcome>(async (tx) => {
      const [idemSnap, orderSnap, riderSnap] = await Promise.all([
        tx.get(idemRef),
        tx.get(orderRef),
        readRiderCapacitySnapshotTx(tx, db, riderUid),
      ]);

      const replay = checkIdempotencyReplayTx({
        idemSnap,
        operation: OPERATION,
        fingerprint: `${orderId}:${riderUid}`,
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

      const merchantSnap = await tx.get(db.collection("merchants").doc(orderMerchantId!));
      const merchantData = merchantSnap.exists
        ? ((merchantSnap.data() as Record<string, unknown>) ?? null)
        : null;

      if (orderData.status === "out_for_delivery" && orderData.riderId === riderUid) {
        return {
          kind: "noop",
          response: {
            status: "noop",
            orderId,
            riderId: riderUid,
            currentStatus: orderData.status,
            custodyState: orderData.custodyState ?? "ASSIGNED_AT_SHOP",
          },
        };
      }

      if (orderData.status !== "ready") {
        throw new DispatchClaimError(
          "INVALID_STATUS",
          `Cannot assign order: order is in '${orderData.status}' state, expected 'ready'`,
          400
        );
      }

      if (orderData.riderId && orderData.riderId !== riderUid) {
        throw new DispatchClaimError(
          "ALREADY_ASSIGNED",
          "Order is already assigned to another rider; use reassign or handoff",
          409
        );
      }

      const { isCrossZoneOverride } = assertTargetRiderEligibleForOrder({
        user,
        riderSnapshot: riderSnap,
        merchantData,
        orderMerchantId: orderMerchantId!,
        orderId,
        crossZoneOverride,
        reason,
        nowMs,
      });

      const liveGroupId =
        typeof merchantData?.dispatchGroupId === "string" &&
        merchantData.dispatchGroupId.trim().length > 0
          ? merchantData.dispatchGroupId.trim()
          : null;
      const nextVersion = Number(orderData.assignmentVersion || 0) + 1;

      tx.update(orderRef, {
        riderId: riderUid,
        status: "out_for_delivery",
        custodyState: "ASSIGNED_AT_SHOP",
        pickupConfirmedAt: null,
        pickupConfirmedBy: null,
        handoff: null,
        dispatchGroupId: liveGroupId,
        assignmentVersion: nextVersion,
        assignedAt: FieldValue.serverTimestamp(),
        assignmentSource: "MANUAL_ASSIGN",
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      const reserved = writeReservedRiderSlotTx(tx, db, {
        riderUid,
        currentOrderIds: riderSnap.currentOrderIds,
        orderId,
        wasSeeded: riderSnap.wasSeeded,
        actorUid: user.uid,
      });

      const eventId = writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: orderMerchantId,
        eventType: "MANUAL_ASSIGNED",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        toRiderId: riderUid,
        reason: reason || null,
        crossZoneOverride: isCrossZoneOverride,
        metadata: { assignmentVersion: nextVersion, dispatchGroupId: liveGroupId },
      });

      const notification: CreateNotificationParams | null =
        typeof orderData.userId === "string" && orderData.userId
          ? {
              userId: orderData.userId,
              type: "rider.assigned",
              title: "Delivery Partner Assigned",
              body: "A delivery partner has been assigned to your order.",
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
        riderId: riderUid,
        currentStatus: "out_for_delivery",
        custodyState: "ASSIGNED_AT_SHOP",
        activeOrderCount: reserved.activeOrderCount,
        effectiveMaxActiveOrders: riderSnap.effectiveMaxActiveOrders,
        assignmentVersion: nextVersion,
        crossZoneOverride: isCrossZoneOverride,
      };

      writeIdempotencyCompletedTx(tx, db, {
        uid: user.uid,
        key: idempotencyKey,
        operation: OPERATION,
        fingerprint: `${orderId}:${riderUid}`,
        result: response,
        nowMs,
      });

      return {
        kind: "assigned",
        response,
        merchantId: orderMerchantId!,
        isCrossZoneOverride,
        outboxEventId: notification ? eventId : null,
        notification,
      };
    });

    if (outcome.kind === "assigned") {
      await writeAuditLog({
        actorUid: user.uid,
        action: outcome.isCrossZoneOverride
          ? "dispatch.assign.cross-zone"
          : "dispatch.assign",
        targetPath: `orders/${orderId}`,
        beforeState: { status: "ready", riderId: null },
        afterState: {
          status: "out_for_delivery",
          riderId: riderUid,
          merchantId: outcome.merchantId,
          crossZoneOverride: outcome.isCrossZoneOverride,
          reason: reason || null,
        },
      });
      if (outcome.outboxEventId && outcome.notification) {
        await flushOutboxNotification(outcome.outboxEventId, outcome.notification);
      }
      await resolveOrderAlertLocksBestEffort(
        db,
        orderId,
        user.uid,
        ["ready_unclaimed"],
        "Order manually assigned to rider"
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
