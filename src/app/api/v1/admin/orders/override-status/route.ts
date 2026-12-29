// ============================================================
// POST /api/v1/admin/orders/override-status
// Module 6 / Phase 1 Batch 2 & 3 / F-003 — Authoritative status policy,
// atomic dual-rider release, and verified full-refund reconciliation trigger.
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
import {
  isValidOrderStatus,
  validateAdminStatusOverride,
} from "@/lib/orders/statusTransitions";
import {
  finalizeVerifiedFullRefundTx,
  flushRefundOutboxJobsBestEffort,
} from "@/lib/orders/refundFinalizer";

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonNoStore({ error: "Invalid JSON body" }, { status: 400 });
    }

    const orderId =
      body && typeof body === "object" && "orderId" in body
        ? (body as { orderId?: unknown }).orderId
        : undefined;
    const newStatus =
      body && typeof body === "object" && "newStatus" in body
        ? (body as { newStatus?: unknown }).newStatus
        : undefined;

    if (
      !orderId ||
      typeof orderId !== "string" ||
      orderId.includes("/") ||
      orderId.includes("..") ||
      !newStatus ||
      typeof newStatus !== "string"
    ) {
      return jsonNoStore({ error: "orderId and newStatus are required" }, { status: 400 });
    }

    if (!isValidOrderStatus(newStatus)) {
      return jsonNoStore(
        {
          error: `Invalid order status '${newStatus}'`,
          code: "INVALID_ORDER_STATUS",
        },
        { status: 400 }
      );
    }

    getAdminApp();
    const db = getFirestore();

    // For "refunded", act strictly as a reconciliation trigger delegating to the
    // single transactional refund finalizer (zero Razorpay calls, zero financial fabrication).
    if (newStatus === "refunded") {
      const finalized = await finalizeVerifiedFullRefundTx(db, {
        orderId,
        refundId: "",
        paymentId: "",
        amountPaise: 0,
        currency: "INR",
        actorUid: admin.uid,
        actorRole: "super_admin",
        source: "admin_override",
        requireVerifiedProviderRefundOnOrder: true,
      });

      if (finalized.kind === "not_found") {
        return jsonNoStore({ error: "Order not found" }, { status: 404 });
      }

      if (finalized.kind === "already_finalized") {
        return jsonNoStore({
          success: true,
          status: "noop",
          orderId,
          previousStatus: "refunded",
          currentStatus: "refunded",
        });
      }

      if (finalized.kind === "validation_failed") {
        return jsonNoStore(
          { error: finalized.error, code: finalized.code },
          { status: 400 }
        );
      }

      if (finalized.kind === "payment_mismatch" || finalized.kind === "stale_lease") {
        return jsonNoStore(
          {
            error: "Provider refund payment binding mismatch",
            code: "REFUND_PAYMENT_MISMATCH",
          },
          { status: 400 }
        );
      }

      await flushRefundOutboxJobsBestEffort(db, {
        orderId,
        actorUid: admin.uid,
        notifyOutboxId: finalized.notifyOutboxId,
        alertOutboxId: finalized.alertOutboxId,
        notification: finalized.notification,
      });

      return jsonNoStore({
        success: true,
        orderId,
        previousStatus: finalized.previousStatus,
        currentStatus: "refunded",
        refundId: finalized.refundId,
      });
    }

    const orderRef = db.collection("orders").doc(orderId);

    const txResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists) {
        return { kind: "not_found" as const };
      }

      const orderData = snap.data() as Record<string, unknown>;
      const validation = validateAdminStatusOverride(orderData, newStatus);
      if (!validation.ok) {
        return {
          kind: "rejected" as const,
          code: validation.code,
          error: validation.error,
        };
      }

      if (validation.isNoop) {
        return { kind: "noop" as const, previousStatus: validation.previousStatus };
      }

      const previousStatus = validation.previousStatus;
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
        newStatus === "cancelled"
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
        if (newStatus === "ready") {
          updatePayload.riderId = null;
        }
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
      return jsonNoStore({ error: "Order not found" }, { status: 404 });
    }

    if (txResult.kind === "rejected") {
      return jsonNoStore(
        { error: txResult.error, code: txResult.code },
        { status: 400 }
      );
    }

    if (txResult.kind === "noop") {
      return jsonNoStore({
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

    return jsonNoStore({
      success: true,
      orderId,
      previousStatus: txResult.previousStatus,
      currentStatus: newStatus,
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return jsonNoStore({ error: message }, { status });
  }
}
