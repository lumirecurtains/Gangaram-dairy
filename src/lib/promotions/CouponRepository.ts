// ============================================================
// COUPON REPOSITORY — Gangaram Promotions
// Module 14 — Abstracts Firestore reads for coupons
// ============================================================

import { getFirestore, Timestamp, FieldValue, type Firestore, type Transaction, type DocumentReference } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";

export interface CouponDocument {
  merchantId: string | null;
  discountPercent: number;
  maxUsesTotal: number;
  maxUsesPerUser: number;
  usesCount: number;
  expiresAt: FirebaseFirestore.Timestamp;
  isActive: boolean;
  
  // Version 2 Smart Coupon Extensions
  scope?: string;
  targetProductIds?: string[];
  targetCategories?: string[];
  comboProductIds?: string[];
  timeWindowStart?: string | null;
  timeWindowEnd?: string | null;
}

/**
 * Fetches a coupon by its code from /coupons/{couponCode}.
 * Returns null if the coupon doesn't exist.
 */
export async function getCoupon(couponCode: string): Promise<CouponDocument | null> {
  getAdminApp();
  const db = getFirestore();
  const snap = await db.collection("coupons").doc(couponCode).get();

  if (!snap.exists) return null;
  return snap.data() as CouponDocument;
}

/**
 * Gets the number of times a user has redeemed a specific coupon.
 */
export async function getUserRedemptionCount(
  userId: string,
  couponCode: string
): Promise<number> {
  getAdminApp();
  const db = getFirestore();
  const snap = await db
    .collection("couponRedemptions")
    .doc(`${userId}_${couponCode}`)
    .get();

  if (!snap.exists) return 0;
  return (snap.data()?.redeemedCount as number) || 0;
}

/**
 * Increments the usage counters for a coupon redemption.
 * Uses atomic increments for safety under concurrent requests.
 */
export async function recordCouponRedemption(
  userId: string,
  couponCode: string
): Promise<void> {
  getAdminApp();
  const db = getFirestore();

  const couponRef = db.collection("coupons").doc(couponCode);
  const redemptionRef = db.collection("couponRedemptions").doc(`${userId}_${couponCode}`);

  await db.runTransaction(async (transaction) => {
    transaction.set(couponRef, { usesCount: FieldValue.increment(1) }, { merge: true });
    transaction.set(redemptionRef, { redeemedCount: FieldValue.increment(1) }, { merge: true });
  });
}

/**
 * Creates or updates a coupon document.
 */
export async function upsertCoupon(
  couponCode: string,
  data: Partial<CouponDocument>
): Promise<void> {
  getAdminApp();
  const db = getFirestore();

  await db
    .collection("coupons")
    .doc(couponCode)
    .set(
      {
        ...data,
        updatedAt: Timestamp.now(),
      },
      { merge: true }
    );
}

/**
 * Deletes a coupon document.
 */
export async function deleteCoupon(couponCode: string): Promise<void> {
  getAdminApp();
  const db = getFirestore();
  await db.collection("coupons").doc(couponCode).delete();
}

export interface CouponRollbackSnapshot {
  couponCode: string;
  userId: string;
  couponRef: DocumentReference;
  redemptionRef: DocumentReference;
  couponExists: boolean;
  redemptionExists: boolean;
  currentUsesCount: number;
  currentRedeemedCount: number;
}

/**
 * Phase 1 (Read-Before-Write): Reads coupon and user redemption docs inside an open
 * Firestore transaction ONLY if this order actually completed a coupon redemption
 * (`fulfillmentEffects.coupon === "completed"`). Returns null for unpaid, failed,
 * non-coupon, or already rolled-back orders.
 */
export async function readCouponRollbackSnapshotTx(
  tx: Transaction,
  db: Firestore,
  orderData: Record<string, unknown>
): Promise<CouponRollbackSnapshot | null> {
  const couponCode =
    typeof orderData.couponCode === "string" && orderData.couponCode.trim().length > 0
      ? orderData.couponCode.trim().toUpperCase()
      : null;
  const userId =
    typeof orderData.userId === "string" && orderData.userId.trim().length > 0
      ? orderData.userId.trim()
      : null;
  const effects =
    orderData.fulfillmentEffects && typeof orderData.fulfillmentEffects === "object"
      ? (orderData.fulfillmentEffects as Record<string, unknown>)
      : null;

  if (!couponCode || !userId || effects?.coupon !== "completed") {
    return null;
  }

  const couponRef = db.collection("coupons").doc(couponCode);
  const redemptionRef = db.collection("couponRedemptions").doc(`${userId}_${couponCode}`);
  const [couponSnap, redemptionSnap] = await Promise.all([
    tx.get(couponRef),
    tx.get(redemptionRef),
  ]);

  const rawUses = Number(couponSnap.exists ? couponSnap.data()?.usesCount ?? 0 : 0);
  const rawRedeemed = Number(redemptionSnap.exists ? redemptionSnap.data()?.redeemedCount ?? 0 : 0);

  return {
    couponCode,
    userId,
    couponRef,
    redemptionRef,
    couponExists: couponSnap.exists,
    redemptionExists: redemptionSnap.exists,
    currentUsesCount: Number.isFinite(rawUses) && rawUses > 0 ? Math.floor(rawUses) : 0,
    currentRedeemedCount:
      Number.isFinite(rawRedeemed) && rawRedeemed > 0 ? Math.floor(rawRedeemed) : 0,
  };
}

/**
 * Phase 3 (Atomic Write): Safely decrements coupon usage counters (clamped at 0)
 * and marks `fulfillmentEffects.coupon = "rolled_back"` on the order update payload
 * inside the same Firestore transaction, guaranteeing idempotency across retries,
 * concurrent requests, and cancel-then-refund sequences.
 */
export function writeCouponRollbackTx(
  tx: Transaction,
  snapshot: CouponRollbackSnapshot | null,
  orderUpdate: Record<string, unknown>,
  nowTs: FirebaseFirestore.Timestamp = Timestamp.now()
): boolean {
  if (!snapshot) return false;

  if (snapshot.couponExists) {
    tx.update(snapshot.couponRef, {
      usesCount: Math.max(0, snapshot.currentUsesCount - 1),
      updatedAt: nowTs,
    });
  }

  if (snapshot.redemptionExists) {
    tx.update(snapshot.redemptionRef, {
      redeemedCount: Math.max(0, snapshot.currentRedeemedCount - 1),
      updatedAt: nowTs,
    });
  }

  orderUpdate["fulfillmentEffects.coupon"] = "rolled_back";
  orderUpdate.couponRolledBackAt = nowTs;
  return true;
}
