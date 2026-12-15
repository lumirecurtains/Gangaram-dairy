// ============================================================
// POST /api/v1/orders/[id]/pickup — Confirm Physical Pickup Custody
// Phase 1 Batch 3 — ASSIGNED_AT_SHOP -> PICKED_UP_IN_TRANSIT
// Callable by assigned Rider, same-shop Kitchen/Hotel Admin, or Super Admin
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { resolveOrderCustodyState } from "@/lib/dispatch/handoff";
import { resolveActorRoleLabel, writeDispatchEventTx } from "@/lib/dispatch/outbox";

interface RouteParams {
  params: Promise<{ id: string }>;
}

class PickupError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await verifyAuth(request);
    const { id: orderId } = await params;

    if (!orderId || orderId.includes("/") || orderId.includes("..")) {
      return NextResponse.json({ error: "Invalid orderId" }, { status: 400 });
    }

    if (!user.isRider && !user.isMerchantStaff && !user.isHotelAdmin && !user.isSuperAdmin) {
      return NextResponse.json(
        { error: "Forbidden: unauthorized role for pickup confirmation" },
        { status: 403 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);

    const outcome = await db.runTransaction(async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists) {
        throw new PickupError("NOT_FOUND", "Order not found", 404);
      }

      const orderData = snap.data()!;
      const isAssignedRider = user.isRider && orderData.riderId === user.uid;
      const isShopStaffOrAdmin =
        (user.isMerchantStaff || user.isHotelAdmin) &&
        Boolean(user.merchantId) &&
        user.merchantId === orderData.merchantId;

      if (!user.isSuperAdmin && !isAssignedRider && !isShopStaffOrAdmin) {
        throw new PickupError(
          "FORBIDDEN",
          "Forbidden: only the assigned rider or branch staff/admin can confirm pickup",
          403
        );
      }

      if (orderData.status !== "out_for_delivery") {
        throw new PickupError(
          "INVALID_STATUS",
          `Cannot confirm pickup: order is in '${orderData.status}' state, expected 'out_for_delivery'`,
          400
        );
      }

      const custodyState = resolveOrderCustodyState(orderData);
      if (custodyState === "HANDOFF_PENDING") {
        throw new PickupError(
          "HANDOFF_IN_PROGRESS",
          "Cannot confirm pickup while a physical rider handoff is pending",
          409
        );
      }

      if (custodyState === "PICKED_UP_IN_TRANSIT") {
        return {
          status: "noop" as const,
          custodyState: "PICKED_UP_IN_TRANSIT" as const,
          merchantId: String(orderData.merchantId || ""),
          riderId: typeof orderData.riderId === "string" ? orderData.riderId : null,
        };
      }

      tx.update(orderRef, {
        custodyState: "PICKED_UP_IN_TRANSIT",
        pickupConfirmedAt: FieldValue.serverTimestamp(),
        pickupConfirmedBy: user.uid,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      writeDispatchEventTx(tx, db, {
        orderId,
        merchantId: typeof orderData.merchantId === "string" ? orderData.merchantId : null,
        eventType: "ORDER_PICKED_UP",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        toRiderId: typeof orderData.riderId === "string" ? orderData.riderId : null,
      });

      return {
        status: "updated" as const,
        custodyState: "PICKED_UP_IN_TRANSIT" as const,
        merchantId: String(orderData.merchantId || ""),
        riderId: typeof orderData.riderId === "string" ? orderData.riderId : null,
      };
    });

    if (outcome.status === "updated") {
      await writeAuditLog({
        actorUid: user.uid,
        action: "order.pickup-confirmed",
        targetPath: `orders/${orderId}`,
        beforeState: { custodyState: "ASSIGNED_AT_SHOP" },
        afterState: {
          custodyState: "PICKED_UP_IN_TRANSIT",
          actorRole: resolveActorRoleLabel(user),
          riderId: outcome.riderId,
        },
      });
    }

    return NextResponse.json({
      success: true,
      status: outcome.status,
      orderId,
      custodyState: outcome.custodyState,
    });
  } catch (err: unknown) {
    if (err instanceof PickupError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
