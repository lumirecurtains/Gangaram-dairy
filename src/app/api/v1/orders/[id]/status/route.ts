// ============================================================
// POST /api/v1/orders/[id]/status — Staff Order Status Transitions
// Module 4 (staff) / Phase 1 Batch 2 — Transactional updates; rider PIN-bypass removed
// Module 18 — Sends status-change notifications post-commit
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { createNotification } from "@/lib/notify/createNotification";
import {
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";

const STAFF_TRANSITIONS: Record<string, string> = {
  paid: "preparing",
  preparing: "ready",
};

const NOTIFICATION_MAP: Record<
  string,
  { type: string; title: string; body: (orderId: string) => string }
> = {
  paid: {
    type: "order.accepted",
    title: "Order Accepted",
    body: (id) => `Order #${id.slice(-8).toUpperCase()} has been accepted by the restaurant.`,
  },
  preparing: {
    type: "order.preparing",
    title: "Preparing Your Order",
    body: () => "The restaurant is preparing your food.",
  },
  ready: {
    type: "order.ready",
    title: "Ready for Pickup",
    body: () => "Your order is ready for pickup.",
  },
};

interface RouteParams {
  params: Promise<{ id: string }>;
}

class StatusTransitionError extends Error {
  readonly httpStatus: number;
  constructor(message: string, httpStatus: number) {
    super(message);
    this.httpStatus = httpStatus;
  }
}

export async function POST(
  request: NextRequest,
  { params }: RouteParams
) {
  try {
    const user = await verifyAuth(request);
    const { id } = await params;

    if (!id || id.includes("/") || id.includes("..")) {
      return NextResponse.json({ error: "Invalid orderId" }, { status: 400 });
    }

    const { newStatus } = await request.json();
    if (!newStatus || typeof newStatus !== "string") {
      return NextResponse.json({ error: "newStatus is required" }, { status: 400 });
    }

    if (user.isRider && !user.isMerchantStaff && !user.isSuperAdmin) {
      return NextResponse.json(
        {
          error:
            "Forbidden: riders must claim via /api/v1/orders/[id]/delivery and complete via /delivery/complete with PIN",
        },
        { status: 403 }
      );
    }

    if (!user.isSuperAdmin && !user.isMerchantStaff) {
      return NextResponse.json({ error: "Forbidden: insufficient permissions" }, { status: 403 });
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(id);

    const txResult = await db.runTransaction(async (tx) => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) {
        throw new StatusTransitionError("Order not found", 404);
      }

      const orderData = orderSnap.data()!;
      const currentStatus = String(orderData.status || "");

      if (!user.isSuperAdmin && user.merchantId !== orderData.merchantId) {
        throw new StatusTransitionError("Forbidden: insufficient permissions", 403);
      }

      if (currentStatus === newStatus) {
        return { kind: "noop" as const, currentStatus };
      }

      const allowedNextStatus = STAFF_TRANSITIONS[currentStatus];
      if (!allowedNextStatus) {
        throw new StatusTransitionError(`Staff cannot transition from '${currentStatus}'`, 400);
      }
      if (newStatus !== allowedNextStatus) {
        throw new StatusTransitionError(
          `Expected next status to be '${allowedNextStatus}', got '${newStatus}'`,
          400
        );
      }

      const riderUid =
        typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;
      const shouldRelease = currentStatus === "out_for_delivery" && riderUid !== null;

      const capacitySnapshot = shouldRelease
        ? await readRiderCapacitySnapshotTx(
            tx,
            db,
            riderUid,
            typeof orderData.merchantId === "string" ? orderData.merchantId : undefined
          )
        : null;

      const nowTs = Timestamp.now();
      const update: Record<string, unknown> = {
        status: newStatus,
        updatedBy: user.uid,
        updatedAt: nowTs,
      };
      if (newStatus === "preparing") update.acceptedAt = nowTs;
      if (newStatus === "ready") update.readyAt = nowTs;

      tx.update(orderRef, update);

      if (shouldRelease && capacitySnapshot && riderUid) {
        writeReleasedRiderSlotTx(tx, db, {
          riderUid,
          riderExists: capacitySnapshot.riderExists,
          currentOrderIds: capacitySnapshot.currentOrderIds,
          orderId: id,
          wasSeeded: capacitySnapshot.wasSeeded,
          actorUid: user.uid,
        });
      }

      return {
        kind: "updated" as const,
        currentStatus: newStatus,
        notifyUserId: typeof orderData.userId === "string" ? orderData.userId : null,
      };
    });

    if (txResult.kind === "noop") {
      return NextResponse.json({
        status: "noop",
        orderId: id,
        currentStatus: txResult.currentStatus,
      });
    }

    const notif = NOTIFICATION_MAP[newStatus];
    if (notif && txResult.notifyUserId) {
      await createNotification({
        userId: txResult.notifyUserId,
        type: notif.type,
        title: notif.title,
        body: notif.body(id),
        link: newStatus === "ready" ? `/track/${id}` : `/order/${id}`,
        metadata: { orderId: id },
      });
    }

    return NextResponse.json({ status: "updated", orderId: id, currentStatus: newStatus });
  } catch (err: unknown) {
    if (err instanceof StatusTransitionError) {
      return NextResponse.json({ error: err.message }, { status: err.httpStatus });
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Status update error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
