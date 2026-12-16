// ============================================================
// POST /api/v1/webhooks/razorpay — Razorpay Webhook
// Module 3 — Handles payment.captured and payment.failed events
// Module 10 — Uses getDispatcher() pattern for merchant notify
// Module 18 — Sends payment.success / payment.failed notifications
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import * as crypto from "crypto";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp, FieldValue } from "firebase-admin/firestore";
import { notifyMerchantOnOrderPaid } from "@/lib/notify/merchantNotifier";
import { createNotification } from "@/lib/notify/createNotification";


export const maxDuration = 30;

async function createHmacSha256(data: string, secret: string): Promise<string> {
  const { createHmac } = await import("crypto");
  return createHmac("sha256", secret).update(data).digest("hex");
}


const EFFECT_NAMES = ["notification", "coupon", "analytics", "loyalty"] as const;
type EffectName = typeof EFFECT_NAMES[number];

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

        // All reads precede every write. Each side effect and its order completion
        // marker are committed together, so delivery retries cannot double-increment.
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

  // External dispatch intentionally occurs outside Firestore transaction callbacks.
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
    return NextResponse.json({ error: "orderId missing from payload" }, { status: 400 });
  }

  const errorCode = (payment.error_code as string) ?? null;
  const errorDescription = (payment.error_description as string) ?? null;
  const attemptId = typeof payment.id === "string" ? payment.id : "";
  const attemptCreatedAt = Number(payment.created_at);
  if (!attemptId || !Number.isFinite(attemptCreatedAt) || attemptCreatedAt <= 0) return NextResponse.json({ error: "Payment attempt metadata is required" }, { status: 400 });

  try {
    const result = await db.runTransaction(async (t) => {
      const ordersSnapshot = await t.get(
        db.collection("orders").where("razorpayOrderId", "==", orderId).limit(2)
      );

      if (ordersSnapshot.empty) {
        return { type: "not_found" };
      }

      if (ordersSnapshot.size > 1) {
        return { type: "error", error: "Duplicate mapping", status: 409 };
      }

      const orderDoc = ordersSnapshot.docs[0];
      const orderData = orderDoc.data();

      if (orderData?.status !== "pending_payment" && orderData?.status !== "payment_failed") {
        return { type: "already_processed" };
      }
      const priorFailure = orderData?.paymentFailure as { paymentId?: string; providerCreatedAt?: number } | undefined;
      if (priorFailure?.paymentId === attemptId || (priorFailure?.providerCreatedAt && priorFailure.providerCreatedAt >= attemptCreatedAt)) {
        return { type: "already_processed" };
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

      return { type: "success", orderDoc, orderData };
    });

    if (result.type === "not_found") {
      console.error("Order not found for failed payment, razorpayOrderId:", orderId);
      return NextResponse.json({ status: "ok" });
    }

    if (result.type === "error") {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    if (result.type === "already_processed") {
      return NextResponse.json({ status: "already_processed" });
    }

    const orderDoc = result.orderDoc!;
    const orderData = result.orderData!;

    // Module 18: Payment failed notification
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
    return NextResponse.json({ status: "ok" });
  } catch (err) {
    console.error("Transaction failed for payment.failed:", err);
    return NextResponse.json({ error: "Transaction failed" }, { status: 500 });
  }
}

async function handlePaymentCaptured(
  db: FirebaseFirestore.Firestore,
  payment: Record<string, unknown>,
  orderId: string,
  paymentId: string
): Promise<NextResponse> {
  if (!orderId) {
    return NextResponse.json({ error: "orderId missing from payload" }, { status: 400 });
  }

  const paymentAmount = payment.amount as number;
  const paymentCurrency = payment.currency as string;
  const paymentStatus = payment.status as string;

  if (paymentStatus !== "captured") {
    console.error("Payment status not captured:", paymentStatus);
    return NextResponse.json({ error: "Payment not captured" }, { status: 400 });
  }
  const providerCreatedAt = Number(payment.created_at);
  if (!paymentId || !Number.isFinite(providerCreatedAt) || providerCreatedAt <= 0 || !Number.isInteger(paymentAmount)) {
    return NextResponse.json({ error: "Captured payment attempt metadata is invalid" }, { status: 400 });
  }

  if (paymentCurrency !== "INR") {
    console.error("Invalid currency:", paymentCurrency);
    return NextResponse.json({ error: "Invalid currency" }, { status: 400 });
  }

  try {
    const result = await db.runTransaction(async (t) => {
      const ordersSnapshot = await t.get(
        db.collection("orders").where("razorpayOrderId", "==", orderId).limit(2)
      );

      if (ordersSnapshot.empty) {
        return { type: "error", error: "Order not found", status: 404 };
      }

      if (ordersSnapshot.size > 1) {
        return { type: "error", error: "Duplicate mapping", status: 409 };
      }

      const orderDoc = ordersSnapshot.docs[0];
      const orderData = orderDoc.data();

      if (orderData?.status !== "pending_payment" && orderData?.status !== "payment_failed") {
        return { type: "already_processed" };
      }
      if (orderData?.status === "payment_failed") {
        const failure = orderData.paymentFailure as { paymentId?: string; providerCreatedAt?: number } | undefined;
        const createdAt = providerCreatedAt;
        if (!failure?.paymentId || !failure.providerCreatedAt || !Number.isFinite(createdAt) || createdAt <= failure.providerCreatedAt || paymentId === failure.paymentId) {
          return { type: "error", error: "Payment attempt ordering is ambiguous; reconciliation required", status: 409 };
        }
      }

      const expectedAmount = Math.round(orderData.grandTotal * 100);
      if (paymentAmount !== expectedAmount) {
        console.error(`Amount mismatch. Expected ${expectedAmount}, got ${paymentAmount}`);
        return { type: "error", error: "Amount mismatch", status: 400 };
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
      const updatedAt = Timestamp.now();

      t.update(orderDoc.ref, {
        status: "paid",
        paymentId,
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
        type: "success",
        orderDoc,
        orderData: {
          ...orderData,
          status: "paid",
          paymentId,
          updatedAt,
          fulfillmentEffects,
        },
      };
    });

    if (result.type === "error") {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    let orderDoc: FirebaseFirestore.QueryDocumentSnapshot;
    let orderData: FirebaseFirestore.DocumentData;
    if (result.type === "already_processed") {
      const winning = await db.collection("orders").where("razorpayOrderId", "==", orderId).limit(2).get();
      if (winning.size !== 1 || winning.docs[0].data().status !== "paid" || winning.docs[0].data().paymentId !== paymentId) {
        return NextResponse.json({ status: "already_processed" });
      }
      orderDoc = winning.docs[0];
      orderData = orderDoc.data();
      const priorEffects = orderData.fulfillmentEffects as Record<string, unknown> | undefined;
      if (!priorEffects || priorEffects.paymentId !== paymentId) {
        return NextResponse.json({ error: "Historical fulfillment state is ambiguous; reconciliation required" }, { status: 409 });
      }
    } else {
      orderDoc = result.orderDoc!;
      orderData = result.orderData!;
    }

    const capturedAt = providerCreatedAt;
    if (!Number.isFinite(capturedAt) || capturedAt <= 0 || orderData.status !== "paid" || orderData.paymentId !== paymentId) {
      return NextResponse.json({ error: "Captured payment metadata is invalid" }, { status: 400 });
    }
    const results = await resumeInternalEffects(db, orderDoc.id, orderData, paymentId, capturedAt);
    results.push(await resumeMerchantNotification(db, orderDoc.id, paymentId, orderData));

    const failures = results.filter(r => r.status === "failed" || r.status === "pending_or_sent");
    if (failures.length > 0) {
      console.error(JSON.stringify({ level: "error", message: "Payment fulfillment effects remain pending", orderId: orderDoc.id, failures }));
      return NextResponse.json({ status: "fulfillment_pending", sideEffects: results }, { status: 500 });
    }

    return NextResponse.json({ status: "ok", sideEffects: results });
  } catch (err) {
    console.error("Transaction failed for payment.captured:", err);
    return NextResponse.json({ error: "Transaction failed" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();

    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const signature = request.headers.get("x-razorpay-signature");

    if (!webhookSecret) {
      if (process.env.NODE_ENV === "production") {
        console.error("RAZORPAY_WEBHOOK_SECRET is not configured — rejecting webhook");
        return NextResponse.json({ error: "Webhook secret not configured" }, { status: 500 });
      }
      console.warn("RAZORPAY_WEBHOOK_SECRET not set — webhook signature verification skipped (dev only)");
    } else if (!signature) {
      return NextResponse.json({ error: "Missing x-razorpay-signature header" }, { status: 401 });
    } else {
      const expectedSig = await createHmacSha256(rawBody, webhookSecret);
      const { timingSafeEqual } = await import("crypto");
      
      const sigBuf = Buffer.from(signature, "utf8");
      const expectedBuf = Buffer.from(expectedSig, "utf8");
      
      if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
        return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
      }
    }

    getAdminApp();
    const db = getFirestore();

    const payload = JSON.parse(rawBody);
    const event = payload.event;
    const payment = payload.payload?.payment?.entity;

    if (!payment) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const orderId: string = typeof payment.order_id === "string" ? payment.order_id : "";

    switch (event) {
      case "payment.failed":
        return handlePaymentFailed(db, payment, orderId);
      case "payment.captured":
        return handlePaymentCaptured(db, payment, orderId, (payment.id as string) ?? "");
      default:
        return NextResponse.json({ status: "ignored" });
    }
  } catch (err: unknown) {
    console.error("Webhook error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
