// ============================================================
// POST /api/v1/admin/customers/ban — Ban/unban customers
// Module 9 — Security Layer
// Super_admin toggles isBanned, bannedReason, bannedAt on /users/{id}
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import {
  evictBannedCache,
  getAuthErrorStatus,
  requireSuperAdmin,
} from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: NO_STORE_HEADERS,
  });
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    const { targetUid, ban, reason } = await request.json();

    if (!targetUid || ban === undefined) {
      return jsonNoStore(
        { error: "targetUid and ban (boolean) are required" },
        { status: 400 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const userRef = db.collection("users").doc(targetUid);
    const userSnap = await userRef.get();

    if (!userSnap.exists) {
      return jsonNoStore({ error: "User not found" }, { status: 404 });
    }

    const beforeState = {
      isBanned: userSnap.data()?.isBanned || false,
      bannedReason: userSnap.data()?.bannedReason || null,
    };

    if (ban) {
      // Ban the user, revoke refresh tokens & evict ban cache immediately (AUD-16b)
      await userRef.update({
        isBanned: true,
        bannedReason: reason || "Violation of terms",
        bannedAt: Timestamp.now(),
      });

      await getAuth().revokeRefreshTokens(targetUid);
      evictBannedCache(targetUid);

      await writeAuditLog({
        actorUid: admin.uid,
        action: "customer.ban",
        targetPath: `users/${targetUid}`,
        beforeState,
        afterState: {
          isBanned: true,
          bannedReason: reason || "Violation of terms",
        },
      });

      return jsonNoStore({
        success: true,
        targetUid,
        action: "ban",
        reason: reason || "Violation of terms",
      });
    }

    // Unban the user and clear cached ban status immediately
    await userRef.update({
      isBanned: false,
      bannedReason: null,
      bannedAt: null,
    });
    evictBannedCache(targetUid);

    await writeAuditLog({
      actorUid: admin.uid,
      action: "customer.unban",
      targetPath: `users/${targetUid}`,
      beforeState,
      afterState: {
        isBanned: false,
        bannedReason: null,
      },
    });

    return jsonNoStore({
      success: true,
      targetUid,
      action: "unban",
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message =
      status === 500
        ? "Internal server error"
        : err instanceof Error
          ? err.message
          : "Unauthorized";
    if (status === 500) {
      console.error("Ban API error:", err);
    }
    return jsonNoStore({ error: message }, { status });
  }
}
