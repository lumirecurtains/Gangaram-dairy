// ============================================================
// POST /api/v1/admin/orders/override-status
// Module 6 / Phase 1 Batch 2 — Transactional override + atomic capacity release
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import {
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";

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

      const riderUid =
        typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;
      const shouldRelease =
        previousStatus === "out_for_delivery" &&
        newStatus !== "out_for_delivery" &&
        riderUid !== null;

      const capacitySnapshot = shouldRelease
        ? await readRiderCapacitySnapshotTx(
            tx,
            db,
            riderUid,
            typeof orderData.merchantId === "string" ? orderData.merchantId : undefined
          )
        : null;

      tx.update(orderRef, {
        status: newStatus,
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
