// ============================================================
// POST /api/v1/webhooks/razorpay — Razorpay Webhook
// Module 3 / F-003 (RT-NEW-01, RT-NEW-02, RT-NEW-03)
// Fail-closed secret & signature verification across ALL envs,
// payment.captured (incl. late capture on cancelled orders),
// payment.failed, refund.processed, and refund.failed.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import * as crypto from "crypto";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp, FieldValue } from "firebase-admin/firestore";
import { notifyMerchantOnOrderPaid } from "@/lib/notify/merchantNotifier";
import { createNotification } from "@/lib/notify/createNotification";
import type { OrderRefundAttempt, RefundProviderCoverage } from "@/lib/firestoreSchema";
import { getAuthoritativeCapturedPayment } from "@/lib/orders/statusTransitions";
import {
  finalizeVerifiedFullRefundInTx,
  flushRefundOutboxJobsBestEffort,
} from "@/lib/orders/refundFinalizer";

export const maxDuration = 30;

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function createHmacSha256(data: string, secret: string): Promise<string> {
  const { createHmac } = await import("crypto");
  return createHmac("sha256", secret).update(data).digest("hex");
}

const EFFECT_NAMES = ["notification", "coupon", "analytics", "loyalty"] as const;

async function resumeInternalEffects(
  db: FirebaseFirestore.Firestore,
  orderId: string,
  orderData: FirebaseFirestore.DocumentData,
  paymentId: string,
  capturedAt: number
): Promise<Array<{ name: string; status: string; error?: string }>> {
  const orderRef = db.collection("orders").doc(orderId);
  const created = Timestamp.fromMillis(capturedAt * 1000);
  const day = new Date(capturedAt * 1000).toISOString().slice(0, 10);
  const couponCode = typeof orderData.couponCode === "string" ? orderData.couponCode : null;
  const notificationRef = orderData.userId
    ? db.collection("notifications").doc(orderData.userId).collection("items").doc(`payment_${orderId}_${paymentId}`)
    : null;
  const couponRef = couponCode ? db.collection("coupons").doc(couponCode) : null;
  const redemptionRef = couponCode && orderData.userId
    ? db.collection("couponRedemptions").doc(`${orderData.userId}_${couponCode}`)
    : null;
  const merchantStatsRef = db.collection("merchantDailyStats").doc(`${orderData.merchantId}_${day}`);
  const platformStatsRef = db.collection("platformMetrics").doc(day);
  const loyaltyRef = orderData.userId ? db.collection("loyaltyAccounts").doc(orderData.userId) : null;
  const results: Array<{ name: string; status: string; error?: string }> = [];

  for (const effect of EFFECT_NAMES) {
    try {
      const result = await db.runTransaction(async tx => {
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists) throw new Error("Order disappeared during fulfillment");
        const current = orderSnap.data()!;
        const markers = current.fulfillmentEffects as Record<string, unknown> | undefined;
        if (current.status !== "paid" || current.paymentId !== paymentId || markers?.paymentId !== paymentId) {
          throw new Error("Winning payment no longer matches the order");
        }
        if (markers?.[effect] === "completed" || markers?.[effect] === "not_required") return "completed";
        const refs: FirebaseFirestore.DocumentReference[] = [];
        if (effect === "notification" && notificationRef) refs.push(notificationRef);
        if (effect === "coupon" && couponRef && redemptionRef) refs.push(couponRef, redemptionRef);
        if (effect === "analytics") refs.push(merchantStatsRef, platformStatsRef);
        if (effect === "loyalty" && loyaltyRef) refs.push(loyaltyRef);
        const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));

        if (effect === "notification") {
          if (!notificationRef || !orderData.userId) {
            tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "not_required" });
          } else if (!snapshots[0].exists) {
            tx.create(notificationRef, {
              type: "payment.success", title: "Payment Successful",
              body: `Your payment of ₹${orderData.grandTotal} was successful.`,
              link: `/order/${orderId}`, read: false,
              metadata: { orderId, paymentId }, createdAt: created,
              ttl: Timestamp.fromMillis(created.toMillis() + 90 * 86400000),
            });
            tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "completed" });
          } else {
            tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "completed" });
          }
        } else if (effect === "coupon") {
          if (!couponRef || !redemptionRef) {
            tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "not_required" });
          } else {
            tx.set(couponRef, { usesCount: FieldValue.increment(1) }, { merge: true });
            tx.set(redemptionRef, { redeemedCount: FieldValue.increment(1) }, { merge: true });
            tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "completed" });
          }
        } else if (effect === "analytics") {
          const items = (orderData.items ?? []) as Array<{ ourPrice: number; aggregatorPrice?: number | null; qty: number }>;
          const aggregatorSavings = Math.max(0, items.reduce((sum, item) => sum + (item.aggregatorPrice ?? item.ourPrice) * item.qty, 0) - items.reduce((sum, item) => sum + item.ourPrice * item.qty, 0));
          tx.set(merchantStatsRef, {
            merchantId: orderData.merchantId, date: day, orderCount: FieldValue.increment(1),
            grossRevenue: FieldValue.increment(orderData.grandTotal ?? 0),
            hotelShareTotal: FieldValue.increment(orderData.hotelShare ?? 0),
            riderShareTotal: FieldValue.increment(orderData.riderShare ?? 0), updatedAt: Timestamp.now(),
          }, { merge: true });
          tx.set(platformStatsRef, {
            totalOrders: FieldValue.increment(1), totalGMV: FieldValue.increment(orderData.grandTotal ?? 0),
            aggregatorSavingsTotal: FieldValue.increment(aggregatorSavings), updatedAt: Timestamp.now(),
          }, { merge: true });
          tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "completed" });
        } else {
          if (!loyaltyRef || !orderData.userId) {
            tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "not_required" });
          } else {
            const points = Math.floor(Number(orderData.grandTotal ?? 0)) + (Number(orderData.grandTotal ?? 0) >= 500 ? 50 : 0);
            tx.set(loyaltyRef, {
              pointsBalance: FieldValue.increment(points), lifetimePoints: FieldValue.increment(points), updatedAt: Timestamp.now(),
            }, { merge: true });
            tx.update(orderRef, { [`fulfillmentEffects.${effect}`]: "completed" });
          }
        }
        return "completed";
      });
      results.push({ name: effect, status: result });
    } catch (error) {
      results.push({ name: effect, status: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }

  return results;
}

async function resumeMerchantNotification(
  db: FirebaseFirestore.Firestore,
  orderId: string,
  paymentId: string,
  orderData: FirebaseFirestore.DocumentData
): Promise<{ name: string; status: string; error?: string }> {
  const orderRef = db.collection("orders").doc(orderId);
  const leaseId = `${paymentId}:${crypto.randomUUID()}`;
  const now = Date.now();
  const claimState = await db.runTransaction(async tx => {
    const snap = await tx.get(orderRef);
    const order = snap.data();
    const effects = order?.fulfillmentEffects as Record<string, unknown> | undefined;
    if (!order || order.status !== "paid" || order.paymentId !== paymentId || effects?.paymentId !== paymentId) return "ineligible" as const;
    if (effects.merchantNotification === "sent") return "already_sent" as const;
    if (effects.merchantNotification === "not_required") return "not_required" as const;
    const lease = effects.merchantNotificationLease as { expiresAt?: number } | undefined;
    if (lease && Number(lease.expiresAt) > now) return "pending_or_sent" as const;
    tx.update(orderRef, { "fulfillmentEffects.merchantNotification": "processing", "fulfillmentEffects.merchantNotificationLease": { id: leaseId, expiresAt: now + 120000 } });
    return "claimed" as const;
  });
  if (claimState === "already_sent") return { name: "merchantNotification", status: "sent" };
  if (claimState === "not_required") return { name: "merchantNotification", status: "not_required" };
  if (claimState !== "claimed") return { name: "merchantNotification", status: "pending_or_sent" };

  try {
    await notifyMerchantOnOrderPaid(orderId, orderData.merchantId);
    await db.runTransaction(async tx => {
      const snap = await tx.get(orderRef);
      const order = snap.data();
      if (order?.paymentId === paymentId && (order.fulfillmentEffects as Record<string, unknown>)?.merchantNotificationLease && ((order.fulfillmentEffects as Record<string, any>).merchantNotificationLease.id === leaseId)) {
        tx.update(orderRef, { "fulfillmentEffects.merchantNotification": "sent", "fulfillmentEffects.merchantNotificationLease": FieldValue.delete() });
      }
    });
    return { name: "merchantNotification", status: "sent" };
  } catch (error) {
    await db.runTransaction(async tx => {
      const snap = await tx.get(orderRef);
      const order = snap.data();
      if (order?.paymentId === paymentId && (order.fulfillmentEffects as Record<string, any>)?.merchantNotificationLease?.id === leaseId) {
        tx.update(orderRef, { "fulfillmentEffects.merchantNotification": "pending", "fulfillmentEffects.merchantNotificationLease": FieldValue.delete() });
      }
    });
    return { name: "merchantNotification", status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

async function handlePaymentFailed(
  db: FirebaseFirestore.Firestore,
  payment: Record<string, unknown>,
  orderId: string
): Promise<NextResponse> {
  if (!orderId) {
    return jsonNoStore({ error: "orderId missing from payload" }, { status: 400 });
  }

  const errorCode = (payment.error_code as string) ?? null;
  const errorDescription = (payment.error_description as string) ?? null;
  const attemptId = typeof payment.id === "string" ? payment.id : "";
  const attemptCreatedAt = Number(payment.created_at);
  if (!attemptId || !Number.isFinite(attemptCreatedAt) || attemptCreatedAt <= 0) {
    return jsonNoStore({ error: "Payment attempt metadata is required" }, { status: 400 });
  }

  try {
    const result = await db.runTransaction(async (t) => {
      const ordersSnapshot = await t.get(
        db.collection("orders").where("razorpayOrderId", "==", orderId).limit(2)
      );

      if (ordersSnapshot.empty) {
        return { type: "not_found" as const };
      }

      if (ordersSnapshot.size > 1) {
        return { type: "error" as const, error: "Duplicate mapping", status: 409 };
      }

      const orderDoc = ordersSnapshot.docs[0];
      const orderData = orderDoc.data();

      if (orderData?.status !== "pending_payment" && orderData?.status !== "payment_failed") {
        return { type: "already_processed" as const };
      }
      const priorFailure = orderData?.paymentFailure as { paymentId?: string; providerCreatedAt?: number } | undefined;
      if (priorFailure?.paymentId === attemptId || (priorFailure?.providerCreatedAt && priorFailure.providerCreatedAt >= attemptCreatedAt)) {
        return { type: "already_processed" as const };
      }

      t.update(orderDoc.ref, {
        status: "payment_failed",
        paymentFailure: { errorCode, errorDescription, paymentId: attemptId, providerCreatedAt: attemptCreatedAt, failedAt: Timestamp.fromMillis(attemptCreatedAt * 1000) },
        updatedAt: Timestamp.now(),
      });

      const auditLogRef = db.collection("auditLogs").doc();
      t.set(auditLogRef, {
        actorUid: "razorpay-webhook",
        action: "payment.failed",
        targetPath: `orders/${orderDoc.id}`,
        beforeState: { status: "pending_payment" },
        afterState: { status: "payment_failed", errorCode, errorDescription },
        timestamp: Timestamp.now(),
      });

      return { type: "success" as const, orderDoc, orderData };
    });

    if (result.type === "not_found") {
      console.error("Order not found for failed payment, razorpayOrderId:", orderId);
      return jsonNoStore({ status: "ok" });
    }

    if (result.type === "error") {
      return jsonNoStore({ error: result.error }, { status: result.status });
    }

    if (result.type === "already_processed") {
      return jsonNoStore({ status: "already_processed" });
    }

    const orderDoc = result.orderDoc!;
    const orderData = result.orderData!;

    if (orderData?.userId) {
      createNotification({
        userId: orderData.userId,
        type: "payment.failed",
        title: "Payment Failed",
        body: `Your payment of ₹${orderData.grandTotal} failed. ${errorDescription ? `Reason: ${errorDescription}` : "Please try again."}`,
        link: `/order/${orderDoc.id}`,
        metadata: { orderId: orderDoc.id, errorCode, errorDescription },
      }).catch(err => {
        console.error("Failed to create failed payment notification:", err);
      });
    }

    console.warn(`Payment failed for order ${orderDoc.id}:`, errorCode, errorDescription);
    return jsonNoStore({ status: "ok" });
  } catch (err) {
    console.error("Transaction failed for payment.failed:", err);
    return jsonNoStore({ error: "Transaction failed" }, { status: 500 });
  }
}

async function handlePaymentCaptured(
  db: FirebaseFirestore.Firestore,
  payment: Record<string, unknown>,
  orderId: string,
  paymentId: string
): Promise<NextResponse> {
  if (!orderId) {
    return jsonNoStore({ error: "orderId missing from payload" }, { status: 400 });
  }

  const paymentAmount = payment.amount as number;
  const paymentCurrency = payment.currency as string;
  const paymentStatus = payment.status as string;

  if (paymentStatus !== "captured") {
    console.error("Payment status not captured:", paymentStatus);
    return jsonNoStore({ error: "Payment not captured" }, { status: 400 });
  }
  const providerCreatedAt = Number(payment.created_at);
  if (!paymentId || !Number.isFinite(providerCreatedAt) || providerCreatedAt <= 0 || !Number.isInteger(paymentAmount)) {
    return jsonNoStore({ error: "Captured payment attempt metadata is invalid" }, { status: 400 });
  }

  try {
    const result = await db.runTransaction(async (t) => {
      const ordersSnapshot = await t.get(
        db.collection("orders").where("razorpayOrderId", "==", orderId).limit(2)
      );

      if (ordersSnapshot.empty) {
        return { type: "error" as const, error: "Order not found", status: 404 };
      }

      if (ordersSnapshot.size > 1) {
        return { type: "error" as const, error: "Duplicate mapping", status: 409 };
      }

      const orderDoc = ordersSnapshot.docs[0];
      const orderData = orderDoc.data();
      const updatedAt = Timestamp.now();

      // RT-NEW-01: Late payment.captured arriving on an already-cancelled order.
      // NEVER resurrect status to "paid"; record evidence & CRITICAL incident for refund reconciliation.
      if (orderData?.status === "cancelled") {
        if (orderData.paymentId === paymentId && orderData.lateCaptureOnTerminalStatusAt) {
          return { type: "already_recorded" as const };
        }

        const expectedAmount = Math.round(Number(orderData.grandTotal) * 100);
        if (
          paymentCurrency !== "INR" ||
          !Number.isFinite(Number(orderData.grandTotal)) ||
          Number(orderData.grandTotal) <= 0 ||
          paymentAmount !== expectedAmount
        ) {
          t.set(db.collection("auditLogs").doc(`late_capture_mismatch_${orderDoc.id}_${paymentId}`), {
            actorUid: "razorpay-webhook",
            action: "payment.captured.late_mismatch",
            targetPath: `orders/${orderDoc.id}`,
            beforeState: { status: "cancelled", grandTotal: orderData.grandTotal ?? null },
            afterState: {
              status: "cancelled",
              code: "LATE_CAPTURE_AMOUNT_OR_CURRENCY_MISMATCH",
              paymentId,
              observedAmountPaise: paymentAmount,
              expectedAmountPaise: expectedAmount,
              observedCurrency: paymentCurrency,
            },
            timestamp: updatedAt,
          });
          t.set(db.collection("incidents").doc(`late_capture_mismatch_${orderDoc.id}_${paymentId}`), {
            failureId: "PAYMENT_PROCESSING_ERROR",
            scope: "PLATFORM",
            responsibleRole: "PLATFORM_OWNER",
            merchantId: orderData.merchantId ?? null,
            orderId: orderDoc.id,
            paymentId,
            code: "LATE_CAPTURE_AMOUNT_OR_CURRENCY_MISMATCH",
            severity: "CRITICAL",
            dedupKey: `late_capture_mismatch:${orderDoc.id}:${paymentId}`,
            description: `Late payment.captured on cancelled order ${orderDoc.id} had amount/currency mismatch (got ${paymentAmount} ${paymentCurrency}, expected ${expectedAmount} INR).`,
            status: "open",
            createdAt: updatedAt,
            updatedAt,
          });
          return {
            type: "error" as const,
            error: "Late capture amount or currency mismatch",
            code: "LATE_CAPTURE_AMOUNT_OR_CURRENCY_MISMATCH",
            status: 400,
          };
        }

        t.update(orderDoc.ref, {
          paymentId,
          capturedAmountPaise: paymentAmount,
          capturedCurrency: "INR",
          capturedEvidenceSource: "payment_captured_webhook",
          lateCaptureOnTerminalStatusAt: updatedAt,
          lateCaptureReconciliationRequired: true,
          updatedAt,
        });

        t.set(db.collection("auditLogs").doc(`late_capture_${orderDoc.id}_${paymentId}`), {
          actorUid: "razorpay-webhook",
          action: "payment.captured.late_on_cancelled",
          targetPath: `orders/${orderDoc.id}`,
          beforeState: { status: "cancelled", paymentId: orderData.paymentId ?? null },
          afterState: {
            status: "cancelled",
            code: "PAYMENT_CAPTURED_ON_CANCELLED_ORDER",
            paymentId,
            capturedAmountPaise: paymentAmount,
            capturedCurrency: "INR",
            lateCaptureReconciliationRequired: true,
          },
          timestamp: updatedAt,
        });

        t.set(db.collection("incidents").doc(`late_capture_${orderDoc.id}_${paymentId}`), {
          failureId: "PAYMENT_PROCESSING_ERROR",
          scope: "PLATFORM",
          responsibleRole: "PLATFORM_OWNER",
          merchantId: orderData.merchantId ?? null,
          orderId: orderDoc.id,
          paymentId,
          code: "PAYMENT_CAPTURED_ON_CANCELLED_ORDER",
          severity: "CRITICAL",
          dedupKey: `late_capture:${orderDoc.id}:${paymentId}`,
          description: `Payment ${paymentId} (${paymentAmount} paise INR) was captured after order ${orderDoc.id} was cancelled; full refund reconciliation required.`,
          status: "open",
          createdAt: updatedAt,
          updatedAt,
        });

        return { type: "late_capture_recorded" as const, orderId: orderDoc.id };
      }

      if (paymentCurrency !== "INR") {
        console.error("Invalid currency:", paymentCurrency);
        return { type: "error" as const, error: "Invalid currency", status: 400 };
      }

      if (orderData?.status !== "pending_payment" && orderData?.status !== "payment_failed") {
        return { type: "already_processed" as const };
      }
      if (orderData?.status === "payment_failed") {
        const failure = orderData.paymentFailure as { paymentId?: string; providerCreatedAt?: number } | undefined;
        const createdAt = providerCreatedAt;
        if (!failure?.paymentId || !failure.providerCreatedAt || !Number.isFinite(createdAt) || createdAt <= failure.providerCreatedAt || paymentId === failure.paymentId) {
          return { type: "error" as const, error: "Payment attempt ordering is ambiguous; reconciliation required", status: 409 };
        }
      }

      const expectedAmount = Math.round(orderData.grandTotal * 100);
      if (paymentAmount !== expectedAmount) {
        console.error(`Amount mismatch. Expected ${expectedAmount}, got ${paymentAmount}`);
        return { type: "error" as const, error: "Amount mismatch", status: 400 };
      }

      const fulfillmentEffects = {
        paymentId,
        createdAt: providerCreatedAt,
        notification: "pending",
        coupon: orderData.couponCode ? "pending" : "not_required",
        analytics: "pending",
        loyalty: "pending",
        merchantNotification: "pending",
      };

      t.update(orderDoc.ref, {
        status: "paid",
        paymentId,
        capturedAmountPaise: paymentAmount,
        capturedCurrency: "INR",
        capturedEvidenceSource: "payment_captured_webhook",
        paidAt: updatedAt,
        updatedAt,
        fulfillmentEffects,
      });

      const auditLogRef = db.collection("auditLogs").doc();
      t.set(auditLogRef, {
        actorUid: "razorpay-webhook",
        action: "payment.captured",
        targetPath: `orders/${orderDoc.id}`,
        beforeState: { status: "pending_payment" },
        afterState: { status: "paid", paymentId },
        timestamp: Timestamp.now(),
      });

      return {
        type: "success" as const,
        orderDoc,
        orderData: {
          ...orderData,
          status: "paid",
          paymentId,
          capturedAmountPaise: paymentAmount,
          capturedCurrency: "INR",
          capturedEvidenceSource: "payment_captured_webhook",
          updatedAt,
          fulfillmentEffects,
        },
      };
    });

    if (result.type === "error") {
      return jsonNoStore(
        { error: result.error, ...("code" in result && result.code ? { code: result.code } : {}) },
        { status: result.status }
      );
    }

    if (result.type === "already_recorded") {
      return jsonNoStore({ status: "already_recorded" });
    }

    if (result.type === "late_capture_recorded") {
      return jsonNoStore({
        status: "reconciliation_required",
        code: "PAYMENT_CAPTURED_ON_CANCELLED_ORDER",
        orderId: result.orderId,
        paymentId,
      });
    }

    let orderDoc: FirebaseFirestore.QueryDocumentSnapshot;
    let orderData: FirebaseFirestore.DocumentData;
    if (result.type === "already_processed") {
      const winning = await db.collection("orders").where("razorpayOrderId", "==", orderId).limit(2).get();
      if (winning.size !== 1 || winning.docs[0].data().status !== "paid" || winning.docs[0].data().paymentId !== paymentId) {
        return jsonNoStore({ status: "already_processed" });
      }
      orderDoc = winning.docs[0];
      orderData = orderDoc.data();
      const priorEffects = orderData.fulfillmentEffects as Record<string, unknown> | undefined;
      if (!priorEffects || priorEffects.paymentId !== paymentId) {
        return jsonNoStore({ error: "Historical fulfillment state is ambiguous; reconciliation required" }, { status: 409 });
      }
    } else {
      orderDoc = result.orderDoc!;
      orderData = result.orderData!;
    }

    const capturedAt = providerCreatedAt;
    if (!Number.isFinite(capturedAt) || capturedAt <= 0 || orderData.status !== "paid" || orderData.paymentId !== paymentId) {
      return jsonNoStore({ error: "Captured payment metadata is invalid" }, { status: 400 });
    }
    const results = await resumeInternalEffects(db, orderDoc.id, orderData, paymentId, capturedAt);
    results.push(await resumeMerchantNotification(db, orderDoc.id, paymentId, orderData));

    const failures = results.filter(r => r.status === "failed" || r.status === "pending_or_sent");
    if (failures.length > 0) {
      console.error(JSON.stringify({ level: "error", message: "Payment fulfillment effects remain pending", orderId: orderDoc.id, failures }));
      return jsonNoStore({ status: "fulfillment_pending", sideEffects: results }, { status: 500 });
    }

    return jsonNoStore({ status: "ok", sideEffects: results });
  } catch (err) {
    console.error("Transaction failed for payment.captured:", err);
    return jsonNoStore({ error: "Transaction failed" }, { status: 500 });
  }
}

async function handleRefundWebhook(
  db: FirebaseFirestore.Firestore,
  event: "refund.processed" | "refund.failed",
  refund: Record<string, unknown>,
  paymentEntity: Record<string, unknown> | null
): Promise<NextResponse> {
  const refundId = typeof refund.id === "string" && refund.id.trim() ? refund.id.trim() : null;
  const paymentId =
    typeof refund.payment_id === "string" && refund.payment_id.trim()
      ? refund.payment_id.trim()
      : null;

  if (!refundId || !paymentId) {
    return jsonNoStore(
      { error: "Refund id and payment_id are required" },
      { status: 400 }
    );
  }

  const rawNotes =
    refund.notes && typeof refund.notes === "object" && !Array.isArray(refund.notes)
      ? (refund.notes as Record<string, unknown>)
      : null;
  const notesOrderId =
    typeof rawNotes?.orderId === "string" && rawNotes.orderId.trim().length > 0
      ? rawNotes.orderId.trim()
      : null;

  const rawRefundAmount = refund.amount;
  const refundAmountPaise =
    typeof rawRefundAmount === "number" &&
    Number.isInteger(rawRefundAmount) &&
    rawRefundAmount > 0
      ? rawRefundAmount
      : null;
  const refundCurrency =
    typeof refund.currency === "string" ? refund.currency.trim().toUpperCase() : null;

  try {
    const txOutcome = await db.runTransaction(async (tx) => {
      // RT-NEW-03: Authoritative transactional lookup strictly BEFORE any writes
      const ordersSnap = await tx.get(
        db.collection("orders").where("paymentId", "==", paymentId).limit(2)
      );
      const nowTs = Timestamp.now();

      // 2 matches -> duplicate paymentId mapping anomaly (abort business mutation)
      if (ordersSnap.size > 1) {
        const orderIds = ordersSnap.docs.map((d) => d.id);
        tx.set(db.collection("auditLogs").doc(`dup_payment_${paymentId}_${refundId}`), {
          actorUid: "razorpay-webhook",
          action: "refund.duplicate_payment_mapping",
          targetPath: `orders/${orderIds.join(",")}`,
          beforeState: { orderIds, paymentId },
          afterState: { code: "DUPLICATE_PAYMENT_ID_MAPPING", refundId },
          timestamp: nowTs,
        });
        tx.set(db.collection("incidents").doc(`dup_payment_${paymentId}_${refundId}`), {
          failureId: "PAYMENT_PROCESSING_ERROR",
          scope: "PLATFORM",
          responsibleRole: "PLATFORM_OWNER",
          merchantId: null,
          orderId: null,
          paymentId,
          refundId,
          code: "DUPLICATE_PAYMENT_ID_MAPPING",
          severity: "CRITICAL",
          dedupKey: `dup_payment:${paymentId}:${refundId}`,
          description: `Multiple orders (${orderIds.join(", ")}) share paymentId ${paymentId} during ${event} (${refundId}).`,
          status: "open",
          createdAt: nowTs,
          updatedAt: nowTs,
        });
        return {
          kind: "error" as const,
          status: 409,
          error: "Duplicate paymentId mapping across orders",
          code: "DUPLICATE_PAYMENT_ID_MAPPING",
        };
      }

      // 0 matches -> inspect notes.orderId for unpaid order vs unknown payment
      if (ordersSnap.empty) {
        if (notesOrderId && !notesOrderId.includes("/") && !notesOrderId.includes("..")) {
          const noteOrderSnap = await tx.get(db.collection("orders").doc(notesOrderId));
          if (noteOrderSnap.exists) {
            const noteOrderData = noteOrderSnap.data() as Record<string, unknown>;
            const noteStatus = String(noteOrderData.status || "");
            const notePaymentId =
              typeof noteOrderData.paymentId === "string" ? noteOrderData.paymentId.trim() : "";
            if (
              !notePaymentId ||
              noteStatus === "pending_payment" ||
              noteStatus === "payment_failed"
            ) {
              return {
                kind: "error" as const,
                status: 409,
                error: "Referenced order does not have a captured payment",
                code: "CANNOT_REFUND_UNPAID_ORDER",
              };
            }
          }
        }
        return { kind: "unknown_payment" as const };
      }

      const orderDoc = ordersSnap.docs[0];
      const orderData = orderDoc.data() as Record<string, unknown>;
      const curAttempt =
        orderData.refundAttempt && typeof orderData.refundAttempt === "object"
          ? (orderData.refundAttempt as Partial<OrderRefundAttempt>)
          : null;

      // notes.orderId mismatch -> mark order reconciliation_required, 0 status/coupon/rider/outbox mutations
      if (notesOrderId && notesOrderId !== orderDoc.id) {
        const updatedAttempt: OrderRefundAttempt = {
          idempotencyKey: curAttempt?.idempotencyKey ?? `webhook_${refundId}`,
          paymentId,
          requestPayload: curAttempt?.requestPayload ?? {
            speed: "normal",
            notes: { orderId: orderDoc.id, initiatedBy: "razorpay-webhook" },
          },
          providerStatus: "reconciliation_required",
          razorpayRefundId: refundId,
          providerAmountPaise: refundAmountPaise,
          providerCurrency: refundCurrency,
          providerCoverage: curAttempt?.providerCoverage ?? "unknown",
          lease: null,
          lastError: `Webhook notes.orderId '${notesOrderId}' does not match matched order '${orderDoc.id}'`,
          lastErrorCode: "REFUND_ORDER_NOTE_MISMATCH",
          initiatedBy: curAttempt?.initiatedBy ?? "razorpay-webhook",
          initiatedAt: curAttempt?.initiatedAt ?? nowTs,
          updatedAt: nowTs,
        };
        tx.update(orderDoc.ref, {
          refundAttempt: updatedAttempt,
          updatedAt: nowTs,
        });
        tx.set(db.collection("auditLogs").doc(`refund_note_mismatch_${orderDoc.id}_${refundId}`), {
          actorUid: "razorpay-webhook",
          action: "refund.note_mismatch",
          targetPath: `orders/${orderDoc.id}`,
          beforeState: { status: orderData.status, paymentId },
          afterState: {
            status: orderData.status,
            code: "REFUND_ORDER_NOTE_MISMATCH",
            matchedOrderId: orderDoc.id,
            notesOrderId,
            refundId,
          },
          timestamp: nowTs,
        });
        tx.set(db.collection("incidents").doc(`refund_note_mismatch_${orderDoc.id}_${refundId}`), {
          failureId: "PAYMENT_PROCESSING_ERROR",
          scope: "PLATFORM",
          responsibleRole: "PLATFORM_OWNER",
          merchantId: orderData.merchantId ?? null,
          orderId: orderDoc.id,
          paymentId,
          refundId,
          code: "REFUND_ORDER_NOTE_MISMATCH",
          severity: "CRITICAL",
          dedupKey: `refund_note_mismatch:${orderDoc.id}:${refundId}`,
          description: `Refund webhook ${refundId} for payment ${paymentId} matched order ${orderDoc.id} but notes.orderId was ${notesOrderId}.`,
          status: "open",
          createdAt: nowTs,
          updatedAt: nowTs,
        });
        return {
          kind: "reconciliation_required" as const,
          code: "REFUND_ORDER_NOTE_MISMATCH",
        };
      }

      // Already refunded with same refundId -> idempotent 200
      if (orderData.status === "refunded" && curAttempt?.razorpayRefundId === refundId) {
        return { kind: "already_processed" as const };
      }

      if (event === "refund.failed") {
        if (orderData.status === "refunded") {
          return { kind: "already_processed" as const };
        }
        const activeRefundId =
          typeof curAttempt?.razorpayRefundId === "string" &&
          curAttempt.razorpayRefundId.trim().length > 0
            ? curAttempt.razorpayRefundId.trim()
            : null;
        const isStaleRefundFailed =
          curAttempt?.providerStatus === "processed" ||
          (activeRefundId !== null &&
            activeRefundId !== refundId &&
            curAttempt?.providerStatus !== "failed");
        if (isStaleRefundFailed) {
          return {
            kind: "stale_refund_failed" as const,
            orderId: orderDoc.id,
            activeRefundId,
            activeProviderStatus: curAttempt?.providerStatus ?? null,
          };
        }
        const failedAttempt: OrderRefundAttempt = {
          idempotencyKey: curAttempt?.idempotencyKey ?? `webhook_${refundId}`,
          paymentId,
          requestPayload: curAttempt?.requestPayload ?? {
            speed: "normal",
            notes: { orderId: orderDoc.id, initiatedBy: "razorpay-webhook" },
          },
          providerStatus: "failed",
          razorpayRefundId: refundId,
          providerAmountPaise: refundAmountPaise ?? curAttempt?.providerAmountPaise ?? null,
          providerCurrency: refundCurrency ?? curAttempt?.providerCurrency ?? null,
          providerCoverage: curAttempt?.providerCoverage ?? null,
          lease: null,
          lastError: "Razorpay webhook reported refund.failed",
          lastErrorCode: "REFUND_FAILED",
          initiatedBy: curAttempt?.initiatedBy ?? "razorpay-webhook",
          initiatedAt: curAttempt?.initiatedAt ?? nowTs,
          updatedAt: nowTs,
        };
        tx.update(orderDoc.ref, {
          refundAttempt: failedAttempt,
          updatedAt: nowTs,
        });
        tx.set(db.collection("auditLogs").doc(`refund_failed_${orderDoc.id}_${refundId}`), {
          actorUid: "razorpay-webhook",
          action: "refund.failed",
          targetPath: `orders/${orderDoc.id}`,
          beforeState: { status: orderData.status, paymentId },
          afterState: { status: orderData.status, refundId, providerStatus: "failed" },
          timestamp: nowTs,
        });
        return { kind: "refund_failed_recorded" as const };
      }

      // Defense-in-depth: never process refund.processed on an unpaid order
      if (orderData.status === "pending_payment" || orderData.status === "payment_failed") {
        return {
          kind: "error" as const,
          status: 409,
          error: "Order does not have a captured payment",
          code: "CANNOT_REFUND_UNPAID_ORDER",
        };
      }

      // event === "refund.processed": verify authoritative captured payment + full refund coverage
      let capturedEvidence:
        | {
            capturedAmountPaise: number;
            capturedCurrency: "INR";
            capturedEvidenceSource: "webhook_payment_entity";
          }
        | undefined;

      let effectiveOrderData = orderData;
      const initialCaptured = getAuthoritativeCapturedPayment(orderData);
      if (!initialCaptured.ok && paymentEntity) {
        const peId = paymentEntity.id;
        const peStatus = paymentEntity.status;
        const peCurrency =
          typeof paymentEntity.currency === "string"
            ? paymentEntity.currency.trim().toUpperCase()
            : null;
        const peAmount = paymentEntity.amount;
        if (
          peId === paymentId &&
          (peStatus === "captured" || peStatus === "refunded") &&
          peCurrency === "INR" &&
          typeof peAmount === "number" &&
          Number.isInteger(peAmount) &&
          peAmount > 0
        ) {
          capturedEvidence = {
            capturedAmountPaise: peAmount,
            capturedCurrency: "INR",
            capturedEvidenceSource: "webhook_payment_entity",
          };
          effectiveOrderData = {
            ...orderData,
            capturedAmountPaise: peAmount,
            capturedCurrency: "INR",
            capturedEvidenceSource: "webhook_payment_entity",
          };
        }
      }

      const capturedCheck = getAuthoritativeCapturedPayment(effectiveOrderData);
      let reconcileCode: string | null = null;
      let coverage: RefundProviderCoverage = "unknown";

      if (!capturedCheck.ok) {
        reconcileCode = capturedCheck.code;
        coverage = "unknown";
      } else if (refundCurrency !== "INR") {
        reconcileCode = "REFUND_CURRENCY_MISMATCH";
        coverage = "unknown";
      } else if (refundAmountPaise === null) {
        reconcileCode = "REFUND_AMOUNT_MISMATCH";
        coverage = "unknown";
      } else if (refundAmountPaise < capturedCheck.capturedAmountPaise) {
        reconcileCode = "PARTIAL_REFUND_CANNOT_MARK_ORDER_REFUNDED";
        coverage = "partial";
      } else if (refundAmountPaise !== capturedCheck.capturedAmountPaise) {
        reconcileCode = "REFUND_AMOUNT_MISMATCH";
        coverage = "mismatch";
      } else {
        coverage = "full";
      }

      if (reconcileCode) {
        const recAttempt: OrderRefundAttempt = {
          idempotencyKey: curAttempt?.idempotencyKey ?? `webhook_${refundId}`,
          paymentId,
          requestPayload: curAttempt?.requestPayload ?? {
            speed: "normal",
            notes: { orderId: orderDoc.id, initiatedBy: "razorpay-webhook" },
          },
          providerStatus: "reconciliation_required",
          razorpayRefundId: refundId,
          providerAmountPaise: refundAmountPaise,
          providerCurrency: refundCurrency,
          providerCoverage: coverage,
          lease: null,
          lastError: `Webhook refund.processed requires reconciliation (${reconcileCode})`,
          lastErrorCode: reconcileCode,
          initiatedBy: curAttempt?.initiatedBy ?? "razorpay-webhook",
          initiatedAt: curAttempt?.initiatedAt ?? nowTs,
          updatedAt: nowTs,
        };
        tx.update(orderDoc.ref, {
          refundAttempt: recAttempt,
          updatedAt: nowTs,
        });
        tx.set(db.collection("incidents").doc(`refund_reconcile_${orderDoc.id}_${refundId}`), {
          failureId: "PAYMENT_PROCESSING_ERROR",
          scope: "PLATFORM",
          responsibleRole: "PLATFORM_OWNER",
          merchantId: orderData.merchantId ?? null,
          orderId: orderDoc.id,
          paymentId,
          refundId,
          code: reconcileCode,
          providerCoverage: coverage,
          severity: "CRITICAL",
          dedupKey: `refund_reconcile:${orderDoc.id}:${refundId}`,
          description: `Refund webhook ${refundId} for order ${orderDoc.id} could not auto-finalize (${reconcileCode}).`,
          status: "open",
          createdAt: nowTs,
          updatedAt: nowTs,
        });
        return {
          kind: "reconciliation_required" as const,
          code: reconcileCode,
        };
      }

      // Valid full refund.processed -> invoke single idempotent transactional finalizer inside same tx
      const finalized = await finalizeVerifiedFullRefundInTx(tx, db, orderDoc, {
        orderId: orderDoc.id,
        refundId,
        paymentId,
        amountPaise: refundAmountPaise!,
        currency: "INR",
        actorUid: "razorpay-webhook",
        actorRole: "system",
        source: "razorpay_webhook",
        nowTs,
        capturedEvidence,
      });

      if (finalized.kind === "already_finalized") {
        return { kind: "already_processed" as const };
      }

      if (finalized.kind !== "finalized") {
        return {
          kind: "error" as const,
          status: 409,
          error: "Refund finalization rejected due to payment mismatch",
          code: "REFUND_PAYMENT_MISMATCH",
        };
      }

      return {
        kind: "finalized" as const,
        orderId: orderDoc.id,
        finalized,
      };
    });

    if (txOutcome.kind === "error") {
      return jsonNoStore(
        { error: txOutcome.error, code: txOutcome.code },
        { status: txOutcome.status }
      );
    }

    if (txOutcome.kind === "unknown_payment") {
      console.warn(
        JSON.stringify({
          level: "warn",
          code: "REFUND_WEBHOOK_UNKNOWN_PAYMENT",
          event,
          paymentId,
          refundId,
        })
      );
      return jsonNoStore({ status: "ignored_unknown_payment" });
    }

    if (txOutcome.kind === "already_processed") {
      return jsonNoStore({ status: "already_processed" });
    }

    if (txOutcome.kind === "stale_refund_failed") {
      console.warn(
        JSON.stringify({
          level: "warn",
          code: "STALE_REFUND_FAILED_IGNORED",
          orderId: txOutcome.orderId,
          staleRefundId: refundId,
          activeRefundId: txOutcome.activeRefundId,
          activeProviderStatus: txOutcome.activeProviderStatus,
        })
      );
      return jsonNoStore({ status: "already_processed" });
    }

    if (txOutcome.kind === "reconciliation_required") {
      return jsonNoStore({
        status: "reconciliation_required",
        code: txOutcome.code,
      });
    }

    if (txOutcome.kind === "refund_failed_recorded") {
      return jsonNoStore({ status: "ok" });
    }

    await flushRefundOutboxJobsBestEffort(db, {
      orderId: txOutcome.orderId,
      actorUid: "razorpay-webhook",
      notifyOutboxId: txOutcome.finalized.notifyOutboxId,
      alertOutboxId: txOutcome.finalized.alertOutboxId,
      notification: txOutcome.finalized.notification,
    });

    return jsonNoStore({
      status: "ok",
      orderId: txOutcome.orderId,
      refundId,
    });
  } catch (err) {
    console.error(`Transaction failed for ${event}:`, err);
    return jsonNoStore({ error: "Transaction failed" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();

    // RT-NEW-02: Strict fail-closed secret & signature verification in EVERY environment
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() ?? "";
    if (!webhookSecret) {
      console.error("RAZORPAY_WEBHOOK_SECRET is not configured — rejecting webhook");
      return jsonNoStore({ error: "Webhook secret not configured" }, { status: 500 });
    }

    const signature = request.headers.get("x-razorpay-signature");
    if (!signature) {
      return jsonNoStore({ error: "Missing x-razorpay-signature header" }, { status: 401 });
    }

    const expectedSig = await createHmacSha256(rawBody, webhookSecret);
    const { timingSafeEqual } = await import("crypto");
    const sigBuf = Buffer.from(signature, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");

    if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
      return jsonNoStore({ error: "Invalid signature" }, { status: 401 });
    }

    getAdminApp();
    const db = getFirestore();

    const payload = JSON.parse(rawBody);
    const event = payload.event;

    if (event === "refund.processed" || event === "refund.failed") {
      const refund = payload.payload?.refund?.entity;
      if (!refund || typeof refund !== "object") {
        return jsonNoStore({ error: "Invalid refund payload" }, { status: 400 });
      }
      const paymentEntity =
        payload.payload?.payment?.entity && typeof payload.payload.payment.entity === "object"
          ? (payload.payload.payment.entity as Record<string, unknown>)
          : null;
      return handleRefundWebhook(db, event, refund as Record<string, unknown>, paymentEntity);
    }

    const payment = payload.payload?.payment?.entity;
    if (!payment) {
      return jsonNoStore({ error: "Invalid payload" }, { status: 400 });
    }

    const orderId: string = typeof payment.order_id === "string" ? payment.order_id : "";

    switch (event) {
      case "payment.failed":
        return handlePaymentFailed(db, payment, orderId);
      case "payment.captured":
        return handlePaymentCaptured(db, payment, orderId, (payment.id as string) ?? "");
      default:
        return jsonNoStore({ status: "ignored" });
    }
  } catch (err: unknown) {
    console.error("Webhook error:", err);
    return jsonNoStore({ error: "Internal server error" }, { status: 500 });
  }
}
