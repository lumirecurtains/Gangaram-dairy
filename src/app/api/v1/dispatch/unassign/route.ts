import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import { resolveOrderCustodyState } from "@/lib/dispatch/handoff";
import {
  assertDispatcherForOrder,
  checkIdempotencyReplayTx,
  extractIdempotencyKey,
  parseJsonObject,
  validateIdValue,
  validateMandatoryReason,
  writeIdempotencyCompletedTx,
} from "@/lib/dispatch/dispatchServer";
import { resolveActorRoleLabel, writeDispatchEventTx } from "@/lib/dispatch/outbox";
import { resolveOrderAlertLocksBestEffort } from "@/lib/dispatch/alerts";

const OPERATION = "dispatch:unassign";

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
    const reason = validateMandatoryReason(body.reason, 5);

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);
    const nowMs = Date.now();

    type UnassignOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | { kind: "unassigned"; response: Record<string, unknown>; previousRiderId: string };

    const outcome = await db.runTransaction<UnassignOutcome>(async (tx) => {
      const [idemSnap, orderSnap] = await Promise.all([tx.get(idemRef), tx.get(orderRef)]);

      const replay = checkIdempotencyReplayTx({
        idemSnap,
        operation: OPERATION,
        fingerprint: orderId,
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
          `Cannot unassign: order is in '${orderData.status}' state, expected 'out_for_delivery'`,
          400
        );
      }

      const custodyState = resolveOrderCustodyState(orderData);
      if (custodyState === "PICKED_UP_IN_TRANSIT") {
        throw new DispatchClaimError(
          "PICKED_UP_UNASSIGN_BLOCKED",
          "Cannot unassign order back to ready after physical pickup. Use two-step handoff instead.",
          409
        );
      }
      if (custodyState === "HANDOFF_PENDING") {
        throw new DispatchClaimError(
          "HANDOFF_IN_PROGRESS",
          "Cancel the pending physical handoff before attempting unassignment",
          409
        );
      }

      const previousRiderId =
        typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;
      if (!previousRiderId) {
        throw new DispatchClaimError("NO_CURRENT_RIDER", "Order has no assigned rider", 400);
      }

      const [merchantSnap, riderSnap] = await Promise.all([
        tx.get(db.collection("merchants").doc(orderMerchantId!)),
        readRiderCapacitySnapshotTx(tx, db, previousRiderId, orderMerchantId!),
      ]);
      const merchantData = merchantSnap.exists
        ? ((merchantSnap.data() as Record<string, unknown>) ?? null)
        : null;
      const liveGroupId =
        typeof merchantData?.dispatchGroupId === "string" &&
        merchantData.dispatchGroupId.trim().length > 0
          ? merchantData.dispatchGroupId.trim()
          : null;
      const nextVersion = Number(orderData.assignmentVersion || 0) + 1;

      tx.update(orderRef, {
        status: "ready",
        riderId: null,
        custodyState: null,
        pickupConfirmedAt: null,
        pickupConfirmedBy: null,
        handoff: null,
        dispatchGroupId: liveGroupId,
        assignmentVersion: nextVersion,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      const released = writeReleasedRiderSlotTx(tx, db, {
        riderUid: previousRiderId,
        riderExists: riderSnap.riderExists,
        currentOrderIds: riderSnap.currentOrderIds,
        orderId,
        wasSeeded: riderSnap.wasSeeded,
        actorUid: user.uid,
        currentDeliverFirstOrderId: riderSnap.riderData?.deliverFirstOrderId,
      });

      writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: orderMerchantId,
        eventType: "PRE_PICKUP_UNASSIGNED",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        fromRiderId: previousRiderId,
        reason,
        metadata: { assignmentVersion: nextVersion },
      });

      const response: Record<string, unknown> = {
        success: true,
        status: "updated",
        orderId,
        previousRiderId,
        currentStatus: "ready",
        previousRiderActiveOrderCount: released ? released.activeOrderCount : null,
        assignmentVersion: nextVersion,
      };

      writeIdempotencyCompletedTx(tx, db, {
        uid: user.uid,
        key: idempotencyKey,
        operation: OPERATION,
        fingerprint: orderId,
        result: response,
        nowMs,
      });

      return { kind: "unassigned", response, previousRiderId };
    });

    if (outcome.kind === "unassigned") {
      await writeAuditLog({
        actorUid: user.uid,
        action: "dispatch.unassign",
        targetPath: `orders/${orderId}`,
        beforeState: { status: "out_for_delivery", riderId: outcome.previousRiderId },
        afterState: { status: "ready", riderId: null, reason },
      });
      await resolveOrderAlertLocksBestEffort(
        db,
        orderId,
        user.uid,
        ["rider_offline", "handoff_stuck"],
        "Order unassigned from rider back to ready"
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
