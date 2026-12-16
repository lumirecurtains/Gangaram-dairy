// ============================================================
// POST /api/v1/orders/[id]/delivery — Server-Side Atomic Claim
// Module 5 / Phase 1 Batch 2 & 3 — Presence + Capacity + Custody + Outbox
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  assertRiderEligibleForClaim,
  isRiderEligibleForShop,
  readRiderCapacitySnapshotTx,
  writeReservedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import {
  enqueueNotificationOutboxTx,
  flushOutboxNotification,
  resolveActorRoleLabel,
  writeDispatchEventTx,
} from "@/lib/dispatch/outbox";
import { resolveOrderAlertLocksBestEffort } from "@/lib/dispatch/alerts";
import type { CreateNotificationParams } from "@/lib/notify/createNotification";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const CLAIM_OPERATION = "orders:claim";
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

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

    if (!user.isRider) {
      return NextResponse.json(
        { error: "Forbidden: only riders can claim orders through this endpoint" },
        { status: 403 }
      );
    }

    const rawIdemKey = request.headers.get("Idempotency-Key");
    const idempotencyKey = typeof rawIdemKey === "string" ? rawIdemKey.trim() : "";
    if (!idempotencyKey || idempotencyKey.length > 128 || idempotencyKey.includes("/")) {
      return NextResponse.json(
        { error: "Idempotency-Key header is required" },
        { status: 400 }
      );
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (body.action === "MARK_DELIVERED") {
      return NextResponse.json(
        {
          error:
            "MARK_DELIVERED is deprecated; complete deliveries with PIN/proof via /api/v1/orders/[id]/delivery/complete",
        },
        { status: 400 }
      );
    }

    if (body.action !== "ACCEPT_JOB") {
      return NextResponse.json({ error: "action must be ACCEPT_JOB" }, { status: 400 });
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(id);
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);
    const nowMs = Date.now();

    type ClaimOutcome =
      | { kind: "idempotent_replay"; response: Record<string, unknown> }
      | { kind: "noop"; response: Record<string, unknown> }
      | {
          kind: "updated";
          response: Record<string, unknown>;
          outboxEventId: string | null;
          notification: CreateNotificationParams | null;
        };

    const txOutcome = await db.runTransaction<ClaimOutcome>(async (transaction) => {
      // Phase 1 — Read all dependencies before any write
      const [idemSnap, orderSnap, capacitySnapshot] = await Promise.all([
        transaction.get(idemRef),
        transaction.get(orderRef),
        readRiderCapacitySnapshotTx(transaction, db, user.uid, user.merchantId),
      ]);

      const orderMerchantId =
        orderSnap.exists && isValidMerchantId(orderSnap.data()?.merchantId)
          ? String(orderSnap.data()!.merchantId)
          : null;
      const merchantSnap = orderMerchantId
        ? await transaction.get(db.collection("merchants").doc(orderMerchantId))
        : null;

      // Phase 2 — Pure in-memory validation
      if (idemSnap.exists) {
        const record = idemSnap.data() as {
          operation?: string;
          fingerprint?: string;
          status?: string;
          result?: Record<string, unknown>;
        };
        if (record.operation !== CLAIM_OPERATION || record.fingerprint !== id) {
          throw new DispatchClaimError(
            "IDEMPOTENCY_CONFLICT",
            "Idempotency-Key was already used for a different claim request",
            409
          );
        }
        if (record.status === "completed" && record.result) {
          return { kind: "idempotent_replay", response: record.result };
        }
      }

      if (!orderSnap.exists) {
        throw new DispatchClaimError("NOT_FOUND", "Order not found", 404);
      }
      const orderData = orderSnap.data()!;
      const merchantData =
        merchantSnap && merchantSnap.exists
          ? ((merchantSnap.data() as Record<string, unknown>) ?? null)
          : null;

      if (!orderMerchantId || !isValidMerchantId(user.merchantId)) {
        throw new DispatchClaimError(
          "FORBIDDEN_MERCHANT_SCOPE",
          "Forbidden: rider merchant scope mismatch",
          403
        );
      }

      const eligibleForShop = isRiderEligibleForShop({
        riderData: capacitySnapshot.riderData,
        riderPrimaryMerchantIdFallback: user.merchantId,
        merchantData,
        orderMerchantId,
      });
      if (!eligibleForShop) {
        throw new DispatchClaimError(
          "FORBIDDEN_MERCHANT_SCOPE",
          "Forbidden: rider merchant scope mismatch",
          403
        );
      }

      if (
        orderData.riderId === user.uid &&
        (orderData.status === "out_for_delivery" || orderData.status === "ready")
      ) {
        return {
          kind: "noop",
          response: {
            status: "noop",
            orderId: id,
            currentStatus: orderData.status,
            riderId: user.uid,
            activeOrderCount: capacitySnapshot.currentOrderIds.length,
            effectiveMaxActiveOrders: capacitySnapshot.effectiveMaxActiveOrders,
          },
        };
      }

      if (orderData.status !== "ready") {
        throw new DispatchClaimError(
          "INVALID_STATUS",
          `Cannot accept job: order is in '${orderData.status}' state, expected 'ready'`,
          400
        );
      }

      if (orderData.riderId && orderData.riderId !== user.uid) {
        throw new DispatchClaimError(
          "ALREADY_CLAIMED",
          "This order is already assigned to another rider",
          409
        );
      }

      assertRiderEligibleForClaim({
        snapshot: capacitySnapshot,
        orderId: id,
        nowMs,
      });

      const liveMerchantGroupId =
        typeof merchantData?.dispatchGroupId === "string" &&
        merchantData.dispatchGroupId.trim().length > 0
          ? merchantData.dispatchGroupId.trim()
          : null;
      const nextVersion = Number(orderData.assignmentVersion || 0) + 1;

      // Phase 3 — Atomic writes together
      transaction.update(orderRef, {
        riderId: user.uid,
        status: "out_for_delivery",
        custodyState: "ASSIGNED_AT_SHOP",
        pickupConfirmedAt: null,
        pickupConfirmedBy: null,
        handoff: null,
        dispatchGroupId: liveMerchantGroupId,
        assignmentVersion: nextVersion,
        assignedAt: FieldValue.serverTimestamp(),
        assignmentSource: "SELF_CLAIM",
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      const reserved = writeReservedRiderSlotTx(transaction, db, {
        riderUid: user.uid,
        currentOrderIds: capacitySnapshot.currentOrderIds,
        orderId: id,
        wasSeeded: capacitySnapshot.wasSeeded,
        actorUid: user.uid,
      });

      const eventId = writeDispatchEventTx(transaction, db, {
        orderId: id,
        merchantId: orderMerchantId,
        eventType: "ORDER_CLAIMED",
        actorUid: user.uid,
        actorRole: resolveActorRoleLabel(user),
        toRiderId: user.uid,
        metadata: { assignmentVersion: nextVersion, dispatchGroupId: liveMerchantGroupId },
      });

      const notification: CreateNotificationParams | null =
        typeof orderData.userId === "string" && orderData.userId
          ? {
              userId: orderData.userId,
              type: "rider.assigned",
              title: "Delivery Partner Assigned",
              body: "A delivery partner has been assigned to your order.",
              link: `/track/${id}`,
              metadata: { orderId: id },
            }
          : null;

      if (notification) {
        enqueueNotificationOutboxTx(transaction, db, {
          eventId,
          notification,
        });
      }

      const response: Record<string, unknown> = {
        status: "updated",
        orderId: id,
        action: "ACCEPT_JOB",
        riderId: user.uid,
        currentStatus: "out_for_delivery",
        activeOrderCount: reserved.activeOrderCount,
        effectiveMaxActiveOrders: capacitySnapshot.effectiveMaxActiveOrders,
      };

      const nowTs = Timestamp.now();
      transaction.set(idemRef, {
        key: idempotencyKey,
        uid: user.uid,
        operation: CLAIM_OPERATION,
        fingerprint: id,
        status: "completed",
        result: response,
        createdAt: nowTs,
        updatedAt: nowTs,
        ttl: Timestamp.fromMillis(nowMs + IDEMPOTENCY_TTL_MS),
      });

      return {
        kind: "updated",
        response,
        outboxEventId: notification ? eventId : null,
        notification,
      };
    });

    if (txOutcome.kind === "updated" && txOutcome.outboxEventId && txOutcome.notification) {
      await flushOutboxNotification(txOutcome.outboxEventId, txOutcome.notification);
    }
    if (txOutcome.kind === "updated") {
      await resolveOrderAlertLocksBestEffort(
        db,
        id,
        user.uid,
        ["ready_unclaimed"],
        "Order claimed by rider"
      );
    }

    return NextResponse.json(txOutcome.response);
  } catch (err: unknown) {
    if (err instanceof DispatchClaimError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus }
      );
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
