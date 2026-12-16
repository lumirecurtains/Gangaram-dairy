import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import {
  checkIdempotencyReplayTx,
  extractIdempotencyKey,
  parseJsonObject,
  validateIdValue,
  writeIdempotencyCompletedTx,
} from "@/lib/dispatch/dispatchServer";
import { resolveActorRoleLabel, writeDispatchEventTx } from "@/lib/dispatch/outbox";
import { resolveOrderAlertLocksBestEffort } from "@/lib/dispatch/alerts";

const OPERATION = "dispatch:handoff-cancel";

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    if (!user.isRider && !user.isHotelAdmin && !user.isSuperAdmin) {
      return NextResponse.json(
        { error: "Forbidden: unauthorized role for handoff cancellation" },
        { status: 403 }
      );
    }

    const idempotencyKey = extractIdempotencyKey(request);
    const body = await parseJsonObject(request);
    const orderId = validateIdValue(body.orderId, "orderId");
    const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "Cancelled";

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);
    const nowMs = Date.now();

    type CancelOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | { kind: "noop"; response: Record<string, unknown> }
      | { kind: "cancelled"; response: Record<string, unknown>; fromRiderId: string; toRiderId: string };

    const outcome = await db.runTransaction<CancelOutcome>(async (tx) => {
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
      const handoff =
        orderData.handoff && typeof orderData.handoff === "object"
          ? (orderData.handoff as Record<string, unknown>)
          : null;

      if (!handoff) {
        return {
          kind: "noop",
          response: { success: true, status: "noop", orderId, custodyState: orderData.custodyState ?? null },
        };
      }

      const fromRiderId =
        typeof handoff.fromRiderId === "string" ? handoff.fromRiderId.trim() : "";
      const toRiderId = typeof handoff.toRiderId === "string" ? handoff.toRiderId.trim() : "";

      const isParticipantRider =
        user.isRider && (user.uid === toRiderId || user.uid === fromRiderId);
      const isAuthorizedShopAdmin =
        user.isHotelAdmin && isValidMerchantId(user.merchantId) && user.merchantId === orderMerchantId;

      if (!user.isSuperAdmin && !isAuthorizedShopAdmin && !isParticipantRider) {
        throw new DispatchClaimError(
          "FORBIDDEN",
          "Forbidden: cannot cancel another branch's or rider's handoff",
          403
        );
      }

      if (handoff.status !== "PENDING") {
        return {
          kind: "noop",
          response: {
            success: true,
            status: "noop",
            orderId,
            custodyState: orderData.custodyState ?? "PICKED_UP_IN_TRANSIT",
          },
        };
      }

      const toRiderSnap = await readRiderCapacitySnapshotTx(
        tx,
        db,
        toRiderId,
        orderMerchantId ?? undefined
      );

      const nowTs = Timestamp.now();
      tx.update(orderRef, {
        custodyState: "PICKED_UP_IN_TRANSIT",
        "handoff.status": "CANCELLED",
        "handoff.cancelledAt": nowTs,
        "handoff.cancelledBy": user.uid,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      const releasedTo = writeReleasedRiderSlotTx(tx, db, {
        riderUid: toRiderId,
        riderExists: toRiderSnap.riderExists,
        currentOrderIds: toRiderSnap.currentOrderIds,
        orderId,
        wasSeeded: toRiderSnap.wasSeeded,
        actorUid: user.uid,
      });

      writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: orderMerchantId,
        eventType: "HANDOFF_CANCELLED",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        fromRiderId,
        toRiderId,
        reason,
      });

      const response: Record<string, unknown> = {
        success: true,
        status: "updated",
        orderId,
        custodyState: "PICKED_UP_IN_TRANSIT",
        retainedRiderId: fromRiderId,
        releasedRiderId: toRiderId,
        releasedRiderActiveOrderCount: releasedTo ? releasedTo.activeOrderCount : null,
      };

      writeIdempotencyCompletedTx(tx, db, {
        uid: user.uid,
        key: idempotencyKey,
        operation: OPERATION,
        fingerprint: orderId,
        result: response,
        nowMs,
      });

      return { kind: "cancelled", response, fromRiderId, toRiderId };
    });

    if (outcome.kind === "cancelled") {
      await writeAuditLog({
        actorUid: user.uid,
        action: "dispatch.handoff.cancel",
        targetPath: `orders/${orderId}`,
        beforeState: { custodyState: "HANDOFF_PENDING", toRiderId: outcome.toRiderId },
        afterState: {
          custodyState: "PICKED_UP_IN_TRANSIT",
          riderId: outcome.fromRiderId,
          reason,
        },
      });
      await resolveOrderAlertLocksBestEffort(
        db,
        orderId,
        user.uid,
        ["handoff_stuck"],
        "Pending physical handoff cancelled"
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
