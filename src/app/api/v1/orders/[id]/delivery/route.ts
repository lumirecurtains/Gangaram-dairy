// ============================================================
// POST /api/v1/orders/[id]/delivery — Server-Side Atomic Claim
// Module 5 / Phase 1 Batch 2 — Authoritative Presence + Capacity Claim
// Module 18 — Sends rider.assigned notification strictly post-commit
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { createNotification } from "@/lib/notify/createNotification";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  assertRiderEligibleForClaim,
  readRiderCapacitySnapshotTx,
  writeReservedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";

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

    // Locked Decisions 1 & 2: Only authenticated riders may claim through this endpoint;
    // Super Admin cannot bypass rider presence or capacity.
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
          notifyUserId: string | null;
        };

    const txOutcome = await db.runTransaction<ClaimOutcome>(async (transaction) => {
      // Phase 1 — Read all dependencies before any write
      const [idemSnap, orderSnap, capacitySnapshot] = await Promise.all([
        transaction.get(idemRef),
        transaction.get(orderRef),
        readRiderCapacitySnapshotTx(transaction, db, user.uid, user.merchantId),
      ]);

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

      if (
        !isValidMerchantId(user.merchantId) ||
        !isValidMerchantId(orderData.merchantId) ||
        user.merchantId !== orderData.merchantId
      ) {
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

      // Phase 3 — Atomic writes together
      transaction.update(orderRef, {
        riderId: user.uid,
        status: "out_for_delivery",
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
        notifyUserId: typeof orderData.userId === "string" ? orderData.userId : null,
      };
    });

    // Post-commit notification strictly outside transaction
    if (txOutcome.kind === "updated" && txOutcome.notifyUserId) {
      await createNotification({
        userId: txOutcome.notifyUserId,
        type: "rider.assigned",
        title: "Delivery Partner Assigned",
        body: "A delivery partner has been assigned to your order.",
        link: `/track/${id}`,
        metadata: { orderId: id },
      });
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
