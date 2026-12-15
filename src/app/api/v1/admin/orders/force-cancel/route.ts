// ============================================================
// POST /api/v1/admin/orders/force-cancel
// Module 6 / Phase 1 Batch 2 — Transactional cancel + atomic rider capacity release
// Module 18 — Sends order.cancelled notification post-commit
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { createNotification } from "@/lib/notify/createNotification";
import {
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";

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

      const riderUid =
        typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;
      const shouldRelease = previousStatus === "out_for_delivery" && riderUid !== null;

      const capacitySnapshot = shouldRelease
        ? await readRiderCapacitySnapshotTx(
            tx,
            db,
            riderUid,
            typeof orderData.merchantId === "string" ? orderData.merchantId : undefined
          )
        : null;

      tx.update(orderRef, {
        status: "cancelled",
        cancelledByAdmin: admin.uid,
        cancellationReason: reason || "Force cancelled by admin",
        updatedAt: Timestamp.now(),
        updatedBy: admin.uid,
      });

      if (shouldRelease && capacitySnapshot && riderUid) {
        writeReleasedRiderSlotTx(tx, db, {
          riderUid,
          riderExists: capacitySnapshot.riderExists,
          currentOrderIds: capacitySnapshot.currentOrderIds,
          orderId,
          wasSeeded: capacitySnapshot.wasSeeded,
          actorUid: admin.uid,
        });
      }

      return {
        kind: "cancelled" as const,
        previousStatus,
        notifyUserId: typeof orderData.userId === "string" ? orderData.userId : null,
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

    if (txResult.notifyUserId) {
      await createNotification({
        userId: txResult.notifyUserId,
        type: "order.cancelled",
        title: "Order Cancelled",
        body: `Your order #${orderId.slice(-8).toUpperCase()} has been cancelled.${reason ? ` Reason: ${reason}` : ""}`,
        link: `/order/${orderId}`,
        metadata: { orderId, reason: reason || null },
      });
    }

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
