// ============================================================
// POST /api/v1/orders — Create Order
// Module 1/3 — Server computes ALL totals
// Module 18 — Creates "order.placed" notification
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";

import * as crypto from "crypto";
import { checkMargin } from "@/lib/promotions/MarginGuard";
import { checkRateLimit } from "@/lib/security/rateLimiter";
import { createNotification } from "@/lib/notify/createNotification";
import {
  MAX_ITEM_COOKING_NOTES_LENGTH,
  MAX_ORDER_NOTES_LENGTH,
  sanitizeCookingNote,
  sanitizeCustomerName,
  sanitizeCustomerPhone,
} from "@/lib/kitchen/chefOwnership";
import { sanitizeSurpriseNote } from "@/lib/together/trackingMagic";
import {
  isValidCoordinatePair,
  isValidIndianPincode,
  verifyDeliveryAddressForMerchantZones,
} from "@/lib/location/zoneResolver";

class OrderZoneValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "OrderZoneValidationError";
    this.code = code;
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    getAdminApp();
    const db = getFirestore();

    const idempotencyKey = request.headers.get("Idempotency-Key");
    if (!idempotencyKey || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ error: "A valid Idempotency-Key header is required" }, { status: 400 });
    }
    let body: any;
    try { body = await request.json(); } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const { items, merchantId, deliveryAddress, couponCode, orderNotes, surpriseNote } = body ?? {};
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
      return NextResponse.json({ error: "Cart is empty or invalid" }, { status: 400 });
    }
    if (typeof merchantId !== "string" || !merchantId.trim() || merchantId.includes("/")) {
      return NextResponse.json({ error: "Merchant ID is required" }, { status: 400 });
    }
    if (!deliveryAddress || typeof deliveryAddress !== "object" || Array.isArray(deliveryAddress) || !["flat", "street", "city", "pincode"].every(k => typeof deliveryAddress[k] === "string" && deliveryAddress[k].trim())) {
      return NextResponse.json({ error: "Complete delivery address is required" }, { status: 400 });
    }
    const sanitizedFlat = deliveryAddress.flat.trim();
    const sanitizedStreet = deliveryAddress.street.trim();
    const sanitizedCity = deliveryAddress.city.trim();
    const sanitizedPincode = deliveryAddress.pincode.trim();
    if (sanitizedFlat.length > 200 || sanitizedStreet.length > 200 || sanitizedCity.length > 100) {
      return NextResponse.json({ error: "Delivery address fields exceed maximum allowed length" }, { status: 400 });
    }
    if (!isValidIndianPincode(sanitizedPincode)) {
      return NextResponse.json(
        { error: "A valid 6-digit delivery pincode is required", code: "INVALID_PINCODE" },
        { status: 400 }
      );
    }
    let sanitizedLandmark: string | null = null;
    if (deliveryAddress.landmark !== undefined && deliveryAddress.landmark !== null) {
      if (typeof deliveryAddress.landmark !== "string") {
        return NextResponse.json({ error: "Invalid delivery address landmark" }, { status: 400 });
      }
      const trimmedLandmark = deliveryAddress.landmark.trim();
      if (trimmedLandmark.length > 200) {
        return NextResponse.json({ error: "Delivery address landmark exceeds maximum allowed length" }, { status: 400 });
      }
      sanitizedLandmark = trimmedLandmark || null;
    }
    const hasDeliveryLat = deliveryAddress.lat !== undefined && deliveryAddress.lat !== null;
    const hasDeliveryLng = deliveryAddress.lng !== undefined && deliveryAddress.lng !== null;
    if ((hasDeliveryLat || hasDeliveryLng) && !isValidCoordinatePair(deliveryAddress.lat, deliveryAddress.lng)) {
      return NextResponse.json(
        { error: "Invalid delivery address coordinates", code: "INVALID_COORDINATES" },
        { status: 400 }
      );
    }
    const hasValidCoords = hasDeliveryLat && hasDeliveryLng;
    const sanitizedDeliveryAddress: {
      flat: string;
      street: string;
      city: string;
      pincode: string;
      landmark?: string;
      lat?: number;
      lng?: number;
    } = {
      flat: sanitizedFlat,
      street: sanitizedStreet,
      city: sanitizedCity,
      pincode: sanitizedPincode,
      ...(sanitizedLandmark ? { landmark: sanitizedLandmark } : {}),
      ...(hasValidCoords ? { lat: Number(deliveryAddress.lat), lng: Number(deliveryAddress.lng) } : {}),
    };
    if (couponCode !== undefined && (typeof couponCode !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(couponCode))) {
      return NextResponse.json({ error: "Invalid coupon code" }, { status: 400 });
    }
    const orderNotesCheck = sanitizeCookingNote(orderNotes, MAX_ORDER_NOTES_LENGTH, "orderNotes");
    if (!orderNotesCheck.ok) {
      return NextResponse.json({ error: orderNotesCheck.error }, { status: 400 });
    }
    const sanitizedOrderNotes = orderNotesCheck.value;
    const surpriseNoteCheck = sanitizeSurpriseNote(surpriseNote);
    if (!surpriseNoteCheck.ok) {
      return NextResponse.json({ error: surpriseNoteCheck.error }, { status: 400 });
    }
    const sanitizedSurpriseNote = surpriseNoteCheck.value;

    const seen = new Set<string>();
    const validatedItemNotes: Array<string | null> = [];
    for (const item of items) {
      if (!item || typeof item.itemId !== "string" || !/^[^/]{1,150}$/.test(item.itemId) || seen.has(item.itemId) || !Number.isInteger(item.qty) || item.qty < 1 || item.qty > 99) {
        return NextResponse.json({ error: "Invalid or duplicate item or quantity" }, { status: 400 });
      }
      const itemNoteCheck = sanitizeCookingNote(
        item.cookingNotes,
        MAX_ITEM_COOKING_NOTES_LENGTH,
        "items[].cookingNotes"
      );
      if (!itemNoteCheck.ok) {
        return NextResponse.json({ error: itemNoteCheck.error }, { status: 400 });
      }
      seen.add(item.itemId);
      validatedItemNotes.push(itemNoteCheck.value);
    }
    const canonical = JSON.stringify({
      merchantId,
      items: items.map((i, idx) => ({ itemId: i.itemId, qty: i.qty, cookingNotes: validatedItemNotes[idx] })),
      deliveryAddress: Object.fromEntries(Object.entries(sanitizedDeliveryAddress).sort(([a], [b]) => a.localeCompare(b))),
      couponCode: couponCode?.trim().toUpperCase() ?? null,
      orderNotes: sanitizedOrderNotes,
      surpriseNote: sanitizedSurpriseNote,
    });
    const fingerprint = crypto.createHash("sha256").update(canonical).digest("hex");
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);
    const existingKey = await idemRef.get();
    if (existingKey.exists) {
      const record = existingKey.data()!;
      if (record.operation !== "orders:create" || record.fingerprint !== fingerprint) {
        return NextResponse.json({ error: "Idempotency key was used for a different request" }, { status: 409 });
      }
      if (record.status === "completed" && record.result) return NextResponse.json(record.result);
      return NextResponse.json({ error: "Request already processing" }, { status: 429 });
    }
    const rl = await checkRateLimit(user.uid, "orders:create");
    if (!rl.allowed) return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    // Final transaction re-reads every mutable input before any writes.
    const deliveryPin = crypto.randomInt(1000, 10000).toString();
    const salt = crypto.randomBytes(16).toString("hex");
    const deliveryPinHash = `${salt}:${crypto.scryptSync(deliveryPin, salt, 64).toString("hex")}`;
    const now = Timestamp.now();
    const orderRef = db.collection("orders").doc();
    const privateRef = orderRef.collection("private").doc("secrets");
    const contactRef = orderRef.collection("private").doc("customerContact");
    const partnerShareRef = orderRef.collection("private").doc("partnerShare");
    const userRef = db.collection("users").doc(user.uid);
    const merchantRef = db.collection("merchants").doc(merchantId);
    const storefrontRef = db.collection("storefronts").doc(merchantId);
    const menuRefs = items.map((i: { itemId: string }) => db.doc(`merchants/${merchantId}/menus/${i.itemId}`));
    const couponRef = couponCode ? db.collection("coupons").doc(couponCode.trim().toUpperCase()) : null;
    const userRedemptionRef = couponCode ? db.collection("couponRedemptions").doc(`${user.uid}_${couponCode.trim().toUpperCase()}`) : null;
    let committed: any;
    await db.runTransaction(async tx => {
      const keySnap = await tx.get(idemRef);
      const userDoc = await tx.get(userRef);
      const merchantDoc = await tx.get(merchantRef);
      const storefrontDoc = await tx.get(storefrontRef);
      const merchantZonesSnap = await tx.get(
        db.collection("deliveryZones")
          .where("merchantId", "==", merchantId)
          .where("isActive", "==", true)
      );
      const menuDocs = await Promise.all(menuRefs.map(ref => tx.get(ref)));
      const couponDoc = couponRef ? await tx.get(couponRef) : null;
      const redemptionDoc = userRedemptionRef ? await tx.get(userRedemptionRef) : null;
      const priorOrders = couponCode ? await tx.get(db.collection("orders").where("userId", "==", user.uid).limit(1)) : null;
      if (keySnap.exists) {
        const record = keySnap.data()!;
        if (record.operation !== "orders:create" || record.fingerprint !== fingerprint) throw new Error("IDEMPOTENCY_CONFLICT");
        if (record.status === "completed" && record.result) { committed = record.result; return; }
        throw new Error("IDEMPOTENCY_BUSY");
      }
      if (!merchantDoc.exists || merchantDoc.data()?.onboardingStatus !== "LIVE" || merchantDoc.data()?.isFrozen || merchantDoc.data()?.deletedAt) throw new Error("Merchant is not eligible to receive orders");
      if (!storefrontDoc.exists || storefrontDoc.data()?.isOnline !== true || storefrontDoc.data()?.onboardingStatus !== "LIVE") throw new Error("Storefront is currently unavailable");
      const merchantZones = merchantZonesSnap.docs.map(d => {
        const z = d.data() ?? {};
        return {
          zoneId: d.id,
          isActive: z.isActive === true,
          geoFence: z.geoFence ?? null,
          serviceablePincodes: Array.isArray(z.serviceablePincodes) ? z.serviceablePincodes : [],
        };
      });
      const zoneCheck = verifyDeliveryAddressForMerchantZones({
        merchantZones,
        deliveryAddress: {
          pincode: deliveryAddress.pincode.trim(),
          lat: hasDeliveryLat ? deliveryAddress.lat : undefined,
          lng: hasDeliveryLng ? deliveryAddress.lng : undefined,
        },
      });
      if (!zoneCheck.serviceable) {
        throw new OrderZoneValidationError(zoneCheck.code, zoneCheck.reason);
      }
      const freshItems = menuDocs.map((d, idx) => {
        if (!d.exists || d.data()?.isAvailable !== true) throw new Error(`Item ${items[idx].itemId} is currently unavailable`);
        const m = d.data()!;
        if (typeof m.ourPrice !== "number" || !Number.isFinite(m.ourPrice) || m.ourPrice < 0) throw new Error("Invalid menu price");
        const cookingNotes = validatedItemNotes[idx];
        return {
          itemId: items[idx].itemId,
          name: String(m.name),
          qty: items[idx].qty,
          ourPrice: m.ourPrice,
          aggregatorPrice: m.aggregatorPrice ?? null,
          baseCost: Number(m.baseCost ?? 0),
          hotelProfit: Number(m.hotelProfit ?? (m.ourPrice - Number(m.baseCost ?? 0))),
          ...(cookingNotes ? { cookingNotes } : {}),
          category: m.category,
        };
      });
      const subTotal = freshItems.reduce((sum, i) => sum + i.ourPrice * i.qty, 0);
      let discount = 0;
      if (couponCode && couponDoc?.exists) {
        const c = couponDoc.data()!;
        const expires = c.expiresAt?.toMillis?.() ?? (c.expiresAt?.seconds ?? 0) * 1000;
        const redemptions = Number(redemptionDoc?.data()?.redeemedCount ?? 0);
        if (!c.isActive || (expires && expires < Date.now()) || Number(c.usesCount ?? 0) >= Number(c.maxUsesTotal ?? 0) || redemptions >= Number(c.maxUsesPerUser ?? 0) || (c.merchantId && c.merchantId !== merchantId)) throw new Error("Coupon is no longer valid");
        if (c.scope === "first_order" && priorOrders && !priorOrders.empty) throw new Error("Coupon is only available on your first order");
        if (c.scope === "product" && !freshItems.some(i => (c.targetProductIds || []).includes(i.itemId))) throw new Error("Coupon requirements are not met");
        if (c.scope === "category" && !freshItems.some(i => (c.targetCategories || []).includes(i.category))) throw new Error("Coupon requirements are not met");
        discount = Number(c.discountPercent);
        if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new Error("Invalid coupon discount");
        if (!checkMargin({ hotelShare: subTotal * 0.7, discountPercent: discount, minimumProfitFloor: Number(merchantDoc.data()?.minimumProfitFloor ?? 0) }).allowed) throw new Error("Coupon does not meet merchant margin requirements");
      } else if (couponCode) throw new Error("Invalid coupon code");
      const discountAmount = Math.floor(subTotal * (discount / 100));
      const netSubTotal = subTotal - discountAmount;
      const deliveryFee = 30;
      const hotelShare = Math.round(netSubTotal * 0.7);
      const verifiedUserData = userDoc.exists ? (userDoc.data() as Record<string, unknown>) : null;
      const customerName =
        sanitizeCustomerName(verifiedUserData?.name) ??
        sanitizeCustomerName(user.displayName);
      const customerPhone =
        sanitizeCustomerPhone(user.phoneNumber) ??
        sanitizeCustomerPhone(verifiedUserData?.phone);

      const result = { orderId: orderRef.id, subTotal, deliveryFee, hotelShare, riderShare: deliveryFee, grandTotal: netSubTotal + deliveryFee, razorpayOrderId: null, deliveryPin };
      const order = {
        userId: user.uid,
        merchantId,
        riderId: null,
        items: freshItems.map(({ category: _c, ...item }) => item),
        status: "pending_payment",
        deliveryAddress: sanitizedDeliveryAddress,
        customerName,
        hasCustomerPhone: Boolean(customerPhone),
        orderNotes: sanitizedOrderNotes,
        subTotal,
        deliveryFee,
        hotelShare,
        riderShare: deliveryFee,
        grandTotal: netSubTotal + deliveryFee,
        razorpayOrderId: null,
        paymentId: null,
        couponCode: couponCode?.trim().toUpperCase() || null,
        discountPercent: discount,
        deliveryPinHash,
        failedPinAttempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      tx.create(orderRef, order);
      tx.create(privateRef, { deliveryPin });
      tx.create(contactRef, {
        customerName,
        customerPhone,
        snapshotAt: now,
      });
      if (sanitizedSurpriseNote) {
        tx.create(partnerShareRef, {
          docType: "partnerShare",
          userId: user.uid,
          tokenHash: null,
          surpriseNote: sanitizedSurpriseNote,
          revokedAt: null,
          expiresAt: null,
          ttlAt: Timestamp.fromMillis(now.toMillis() + 24 * 60 * 60 * 1000),
          createdAt: now,
          updatedAt: now,
        });
      }
      tx.set(idemRef, { key: idempotencyKey, uid: user.uid, operation: "orders:create", fingerprint, status: "completed", result, createdAt: now, updatedAt: now, ttl: Timestamp.fromMillis(now.toMillis() + 86400000) });
      committed = result;
    });
    if (!committed) throw new Error("Order creation was not confirmed");

    // Module 18: Order Placed notification
    createNotification({
      userId: user.uid,
      type: "order.placed",
      title: "Order Placed",
      body: "Your order has been placed successfully.",
      link: `/order/${committed.orderId}`,
      metadata: { orderId: committed.orderId, merchantId },
    });

    return NextResponse.json(committed);
  } catch (err: unknown) {
    console.error("Order creation error:", err);
    if (err instanceof OrderZoneValidationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    if (err instanceof Error) {
      if (err.message === "IDEMPOTENCY_CONFLICT") return NextResponse.json({ error: "Idempotency key was used for a different request" }, { status: 409 });
      if (err.message === "IDEMPOTENCY_BUSY") return NextResponse.json({ error: "Request already processing" }, { status: 429 });
      const authStatus = getAuthErrorStatus(err);
      if (authStatus === 401 || authStatus === 403) {
        return NextResponse.json(
          { error: authStatus === 403 ? err.message : "Unauthorized access" },
          { status: authStatus }
        );
      }
      if (err.message.startsWith("Item") || err.message.includes("unavailable")) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
    }
    return NextResponse.json(
      { error: "Failed to create order due to an internal error." },
      { status: 500 }
    );
  }
}
