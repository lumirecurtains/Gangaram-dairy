// ============================================================
// GET & POST /api/v1/hotel/branch
// Module 1/2 — Branch Management Foundation & Hotel Settings
// Hotel Admin / Super Admin reads & updates branch profile details
// and allowlisted storefront layoutConfig toggles.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  normalizeBranchLayoutConfig,
  validateLayoutConfigPatch,
} from "@/lib/hotel/settingsHelpers";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    // Authorization: Must be Super Admin or Hotel Admin
    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json(
        { error: "Forbidden: Access denied" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    if (!user.merchantId && !user.isSuperAdmin) {
      return NextResponse.json(
        { error: "Forbidden: No branch assigned" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const { searchParams } = new URL(request.url);
    const targetMerchantId = (searchParams.get("merchantId") || user.merchantId || "").trim();

    if (!isValidMerchantId(targetMerchantId)) {
      return NextResponse.json(
        { error: "Valid merchantId is required" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    // Cross-branch isolation check
    if (!user.isSuperAdmin && user.merchantId !== targetMerchantId) {
      return NextResponse.json(
        { error: "Forbidden: Cross-branch access denied" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    getAdminApp();
    const db = getFirestore();

    const [merchantDoc, storefrontDoc] = await Promise.all([
      db.collection("merchants").doc(targetMerchantId).get(),
      db.collection("storefronts").doc(targetMerchantId).get(),
    ]);

    if (!merchantDoc.exists) {
      return NextResponse.json(
        { error: "Branch not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const merchantData = merchantDoc.data() || {};
    const storefrontData = storefrontDoc.exists ? storefrontDoc.data() || {} : {};

    // Merge for the client
    const branchProfile = {
      merchantId: targetMerchantId,
      name: storefrontData?.name || "",
      slug: storefrontData?.slug || "",
      city: storefrontData?.city || "",
      cuisine: storefrontData?.cuisine || "",
      openingHours: storefrontData?.openingHours || "",
      contactEmail: merchantData?.contactEmail || "",
      contactPhone: merchantData?.contactPhone || "",
      isOnline: storefrontData?.isOnline === true,
      isFrozen: merchantData?.isFrozen === true,
      brandColor: storefrontData?.brandColor || "",
      ogImageUrl: storefrontData?.ogImageUrl || "",
      promoBanner: storefrontData?.promoBanner || "",
      onboardingStatus: merchantData?.onboardingStatus || "UNKNOWN",
      layoutConfig: normalizeBranchLayoutConfig(storefrontData?.layoutConfig),
    };

    return NextResponse.json(branchProfile, { headers: NO_STORE_HEADERS });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json(
      { error: message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    // Authorization: Must be Super Admin or Hotel Admin
    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json(
        { error: "Forbidden: Access denied" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const body = rawBody as Record<string, unknown>;
    const rawTargetId =
      typeof body.merchantId === "string" && body.merchantId.trim()
        ? body.merchantId.trim()
        : user.merchantId || "";

    if (!isValidMerchantId(rawTargetId)) {
      return NextResponse.json(
        { error: "Valid merchantId is required" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    const targetMerchantId = rawTargetId;

    // Cross-branch isolation check
    if (!user.isSuperAdmin && user.merchantId !== targetMerchantId) {
      return NextResponse.json(
        { error: "Forbidden: Cross-branch modification denied" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    getAdminApp();
    const db = getFirestore();

    const merchantRef = db.collection("merchants").doc(targetMerchantId);
    const storefrontRef = db.collection("storefronts").doc(targetMerchantId);

    const [merchantDoc, storefrontDoc] = await Promise.all([
      merchantRef.get(),
      storefrontRef.get(),
    ]);

    if (!merchantDoc.exists) {
      return NextResponse.json(
        { error: "Branch not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    // AUD-16c: Block non-Super-Admin mutations when merchant is frozen, deleted, or activating non-LIVE
    const merchantData = merchantDoc.data() || {};
    if (
      !user.isSuperAdmin &&
      (merchantData.isFrozen === true ||
        Boolean(merchantData.deletedAt) ||
        (body.isOnline === true && merchantData.onboardingStatus !== "LIVE"))
    ) {
      return NextResponse.json(
        {
          error: "Branch cannot be modified while suspended, frozen, or deleted.",
          code: "MERCHANT_SUSPENDED_OR_FROZEN",
        },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const merchantUpdates: Record<string, unknown> = { updatedAt: Timestamp.now() };
    const storefrontUpdates: Record<string, unknown> = { updatedAt: Timestamp.now() };

    // Common fields
    if (typeof body.name === "string") storefrontUpdates.name = body.name.trim();
    if (typeof body.city === "string") storefrontUpdates.city = body.city.trim();
    if (typeof body.cuisine === "string") storefrontUpdates.cuisine = body.cuisine.trim() || null;
    if (typeof body.openingHours === "string")
      storefrontUpdates.openingHours = body.openingHours.trim() || null;

    // Merchant Private Details
    if (typeof body.contactEmail === "string")
      merchantUpdates.contactEmail = body.contactEmail.trim() || null;
    if (typeof body.contactPhone === "string")
      merchantUpdates.contactPhone = body.contactPhone.trim() || null;

    // Visuals & SEO
    if (typeof body.brandColor === "string")
      storefrontUpdates.brandColor = body.brandColor.trim() || null;
    if (typeof body.promoBanner === "string")
      storefrontUpdates.promoBanner = body.promoBanner.trim() || null;
    if (typeof body.ogImageUrl === "string")
      storefrontUpdates.ogImageUrl = body.ogImageUrl.trim() || null;

    // Status Toggle
    if (body.isOnline !== undefined) {
      if (typeof body.isOnline !== "boolean") {
        return NextResponse.json(
          { error: "isOnline must be a boolean" },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      storefrontUpdates.isOnline = body.isOnline;
    }

    // Storefront Layout Config Toggles (strictly allowlisted 7 boolean keys)
    let nextLayoutConfig: Record<string, boolean> | undefined;
    if (body.layoutConfig !== undefined) {
      const validated = validateLayoutConfigPatch(body.layoutConfig);
      if (!validated.ok) {
        return NextResponse.json(
          { error: validated.error },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const existingStorefront = storefrontDoc.exists ? storefrontDoc.data() || {} : {};
      const mergedLayout = {
        ...normalizeBranchLayoutConfig(existingStorefront.layoutConfig),
        ...validated.patch,
      };
      nextLayoutConfig = mergedLayout;
      storefrontUpdates.layoutConfig = mergedLayout;
    }

    const batch = db.batch();

    if (Object.keys(merchantUpdates).length > 1) {
      batch.update(merchantRef, merchantUpdates);
    }
    if (Object.keys(storefrontUpdates).length > 1) {
      if (storefrontDoc.exists) {
        batch.update(storefrontRef, storefrontUpdates);
      } else {
        batch.set(storefrontRef, { merchantId: targetMerchantId, ...storefrontUpdates }, { merge: true });
      }
    }

    await batch.commit();

    return NextResponse.json(
      {
        success: true,
        message: "Branch updated successfully",
        ...(nextLayoutConfig ? { layoutConfig: nextLayoutConfig } : {}),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Branch Update API error:", err);
    return NextResponse.json(
      { error: message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}
