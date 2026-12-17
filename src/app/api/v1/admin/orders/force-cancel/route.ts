// ============================================================
// POST /api/v1/admin/orders/force-cancel
// Module 6 / Phase 1 Batch 2 & 3 — Atomic dual-rider release during pending handoff + outbox
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import {
  readRiderCapacitySnapshotTx,
  readTwoRidersCapacitySortedTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import {
  enqueueNotificationOutboxTx,
  flushOutboxNotification,
  writeDispatchEventTx,
} from "@/lib/dispatch/outbox";
import { resolveOrderAlertLocksBestEffort } from "@/lib/dispatch/alerts";
import {
  readCouponRollbackSnapshotTx,
  writeCouponRollbackTx,
} from "@/lib/promotions/CouponRepository";
import type { CreateNotificationParams } from "@/lib/notify/createNotification";

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    const { orderId, reason } = await request.json();

    if (!orderId || typeof orderId !== "string" || orderId.includes("/") || orderId.includes("..")) {
      return NextResponse.json({ error: "orderId is required" }, { status: 400 });
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);

    const txResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists) {
        return { kind: "not_found" as const };
      }

      const orderData = snap.data()!;
      const previousStatus = String(orderData.status || "");

      if (previousStatus === "cancelled") {
        return { kind: "noop" as const, previousStatus };
      }

      const merchantId = typeof orderData.merchantId === "string" ? orderData.merchantId : undefined;
      const primaryRiderUid =
        typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;

      const handoff =
        orderData.handoff && typeof orderData.handoff === "object"
          ? (orderData.handoff as Record<string, unknown>)
          : null;
      const pendingToRiderUid =
        previousStatus === "out_for_delivery" &&
        handoff?.status === "PENDING" &&
        typeof handoff.toRiderId === "string" &&
        handoff.toRiderId.trim().length > 0 &&
        handoff.toRiderId.trim() !== primaryRiderUid
          ? handoff.toRiderId.trim()
          : null;

      const shouldReleasePrimary = previousStatus === "out_for_delivery" && primaryRiderUid !== null;

      let primarySnap = null;
      let pendingToSnap = null;
      if (shouldReleasePrimary && pendingToRiderUid) {
        const pair = await readTwoRidersCapacitySortedTx(
          tx,
          db,
          primaryRiderUid,
          pendingToRiderUid,
          merchantId,
          merchantId
        );
        primarySnap = pair.first;
        pendingToSnap = pair.second;
      } else if (shouldReleasePrimary) {
        primarySnap = await readRiderCapacitySnapshotTx(tx, db, primaryRiderUid, merchantId);
      } else if (pendingToRiderUid) {
        pendingToSnap = await readRiderCapacitySnapshotTx(tx, db, pendingToRiderUid, merchantId);
      }
      const couponRollbackSnap = await readCouponRollbackSnapshotTx(tx, db, orderData);

      const nowTs = Timestamp.now();
      const orderUpdate: Record<string, unknown> = {
        status: "cancelled",
        custodyState: null,
        cancelledByAdmin: admin.uid,
        cancellationReason: reason || "Force cancelled by admin",
        updatedAt: nowTs,
        updatedBy: admin.uid,
      };

      if (handoff?.status === "PENDING") {
        orderUpdate["handoff.status"] = "CANCELLED";
        orderUpdate["handoff.cancelledAt"] = nowTs;
        orderUpdate["handoff.cancelledBy"] = admin.uid;
      }

      writeCouponRollbackTx(tx, couponRollbackSnap, orderUpdate, nowTs);
      tx.update(orderRef, orderUpdate);

      if (primarySnap && primaryRiderUid) {
        writeReleasedRiderSlotTx(tx, db, {
          riderUid: primaryRiderUid,
          riderExists: primarySnap.riderExists,
          currentOrderIds: primarySnap.currentOrderIds,
          orderId,
          wasSeeded: primarySnap.wasSeeded,
          actorUid: admin.uid,
          currentDeliverFirstOrderId: primarySnap.riderData?.deliverFirstOrderId,
        });
      }

      if (pendingToSnap && pendingToRiderUid) {
        writeReleasedRiderSlotTx(tx, db, {
          riderUid: pendingToRiderUid,
          riderExists: pendingToSnap.riderExists,
          currentOrderIds: pendingToSnap.currentOrderIds,
          orderId,
          wasSeeded: pendingToSnap.wasSeeded,
          actorUid: admin.uid,
          currentDeliverFirstOrderId: pendingToSnap.riderData?.deliverFirstOrderId,
        });
      }

      const eventId = writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: merchantId ?? null,
        eventType: "ORDER_FORCE_CANCELLED",
        actorUid: admin.uid,
        actorRole: "super_admin",
        fromRiderId: primaryRiderUid,
        toRiderId: pendingToRiderUid,
        reason: reason || null,
      });

      const notification: CreateNotificationParams | null =
        typeof orderData.userId === "string" && orderData.userId
          ? {
              userId: orderData.userId,
              type: "order.cancelled",
              title: "Order Cancelled",
              body: `Your order #${orderId.slice(-8).toUpperCase()} has been cancelled.${reason ? ` Reason: ${reason}` : ""}`,
              link: `/order/${orderId}`,
              metadata: { orderId, reason: reason || null },
            }
          : null;

      if (notification) {
        enqueueNotificationOutboxTx(tx, db, { eventId, notification });
      }

      return {
        kind: "cancelled" as const,
        previousStatus,
        outboxEventId: notification ? eventId : null,
        notification,
      };
    });

    if (txResult.kind === "not_found") {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    if (txResult.kind === "noop") {
      return NextResponse.json({
        success: true,
        status: "noop",
        orderId,
        previousStatus: txResult.previousStatus,
      });
    }

    await writeAuditLog({
      actorUid: admin.uid,
      action: "order.force-cancel",
      targetPath: `orders/${orderId}`,
      beforeState: { status: txResult.previousStatus },
      afterState: { status: "cancelled", reason: reason || null },
    });

    if (txResult.outboxEventId && txResult.notification) {
      await flushOutboxNotification(txResult.outboxEventId, txResult.notification);
    }

    await resolveOrderAlertLocksBestEffort(
      db,
      orderId,
      admin.uid,
      ["ready_unclaimed", "rider_offline", "handoff_stuck"],
      "Order force-cancelled by admin"
    );

    return NextResponse.json({
      success: true,
      orderId,
      previousStatus: txResult.previousStatus,
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
