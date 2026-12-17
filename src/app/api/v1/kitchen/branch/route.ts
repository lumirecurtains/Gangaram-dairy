// ============================================================
// GET /api/v1/kitchen/branch — Authorized Kitchen Branch Identity
// Kitchen Phase 1 Batch 2 (KIT-017)
// Strictly derives branch scope from authenticated claims on the server.
// Non-super-admins can NEVER read another merchant's branch identity.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { resolveActorRoleLabel } from "@/lib/dispatch/outbox";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    if (!user.isSuperAdmin && !user.isHotelAdmin && !user.isMerchantStaff) {
      return NextResponse.json(
        { error: "Forbidden: Kitchen staff or admin access required" },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const requestedMerchantId = searchParams.get("merchantId");

    // Non-super-admins are strictly bound to their server-verified claim merchantId.
    let resolvedMerchantId: string | null = null;
    if (user.isSuperAdmin) {
      const candidate = requestedMerchantId ?? user.merchantId;
      resolvedMerchantId = isValidMerchantId(candidate) ? candidate : null;
    } else {
      if (!isValidMerchantId(user.merchantId)) {
        return NextResponse.json(
          { error: "Forbidden: No valid branch assigned to your account" },
          { status: 403 }
        );
      }
      if (requestedMerchantId && requestedMerchantId !== user.merchantId) {
        return NextResponse.json(
          { error: "Forbidden: Cross-branch identity access denied" },
          { status: 403 }
        );
      }
      resolvedMerchantId = user.merchantId;
    }

    if (!resolvedMerchantId) {
      return NextResponse.json({ error: "Valid merchantId is required" }, { status: 400 });
    }

    getAdminApp();
    const db = getFirestore();
    const [storefrontSnap, merchantSnap] = await Promise.all([
      db.collection("storefronts").doc(resolvedMerchantId).get(),
      db.collection("merchants").doc(resolvedMerchantId).get(),
    ]);

    if (!storefrontSnap.exists && !merchantSnap.exists) {
      return NextResponse.json({ error: "Branch not found" }, { status: 404 });
    }

    const storefrontData = storefrontSnap.exists
      ? (storefrontSnap.data() as Record<string, unknown>)
      : null;

    const branchName =
      typeof storefrontData?.name === "string" && storefrontData.name.trim().length > 0
        ? storefrontData.name.trim()
        : resolvedMerchantId;
    const city =
      typeof storefrontData?.city === "string" && storefrontData.city.trim().length > 0
        ? storefrontData.city.trim()
        : null;
    const isOnline = storefrontData?.isOnline === true;

    return NextResponse.json({
      merchantId: resolvedMerchantId,
      name: branchName,
      city,
      isOnline,
      role: resolveActorRoleLabel(user),
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Kitchen branch lookup error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
