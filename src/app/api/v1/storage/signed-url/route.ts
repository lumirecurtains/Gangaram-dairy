// ============================================================
// GET /api/v1/storage/signed-url?path=...
// Batch 2 (FND-003) — Short-lived V4 signed URLs for private files
// Only serves delivery-proofs/{orderId}/* and merchant-certificates/{merchantId}/*
// after verifying auth, role/ownership, and exact Firestore path equality.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { verifyAuth, getAuthErrorStatus } from "@/lib/api/verifyAuth";

export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_MS = 5 * 60 * 1000; // 5 minutes
const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function isSafeStoragePath(storagePath: string): boolean {
  if (!storagePath || storagePath.length > 512) return false;
  if (storagePath.startsWith("/") || storagePath.includes("\\")) return false;
  if (storagePath.includes("..") || storagePath.includes("?") || storagePath.includes("#")) {
    return false;
  }
  return true;
}

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    const { searchParams } = new URL(request.url);
    const requestedPath = searchParams.get("path")?.trim() || "";

    if (!isSafeStoragePath(requestedPath)) {
      return NextResponse.json(
        { error: "Invalid storage path" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const segments = requestedPath.split("/");
    if (segments.some((s) => !s || s === "." || s === "..")) {
      return NextResponse.json(
        { error: "Invalid storage path segments" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    getAdminApp();
    const db = getFirestore();

    if (segments[0] === "merchant-certificates") {
      // Expected: merchant-certificates/{merchantId}/{fssai|gst}/{fileName}
      if (segments.length !== 4) {
        return NextResponse.json(
          { error: "Invalid certificate path format" },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const [, merchantId, certificateType] = segments;
      if (certificateType !== "fssai" && certificateType !== "gst") {
        return NextResponse.json(
          { error: "Invalid certificate type" },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const merchantSnap = await db.collection("merchants").doc(merchantId).get();
      if (!merchantSnap.exists) {
        return NextResponse.json(
          { error: "Merchant not found" },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const merchantData = merchantSnap.data()!;
      const isAuthorized =
        user.isSuperAdmin ||
        (user.isHotelAdmin && user.merchantId === merchantId) ||
        merchantData.ownerUid === user.uid;

      if (!isAuthorized) {
        return NextResponse.json(
          { error: "Forbidden: Not authorized to view this certificate" },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }

      const storedPath =
        certificateType === "fssai"
          ? merchantData.fssaiCertificateUrl
          : merchantData.gstCertificateUrl;

      if (typeof storedPath !== "string" || storedPath !== requestedPath) {
        return NextResponse.json(
          { error: "Certificate not found" },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
    } else if (segments[0] === "delivery-proofs") {
      // Expected: delivery-proofs/{orderId}/{fileName}
      if (segments.length !== 3) {
        return NextResponse.json(
          { error: "Invalid delivery proof path format" },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const [, orderId] = segments;
      const orderSnap = await db.collection("orders").doc(orderId).get();
      if (!orderSnap.exists) {
        return NextResponse.json(
          { error: "Order not found" },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }

      const orderData = orderSnap.data()!;
      const isAuthorized =
        user.isSuperAdmin ||
        orderData.userId === user.uid ||
        orderData.riderId === user.uid;

      if (!isAuthorized) {
        return NextResponse.json(
          { error: "Forbidden: Not authorized to view this delivery proof" },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }

      if (typeof orderData.deliveryProofUrl !== "string" || orderData.deliveryProofUrl !== requestedPath) {
        return NextResponse.json(
          { error: "Delivery proof not found" },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
    } else {
      return NextResponse.json(
        { error: "Unsupported private storage prefix" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const bucketName = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
    if (!bucketName) {
      return NextResponse.json(
        { error: "Storage bucket is not configured" },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    const file = getStorage(getAdminApp()).bucket(bucketName).file(requestedPath);
    const [exists] = await file.exists();
    if (!exists) {
      return NextResponse.json(
        { error: "File not found in storage" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const [signedUrl] = await file.getSignedUrl({
      version: "v4",
      action: "read",
      expires: Date.now() + SIGNED_URL_TTL_MS,
    });

    return NextResponse.json(
      { signedUrl, expiresInSeconds: 300 },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json(
      { error: status === 500 ? "Failed to generate signed URL" : message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}
