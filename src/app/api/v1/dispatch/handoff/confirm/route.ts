import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId, timestampToMillis } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  readRiderCapacitySnapshotTx,
  readTwoRidersCapacitySortedTx,
  writeReleasedRiderSlotTx,
  writeReservedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import {
  MAX_HANDOFF_CODE_ATTEMPTS,
  verifyHandoffCode,
} from "@/lib/dispatch/handoff";
import {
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

const OPERATION = "dispatch:handoff-confirm";

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    if (!user.isRider && !user.isHotelAdmin && !user.isSuperAdmin) {
      return NextResponse.json(
        { error: "Forbidden: unauthorized role for handoff confirmation" },
        { status: 403 }
      );
    }

    const idempotencyKey = extractIdempotencyKey(request);
    const body = await parseJsonObject(request);
    const orderId = validateIdValue(body.orderId, "orderId");
    const handoffCode = typeof body.handoffCode === "string" ? body.handoffCode.trim() : "";
    const custodyVerifiedReason =
      typeof body.custodyVerifiedReason === "string" ? body.custodyVerifiedReason.trim() : "";

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);
    const nowMs = Date.now();

    type ConfirmOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | { kind: "noop"; response: Record<string, unknown> }
      | { kind: "expired" }
      | { kind: "invalid_code"; remaining: number }
      | {
          kind: "confirmed";
          response: Record<string, unknown>;
          fromRiderId: string;
          toRiderId: string;
          adminOverride: boolean;
          outboxEventId: string | null;
          notification: CreateNotificationParams | null;
        };

    const outcome = await db.runTransaction<ConfirmOutcome>(async (tx) => {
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
        throw new DispatchClaimError("NO_HANDOFF", "No physical handoff exists for this order", 400);
      }

      const fromRiderId =
        typeof handoff.fromRiderId === "string" ? handoff.fromRiderId.trim() : "";
      const toRiderId = typeof handoff.toRiderId === "string" ? handoff.toRiderId.trim() : "";

      const isTargetRider = user.isRider && user.uid === toRiderId;
      const isAuthorizedShopAdmin =
        user.isHotelAdmin && isValidMerchantId(user.merchantId) && user.merchantId === orderMerchantId;
      const isAdminOverride = user.isSuperAdmin || isAuthorizedShopAdmin;

      if (!isTargetRider && !isAdminOverride) {
        throw new DispatchClaimError(
          "FORBIDDEN",
          "Forbidden: only the receiving rider or authorized admin can confirm handoff",
          403
        );
      }

      // Already confirmed: idempotent noop prevents releasing Rider A twice or reserving Rider B twice
      if (handoff.status === "CONFIRMED" && orderData.riderId === toRiderId) {
        return {
          kind: "noop",
          response: {
            success: true,
            status: "noop",
            orderId,
            riderId: toRiderId,
            custodyState: orderData.custodyState ?? "PICKED_UP_IN_TRANSIT",
          },
        };
      }

      if (handoff.status !== "PENDING" || orderData.status !== "out_for_delivery") {
        throw new DispatchClaimError(
          "HANDOFF_NOT_PENDING",
          `Cannot confirm handoff: handoff is '${String(handoff.status)}'`,
          409
        );
      }

      const expiresAtMs = timestampToMillis(handoff.expiresAt);
      if (expiresAtMs !== null && nowMs > expiresAtMs) {
        const toRiderSnap = await readRiderCapacitySnapshotTx(
          tx,
          db,
          toRiderId,
          orderMerchantId ?? undefined
        );
        const nowTs = Timestamp.now();
        tx.update(orderRef, {
          custodyState: "PICKED_UP_IN_TRANSIT",
          "handoff.status": "EXPIRED",
          "handoff.cancelledAt": nowTs,
          "handoff.cancelledBy": "system:expired",
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: user.uid,
        });
        writeReleasedRiderSlotTx(tx, db, {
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
          eventType: "HANDOFF_EXPIRED",
          actorUid: user.uid,
          actorRole: resolveActorRoleLabel(user),
          fromRiderId,
          toRiderId,
        });
        return { kind: "expired" };
      }

      // Admin override requires explicit verified reason; Rider requires valid 4-digit code
      const usingAdminOverride = isAdminOverride && !isTargetRider;
      if (usingAdminOverride) {
        validateMandatoryReason(custodyVerifiedReason, 5);
      } else {
        const failedAttempts = Number(handoff.failedAttempts ?? 0);
        if (failedAttempts >= MAX_HANDOFF_CODE_ATTEMPTS) {
          throw new DispatchClaimError(
            "HANDOFF_CODE_LOCKED",
            "Too many invalid handoff code attempts. Cancel and re-initiate handoff.",
            429
          );
        }
        const storedHash =
          typeof handoff.handoffCodeHash === "string" ? handoff.handoffCodeHash : "";
        if (!verifyHandoffCode(handoffCode, storedHash)) {
          const nextAttempts = failedAttempts + 1;
          tx.update(orderRef, {
            "handoff.failedAttempts": FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          });
          return {
            kind: "invalid_code",
            remaining: MAX_HANDOFF_CODE_ATTEMPTS - nextAttempts,
          };
        }
      }

      const riders = await readTwoRidersCapacitySortedTx(
        tx,
        db,
        fromRiderId,
        toRiderId,
        orderMerchantId ?? undefined,
        orderMerchantId ?? undefined
      );

      const nextVersion = Number(orderData.assignmentVersion || 0) + 1;
      const nowTs = Timestamp.now();

      tx.update(orderRef, {
        riderId: toRiderId,
        custodyState: "PICKED_UP_IN_TRANSIT",
        assignmentVersion: nextVersion,
        assignmentSource: "HANDOFF",
        "handoff.status": "CONFIRMED",
        "handoff.confirmedAt": nowTs,
        "handoff.confirmedBy": user.uid,
        ...(usingAdminOverride ? { "handoff.custodyVerifiedReason": custodyVerifiedReason } : {}),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      const releasedFrom = writeReleasedRiderSlotTx(tx, db, {
        riderUid: fromRiderId,
        riderExists: riders.first.riderExists,
        currentOrderIds: riders.first.currentOrderIds,
        orderId,
        wasSeeded: riders.first.wasSeeded,
        actorUid: user.uid,
        currentDeliverFirstOrderId: riders.first.riderData?.deliverFirstOrderId,
      });

      const reservedTo = writeReservedRiderSlotTx(tx, db, {
        riderUid: toRiderId,
        currentOrderIds: riders.second.currentOrderIds,
        orderId,
        wasSeeded: riders.second.wasSeeded,
        actorUid: user.uid,
      });

      const eventId = writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: orderMerchantId,
        eventType: "HANDOFF_CONFIRMED",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        fromRiderId,
        toRiderId,
        reason: usingAdminOverride ? custodyVerifiedReason : null,
        metadata: { assignmentVersion: nextVersion, adminOverride: usingAdminOverride },
      });

      const notification: CreateNotificationParams | null =
        typeof orderData.userId === "string" && orderData.userId
          ? {
              userId: orderData.userId,
              type: "rider.assigned",
              title: "Delivery Partner Updated",
              body: "A new delivery partner has taken over your order and is on the way.",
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
        toRiderId,
        riderId: toRiderId,
        custodyState: "PICKED_UP_IN_TRANSIT",
        fromRiderActiveOrderCount: releasedFrom ? releasedFrom.activeOrderCount : null,
        toRiderActiveOrderCount: reservedTo.activeOrderCount,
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

      return {
        kind: "confirmed",
        response,
        fromRiderId,
        toRiderId,
        adminOverride: usingAdminOverride,
        outboxEventId: notification ? eventId : null,
        notification,
      };
    });

    if (outcome.kind === "expired") {
      await resolveOrderAlertLocksBestEffort(
        db,
        orderId,
        user.uid,
        ["handoff_stuck"],
        "Pending physical handoff expired"
      );
      return NextResponse.json(
        { error: "Physical handoff expired; target rider reservation released", code: "HANDOFF_EXPIRED" },
        { status: 409 }
      );
    }

    if (outcome.kind === "invalid_code") {
      return NextResponse.json(
        {
          error: `Invalid handoff code. ${outcome.remaining} attempts remaining.`,
          code: "INVALID_HANDOFF_CODE",
        },
        { status: 400 }
      );
    }

    if (outcome.kind === "confirmed") {
      await writeAuditLog({
        actorUid: user.uid,
        action: "dispatch.handoff.confirm",
        targetPath: `orders/${orderId}`,
        beforeState: { riderId: outcome.fromRiderId, custodyState: "HANDOFF_PENDING" },
        afterState: {
          riderId: outcome.toRiderId,
          custodyState: "PICKED_UP_IN_TRANSIT",
          adminOverride: outcome.adminOverride,
        },
      });
      if (outcome.outboxEventId && outcome.notification) {
        await flushOutboxNotification(outcome.outboxEventId, outcome.notification);
      }
      await resolveOrderAlertLocksBestEffort(
        db,
        orderId,
        user.uid,
        ["handoff_stuck", "rider_offline"],
        "Physical handoff confirmed"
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
