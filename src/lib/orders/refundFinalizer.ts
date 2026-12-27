// ============================================================
// SINGLE IDEMPOTENT TRANSACTIONAL REFUND FINALIZER (F-003)
// Shared by trigger-refund, webhooks/razorpay (refund.processed),
// and override-status (reconciliation trigger).
// ============================================================

import { Timestamp, type DocumentSnapshot, type Firestore, type Transaction } from "firebase-admin/firestore";
import type { OrderRefundAttempt } from "@/lib/firestoreSchema";
import {
  readRiderCapacitySnapshotTx,
  readTwoRidersCapacitySortedTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import {
  enqueueAlertLockResolutionOutboxTx,
  enqueueNotificationOutboxTx,
  processOutboxJobWithLease,
  writeDispatchEventTx,
  type AlertLockPrefix,
} from "@/lib/dispatch/outbox";
import type { CreateNotificationParams } from "@/lib/notify/createNotification";
import {
  readCouponRollbackSnapshotTx,
  writeCouponRollbackTx,
} from "@/lib/promotions/CouponRepository";
import {
  validateAdminStatusOverride,
  type AdminOverrideErrorCode,
} from "@/lib/orders/statusTransitions";

export type RefundFinalizationSource =
  | "trigger_refund"
  | "razorpay_webhook"
  | "admin_override";

export interface FinalizeVerifiedFullRefundParams {
  orderId: string;
  refundId: string;
  paymentId: string;
  amountPaise: number;
  currency: "INR";
  actorUid: string;
  actorRole: string;
  source: RefundFinalizationSource;
  expectedLeaseId?: string | null;
  expectedIdempotencyKey?: string | null;
  requireVerifiedProviderRefundOnOrder?: boolean;
  nowTs?: FirebaseFirestore.Timestamp;
  capturedEvidence?: {
    capturedAmountPaise: number;
    capturedCurrency: "INR";
    capturedEvidenceSource:
      | "payment_captured_webhook"
      | "provider_payment_lookup"
      | "webhook_payment_entity";
  };
}

export type RefundFinalizationResult =
  | { kind: "not_found" }
  | {
      kind: "already_finalized";
      previousStatus: "refunded";
      refundId: string | null;
      orderData: Record<string, unknown>;
    }
  | { kind: "stale_lease" }
  | { kind: "payment_mismatch" }
  | { kind: "validation_failed"; code: AdminOverrideErrorCode; error: string }
  | {
      kind: "finalized";
      previousStatus: string;
      refundId: string;
      paymentId: string;
      amountPaise: number;
      userId: string | null;
      notifyOutboxId: string | null;
      alertOutboxId: string;
      notification: CreateNotificationParams | null;
    };

const REFUND_ALERT_PREFIXES: AlertLockPrefix[] = [
  "ready_unclaimed",
  "rider_offline",
  "handoff_stuck",
];

/**
 * Inner transactional refund finalizer — executes ALL reads strictly BEFORE any writes.
 * Checks `cur.status === "refunded"` FIRST (before any lease check).
 */
export async function finalizeVerifiedFullRefundInTx(
  tx: Transaction,
  db: Firestore,
  orderSnap: DocumentSnapshot,
  params: FinalizeVerifiedFullRefundParams
): Promise<RefundFinalizationResult> {
  if (!orderSnap.exists) {
    return { kind: "not_found" };
  }

  const cur = orderSnap.data() as Record<string, unknown>;
  const previousStatus = String(cur.status || "");
  const curAttempt =
    cur.refundAttempt && typeof cur.refundAttempt === "object"
      ? (cur.refundAttempt as Partial<OrderRefundAttempt>)
      : null;

  // 1. Check cur.status === "refunded" FIRST (strictly before lease checks)
  if (previousStatus === "refunded") {
    const existingRefundId =
      typeof curAttempt?.razorpayRefundId === "string" && curAttempt.razorpayRefundId.trim()
        ? curAttempt.razorpayRefundId.trim()
        : null;
    return {
      kind: "already_finalized",
      previousStatus: "refunded",
      refundId: existingRefundId,
      orderData: cur,
    };
  }

  let effectiveRefundId = params.refundId;
  let effectivePaymentId = params.paymentId;
  let effectiveAmountPaise = params.amountPaise;

  // 2. When triggered via admin override reconciliation, verify full provider refund on the order inside tx
  if (params.requireVerifiedProviderRefundOnOrder) {
    const validation = validateAdminStatusOverride(cur, "refunded");
    if (!validation.ok) {
      return {
        kind: "validation_failed",
        code: validation.code,
        error: validation.error,
      };
    }
    if (!validation.isNoop && validation.verifiedRefund) {
      effectiveRefundId = validation.verifiedRefund.refundId;
      effectivePaymentId = validation.verifiedRefund.paymentId;
      effectiveAmountPaise = validation.verifiedRefund.amountPaise;
    }
  }

  // 3. Lease fencing for trigger-refund caller
  if (params.expectedLeaseId) {
    if (
      !curAttempt ||
      curAttempt.lease?.id !== params.expectedLeaseId ||
      (params.expectedIdempotencyKey &&
        curAttempt.idempotencyKey !== params.expectedIdempotencyKey)
    ) {
      return { kind: "stale_lease" };
    }
  }

  // 4. Strict payment binding
  if (cur.paymentId !== effectivePaymentId) {
    return { kind: "payment_mismatch" };
  }

  // 5. Phase 1 Reads (ALL reads strictly before any writes)
  const merchantId = typeof cur.merchantId === "string" ? cur.merchantId : undefined;
  const leavingActive = previousStatus === "out_for_delivery";
  const primaryRiderUid =
    leavingActive && typeof cur.riderId === "string" && cur.riderId.trim().length > 0
      ? cur.riderId.trim()
      : null;

  const handoff =
    cur.handoff && typeof cur.handoff === "object"
      ? (cur.handoff as Record<string, unknown>)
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

  const couponRollbackSnap = await readCouponRollbackSnapshotTx(tx, db, cur);

  // 6. Phase 2 Atomic Writes
  const nowTs = params.nowTs ?? Timestamp.now();
  const orderRef = db.collection("orders").doc(params.orderId);

  const updatedAttempt: OrderRefundAttempt = {
    idempotencyKey:
      typeof curAttempt?.idempotencyKey === "string" && curAttempt.idempotencyKey.trim()
        ? curAttempt.idempotencyKey
        : `webhook_${effectiveRefundId}`,
    paymentId: effectivePaymentId,
    requestPayload: curAttempt?.requestPayload ?? {
      speed: "normal",
      notes: { orderId: params.orderId, initiatedBy: params.actorUid },
    },
    providerStatus: "processed",
    razorpayRefundId: effectiveRefundId,
    providerAmountPaise: effectiveAmountPaise,
    providerCurrency: "INR",
    providerCoverage: "full",
    lease: null,
    lastError: null,
    lastErrorCode: null,
    initiatedBy:
      typeof curAttempt?.initiatedBy === "string" && curAttempt.initiatedBy.trim()
        ? curAttempt.initiatedBy
        : params.actorUid,
    initiatedAt: curAttempt?.initiatedAt ?? nowTs,
    updatedAt: nowTs,
  };

  const orderUpdate: Record<string, unknown> = {
    status: "refunded",
    refundedAt: nowTs,
    refundedBy: params.actorUid,
    updatedAt: nowTs,
    updatedBy: params.actorUid,
    refundAttempt: updatedAttempt,
    lateCaptureReconciliationRequired: false,
  };

  if (
    params.capturedEvidence &&
    (typeof cur.capturedAmountPaise !== "number" || cur.capturedAmountPaise <= 0)
  ) {
    orderUpdate.capturedAmountPaise = params.capturedEvidence.capturedAmountPaise;
    orderUpdate.capturedCurrency = params.capturedEvidence.capturedCurrency;
    orderUpdate.capturedEvidenceSource = params.capturedEvidence.capturedEvidenceSource;
  }

  if (leavingActive) {
    orderUpdate.custodyState = null;
    if (handoff?.status === "PENDING") {
      orderUpdate["handoff.status"] = "CANCELLED";
      orderUpdate["handoff.cancelledAt"] = nowTs;
      orderUpdate["handoff.cancelledBy"] = params.actorUid;
    }
  }

  writeCouponRollbackTx(tx, couponRollbackSnap, orderUpdate, nowTs);
  tx.update(orderRef, orderUpdate);

  if (primarySnap && primaryRiderUid) {
    writeReleasedRiderSlotTx(tx, db, {
      riderUid: primaryRiderUid,
      riderExists: primarySnap.riderExists,
      currentOrderIds: primarySnap.currentOrderIds,
      orderId: params.orderId,
      wasSeeded: primarySnap.wasSeeded,
      actorUid: params.actorUid,
      currentDeliverFirstOrderId: primarySnap.riderData?.deliverFirstOrderId,
    });
  }

  if (pendingToSnap && pendingToRiderUid) {
    writeReleasedRiderSlotTx(tx, db, {
      riderUid: pendingToRiderUid,
      riderExists: pendingToSnap.riderExists,
      currentOrderIds: pendingToSnap.currentOrderIds,
      orderId: params.orderId,
      wasSeeded: pendingToSnap.wasSeeded,
      actorUid: params.actorUid,
      currentDeliverFirstOrderId: pendingToSnap.riderData?.deliverFirstOrderId,
    });
  }

  writeDispatchEventTx(tx, db, {
    eventId: `refund_finalized:${params.orderId}:${effectiveRefundId}`,
    orderId: params.orderId,
    merchantId: merchantId ?? null,
    eventType: "ORDER_REFUND_FINALIZED",
    actorUid: params.actorUid,
    actorRole: params.actorRole,
    fromRiderId: primaryRiderUid,
    toRiderId: pendingToRiderUid,
    metadata: {
      previousStatus,
      newStatus: "refunded",
      refundId: effectiveRefundId,
      paymentId: effectivePaymentId,
      amountPaise: effectiveAmountPaise,
      currency: "INR",
      source: params.source,
    },
  });

  const auditRef = db
    .collection("auditLogs")
    .doc(`refund_finalized_${params.orderId}_${effectiveRefundId}`);
  tx.set(auditRef, {
    actorUid: params.actorUid,
    action: "order.refund.finalized",
    targetPath: `orders/${params.orderId}`,
    beforeState: {
      status: previousStatus,
      paymentId: effectivePaymentId,
    },
    afterState: {
      status: "refunded",
      refundId: effectiveRefundId,
      paymentId: effectivePaymentId,
      amountPaise: effectiveAmountPaise,
      currency: "INR",
      providerCoverage: "full",
      source: params.source,
    },
    timestamp: nowTs,
  });

  const userId =
    typeof cur.userId === "string" && cur.userId.trim().length > 0 ? cur.userId.trim() : null;
  const amountRupees = (effectiveAmountPaise / 100).toFixed(
    effectiveAmountPaise % 100 === 0 ? 0 : 2
  );
  const notificationDocId = `refund_${params.orderId}_${effectiveRefundId}`;
  const notification: CreateNotificationParams | null = userId
    ? {
        userId,
        type: "refund.completed",
        title: "Refund Completed",
        body: `Your full refund of ₹${amountRupees} for order #${params.orderId.slice(-8).toUpperCase()} has been processed.`,
        link: `/order/${params.orderId}`,
        metadata: {
          orderId: params.orderId,
          refundId: effectiveRefundId,
          paymentId: effectivePaymentId,
          amountPaise: effectiveAmountPaise,
          currency: "INR",
        },
        docId: notificationDocId,
      }
    : null;

  const notifyOutboxId = notification
    ? enqueueNotificationOutboxTx(tx, db, {
        eventId: `refund_notify_${params.orderId}_${effectiveRefundId}`,
        notification,
        notificationDocId,
        nextRetryAt: nowTs,
        nowTs,
      })
    : null;

  const alertOutboxId = enqueueAlertLockResolutionOutboxTx(tx, db, {
    eventId: `refund_alerts_${params.orderId}_${effectiveRefundId}`,
    alertResolution: {
      orderId: params.orderId,
      actorUid: params.actorUid,
      prefixes: REFUND_ALERT_PREFIXES,
      reason: "Order refunded",
    },
    nextRetryAt: nowTs,
    nowTs,
  });

  return {
    kind: "finalized",
    previousStatus,
    refundId: effectiveRefundId,
    paymentId: effectivePaymentId,
    amountPaise: effectiveAmountPaise,
    userId,
    notifyOutboxId,
    alertOutboxId,
    notification,
  };
}

/**
 * Single idempotent transactional refund finalizer wrapper.
 */
export async function finalizeVerifiedFullRefundTx(
  db: Firestore,
  params: FinalizeVerifiedFullRefundParams
): Promise<RefundFinalizationResult> {
  const orderRef = db.collection("orders").doc(params.orderId);
  return db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    return finalizeVerifiedFullRefundInTx(tx, db, orderSnap, params);
  });
}

/**
 * Best-effort immediate post-commit execution of both durable refund outbox jobs
 * via lease-fenced `processOutboxJobWithLease`. Zero unfenced outbox mutations.
 */
export async function flushRefundOutboxJobsBestEffort(
  db: Firestore,
  params: {
    orderId: string;
    actorUid: string;
    notifyOutboxId: string | null;
    alertOutboxId: string;
    notification: CreateNotificationParams | null;
  }
): Promise<void> {
  const nowMs = Date.now();

  if (params.alertOutboxId) {
    try {
      await processOutboxJobWithLease(db, params.alertOutboxId, nowMs);
    } catch {
      // Durable alert_lock_resolution job stays pending for cron sweep
    }
  }

  if (params.notifyOutboxId) {
    try {
      await processOutboxJobWithLease(db, params.notifyOutboxId, nowMs);
    } catch {
      // Durable notification job stays pending for cron sweep
    }
  }
}
