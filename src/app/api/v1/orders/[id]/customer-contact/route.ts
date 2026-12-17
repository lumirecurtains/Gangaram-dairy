// ============================================================
// GET /api/v1/orders/[id]/customer-contact
// Kitchen Phase 1 Batch 1 (KIT-005, KIT-012)
// Server-authorized projection for customer contact details.
// Strictly restricted to:
//   - super_admin
//   - merchant_staff / hotel_admin of the order's merchant
//   - the rider currently assigned to the order (active delivery)
// Unassigned riders and cross-merchant users are denied (403).
// Never fabricates a fallback phone number.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { sanitizeCustomerName, sanitizeCustomerPhone } from "@/lib/kitchen/chefOwnership";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await verifyAuth(request);
    const { id: orderId } = await params;

    if (!orderId || orderId.includes("/") || orderId.includes("..")) {
      return NextResponse.json({ error: "Invalid orderId" }, { status: 400 });
    }

    if (!user.isSuperAdmin && !user.isHotelAdmin && !user.isMerchantStaff && !user.isRider) {
      return NextResponse.json(
        { error: "Forbidden: insufficient permissions" },
        { status: 403 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const contactRef = orderRef.collection("private").doc("customerContact");

    const [orderSnap, contactSnap] = await Promise.all([orderRef.get(), contactRef.get()]);

    if (!orderSnap.exists) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const orderData = orderSnap.data()!;
    const orderMerchantId = isValidMerchantId(orderData.merchantId)
      ? String(orderData.merchantId)
      : null;

    const isSameMerchantStaffOrAdmin =
      (user.isMerchantStaff || user.isHotelAdmin) &&
      isValidMerchantId(user.merchantId) &&
      Boolean(orderMerchantId) &&
      user.merchantId === orderMerchantId;

    const isAssignedActiveRider =
      user.isRider &&
      typeof orderData.riderId === "string" &&
      orderData.riderId.trim().length > 0 &&
      orderData.riderId === user.uid &&
      orderData.status === "out_for_delivery";

    if (!user.isSuperAdmin && !isSameMerchantStaffOrAdmin && !isAssignedActiveRider) {
      return NextResponse.json(
        { error: "Forbidden: not authorized to access customer contact for this order" },
        { status: 403 }
      );
    }

    const contactData = contactSnap.exists
      ? (contactSnap.data() as Record<string, unknown>)
      : null;

    const customerName =
      sanitizeCustomerName(contactData?.customerName) ??
      sanitizeCustomerName(orderData.customerName);

    const customerPhone =
      sanitizeCustomerPhone(contactData?.customerPhone) ??
      sanitizeCustomerPhone(orderData.customerPhone);

    return NextResponse.json({
      orderId,
      customerName,
      customerPhone,
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Customer contact fetch error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
