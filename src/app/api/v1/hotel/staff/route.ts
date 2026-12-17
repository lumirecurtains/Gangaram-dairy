// ============================================================
// GET & POST /api/v1/hotel/staff
// Module 4B / Kitchen Phase 1 Batch 1 (KIT-021 Security Fix)
// Allows Hotel Admin (own merchant) or Super Admin to assign/revoke
// Kitchen Staff claims with strict cross-merchant isolation,
// target identity verification, token revocation, and audit logging.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { writeAuditLog } from "@/lib/admin/auditLogger";

function isValidUid(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    raw.trim().length > 0 &&
    raw.trim() === raw &&
    raw.length <= 128 &&
    !raw.includes("/") &&
    !raw.includes("..") &&
    raw !== "."
  );
}

function normalizeMerchantClaim(raw: unknown): string | null {
  return isValidMerchantId(raw) ? raw : null;
}

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json({ error: "Forbidden: Access denied" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const targetMerchantId = searchParams.get("merchantId") ?? user.merchantId;

    if (!isValidMerchantId(targetMerchantId)) {
      return NextResponse.json({ error: "Valid merchantId is required" }, { status: 400 });
    }

    if (!user.isSuperAdmin && (!isValidMerchantId(user.merchantId) || user.merchantId !== targetMerchantId)) {
      return NextResponse.json({ error: "Forbidden: Cross-branch access denied" }, { status: 403 });
    }

    getAdminApp();
    const db = getFirestore();
    const auth = getAuth();

    // 1. Fetch kitchen staff
    const staffSnap = await db
      .collection("roleAssignments")
      .where("merchantId", "==", targetMerchantId)
      .where("merchant_staff", "==", true)
      .get();

    // 2. Fetch assigned riders (visibility only)
    const riderSnap = await db
      .collection("roleAssignments")
      .where("merchantId", "==", targetMerchantId)
      .where("rider", "==", true)
      .get();

    const staffPromises = [...staffSnap.docs, ...riderSnap.docs].map(async (doc) => {
      const data = doc.data();
      let phone = "Unknown";
      try {
        const userRecord = await auth.getUser(doc.id);
        phone = userRecord.phoneNumber || "Unknown";
      } catch {
        // User might have been deleted from Auth but orphaned in Firestore
      }
      return {
        uid: doc.id,
        role: data.merchant_staff ? "merchant_staff" : "rider",
        phone,
        grantedAt: data.grantedAt,
      };
    });

    const staff = await Promise.all(staffPromises);
    const uniqueStaff = Array.from(new Map(staff.map((item) => [item.uid, item])).values());

    return NextResponse.json({ staff: uniqueStaff });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json({ error: "Forbidden: Access denied" }, { status: 403 });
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

    const { targetUid, action } = body;
    const targetMerchantId = body.merchantId ?? user.merchantId;

    if (!isValidMerchantId(targetMerchantId)) {
      return NextResponse.json({ error: "Valid merchantId is required" }, { status: 400 });
    }
    if (!isValidUid(targetUid)) {
      return NextResponse.json({ error: "Valid targetUid is required" }, { status: 400 });
    }
    if (action !== "assign_staff" && action !== "revoke_staff") {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    }

    // Strict merchant ownership check for non-super-admins
    if (!user.isSuperAdmin && (!isValidMerchantId(user.merchantId) || user.merchantId !== targetMerchantId)) {
      return NextResponse.json({ error: "Forbidden: Cross-branch modification denied" }, { status: 403 });
    }

    getAdminApp();
    const db = getFirestore();
    const auth = getAuth();

    // Verify target user identity exists in Firebase Auth before any mutation
    let targetUserRecord;
    try {
      targetUserRecord = await auth.getUser(targetUid);
    } catch (err: unknown) {
      const code =
        (err as { code?: string; errorInfo?: { code?: string } })?.code ??
        (err as { errorInfo?: { code?: string } })?.errorInfo?.code;
      if (code === "auth/user-not-found" || code === "auth/invalid-uid") {
        return NextResponse.json({ error: "Invalid staff identity: user not found" }, { status: 404 });
      }
      throw err;
    }

    const currentClaims = (targetUserRecord.customClaims || {}) as Record<string, unknown>;
    const roleRef = db.collection("roleAssignments").doc(targetUid);
    const existingAssignment = await roleRef.get();
    const existingRoleData = existingAssignment.exists
      ? (existingAssignment.data() as Record<string, unknown>)
      : null;

    // Never allow modifying Super Admin (or Support Agent by non-Super Admin)
    if (currentClaims.super_admin === true || existingRoleData?.super_admin === true) {
      return NextResponse.json(
        { error: "Forbidden: Cannot modify Super Admin privileges" },
        { status: 403 }
      );
    }
    if (
      !user.isSuperAdmin &&
      (currentClaims.support_agent === true || existingRoleData?.support_agent === true)
    ) {
      return NextResponse.json(
        { error: "Forbidden: Cannot modify Support Agent privileges" },
        { status: 403 }
      );
    }

    const claimMerchantId = normalizeMerchantClaim(currentClaims.merchantId);
    const roleMerchantId = normalizeMerchantClaim(existingRoleData?.merchantId);
    const existingMerchantId = roleMerchantId ?? claimMerchantId;

    // ---- assign_staff ----
    if (action === "assign_staff") {
      // KIT-021: Block cross-merchant staff hijacking.
      // If the target user already belongs to another merchant (via claims OR roleAssignments), reject.
      if (
        (claimMerchantId && claimMerchantId !== targetMerchantId) ||
        (roleMerchantId && roleMerchantId !== targetMerchantId)
      ) {
        return NextResponse.json(
          { error: "Forbidden: Target user already belongs to another merchant" },
          { status: 403 }
        );
      }

      // Prevent a hotel_admin from altering a user who holds another privileged role without matching merchantId
      if (
        !user.isSuperAdmin &&
        (currentClaims.hotel_admin === true || existingRoleData?.hotel_admin === true) &&
        existingMerchantId !== targetMerchantId
      ) {
        return NextResponse.json(
          { error: "Forbidden: Cannot reassign an unverified branch administrator" },
          { status: 403 }
        );
      }

      const newClaims: Record<string, unknown> = {
        ...currentClaims,
        merchant_staff: true,
        merchantId: targetMerchantId,
      };

      await auth.setCustomUserClaims(targetUid, newClaims);
      await roleRef.set(
        {
          merchant_staff: true,
          merchantId: targetMerchantId,
          grantedBy: user.uid,
          grantedAt: Timestamp.now(),
        },
        { merge: true }
      );

      await writeAuditLog({
        actorUid: user.uid,
        action: "hotel.staff.assign",
        targetPath: `roleAssignments/${targetUid}`,
        beforeState: {
          merchant_staff: Boolean(currentClaims.merchant_staff),
          merchantId: existingMerchantId,
        },
        afterState: {
          merchant_staff: true,
          merchantId: targetMerchantId,
        },
      });

      return NextResponse.json({ success: true, action, targetUid, merchantId: targetMerchantId });
    }

    // ---- revoke_staff ----
    if (
      (claimMerchantId && claimMerchantId !== targetMerchantId) ||
      (roleMerchantId && roleMerchantId !== targetMerchantId)
    ) {
      return NextResponse.json(
        { error: "Forbidden: User belongs to another branch" },
        { status: 403 }
      );
    }

    if (!existingAssignment.exists && currentClaims.merchant_staff !== true) {
      return NextResponse.json(
        { error: "Staff assignment not found for this merchant" },
        { status: 404 }
      );
    }

    // Preserve merchantId if the user still holds hotel_admin or rider on the same merchant
    const retainsSameMerchantRole =
      currentClaims.hotel_admin === true ||
      existingRoleData?.hotel_admin === true ||
      currentClaims.rider === true ||
      existingRoleData?.rider === true;
    const nextMerchantId = retainsSameMerchantRole ? targetMerchantId : null;

    const newClaims: Record<string, unknown> = {
      ...currentClaims,
      merchant_staff: false,
      merchantId: nextMerchantId,
    };

    await auth.setCustomUserClaims(targetUid, newClaims);
    if (typeof auth.revokeRefreshTokens === "function") {
      await auth.revokeRefreshTokens(targetUid);
    }

    await roleRef.set(
      {
        merchant_staff: false,
        merchantId: nextMerchantId,
        revokedBy: user.uid,
        revokedAt: Timestamp.now(),
      },
      { merge: true }
    );

    await writeAuditLog({
      actorUid: user.uid,
      action: "hotel.staff.revoke",
      targetPath: `roleAssignments/${targetUid}`,
      beforeState: {
        merchant_staff: Boolean(currentClaims.merchant_staff),
        merchantId: existingMerchantId,
      },
      afterState: {
        merchant_staff: false,
        merchantId: nextMerchantId,
      },
    });

    return NextResponse.json({ success: true, action, targetUid, merchantId: targetMerchantId });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Staff API error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
