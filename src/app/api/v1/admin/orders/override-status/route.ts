// ============================================================
// POST /api/v1/admin/orders/override-status
// Module 6 / Phase 1 Batch 2 & 3 — Atomic dual-rider release during pending handoff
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
import { writeDispatchEventTx } from "@/lib/dispatch/outbox";
import { resolveOrderAlertLocksBestEffort } from "@/lib/dispatch/alerts";
import {
  readCouponRollbackSnapshotTx,
  writeCouponRollbackTx,
} from "@/lib/promotions/CouponRepository";

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    const { orderId, newStatus } = await request.json();

    if (
      !orderId ||
      typeof orderId !== "string" ||
      orderId.includes("/") ||
      orderId.includes("..") ||
      !newStatus ||
      typeof newStatus !== "string"
    ) {
      return NextResponse.json({ error: "orderId and newStatus are required" }, { status: 400 });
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

      if (previousStatus === newStatus) {
        return { kind: "noop" as const, previousStatus };
      }

      const merchantId = typeof orderData.merchantId === "string" ? orderData.merchantId : undefined;
      const leavingActive = previousStatus === "out_for_delivery" && newStatus !== "out_for_delivery";
      const primaryRiderUid =
        leavingActive && typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;

      const handoff =
        orderData.handoff && typeof orderData.handoff === "object"
          ? (orderData.handoff as Record<string, unknown>)
          : null;
      const pendingToRiderUid =
        leavingActive &&
        handoff?.status === "PENDING" &&
        typeof handoff.toRiderId === "string" &&
        handoff.toRiderId.trim().length > 0 &&
        handoff.toRiderId.trim() !== primaryRiderUid
          ? handoff.toRiderId.trim()
          : null;

      let primarySnap = null;
      let pendingToSnap = null;
      if (primaryRiderUid && pendingToRiderUid) {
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
      } else if (primaryRiderUid) {
        primarySnap = await readRiderCapacitySnapshotTx(tx, db, primaryRiderUid, merchantId);
      } else if (pendingToRiderUid) {
        pendingToSnap = await readRiderCapacitySnapshotTx(tx, db, pendingToRiderUid, merchantId);
      }
      const couponRollbackSnap =
        newStatus === "cancelled" || newStatus === "refunded"
          ? await readCouponRollbackSnapshotTx(tx, db, orderData)
          : null;

      const nowTs = Timestamp.now();
      const updatePayload: Record<string, unknown> = {
        status: newStatus,
        updatedAt: nowTs,
        updatedBy: admin.uid,
      };
      if (leavingActive) {
        updatePayload.custodyState = null;
        if (handoff?.status === "PENDING") {
          updatePayload["handoff.status"] = "CANCELLED";
          updatePayload["handoff.cancelledAt"] = nowTs;
          updatePayload["handoff.cancelledBy"] = admin.uid;
        }
      }

      writeCouponRollbackTx(tx, couponRollbackSnap, updatePayload, nowTs);
      tx.update(orderRef, updatePayload);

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

      writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: merchantId ?? null,
        eventType: "ORDER_STATUS_OVERRIDDEN",
        actorUid: admin.uid,
        actorRole: "super_admin",
        fromRiderId: primaryRiderUid,
        toRiderId: pendingToRiderUid,
        metadata: { previousStatus, newStatus },
      });

      return { kind: "updated" as const, previousStatus };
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
        currentStatus: newStatus,
      });
    }

    await writeAuditLog({
      actorUid: admin.uid,
      action: "order.override-status",
      targetPath: `orders/${orderId}`,
      beforeState: { status: txResult.previousStatus },
      afterState: { status: newStatus },
    });

    const prefixesToResolve: Array<"ready_unclaimed" | "rider_offline" | "handoff_stuck"> =
      newStatus === "ready"
        ? ["rider_offline", "handoff_stuck"]
        : newStatus === "out_for_delivery"
          ? ["ready_unclaimed"]
          : ["ready_unclaimed", "rider_offline", "handoff_stuck"];

    await resolveOrderAlertLocksBestEffort(
      db,
      orderId,
      admin.uid,
      prefixesToResolve,
      `Order status overridden to ${newStatus}`
    );

    return NextResponse.json({
      success: true,
      orderId,
      previousStatus: txResult.previousStatus,
      currentStatus: newStatus,
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
