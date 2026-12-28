// ============================================================
// POST /api/v1/admin/roles — Role management
// Module 6 + Module 8 + Step 2 Batch 6 Role/Scope/Isolation Hardening
// Actions: grant | revoke | demote | assign_staff
//          | revoke_staff | assign_rider | revoke_rider
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { FieldValue, getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { requireSuperAdmin, getAuthErrorStatus } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { checkRateLimit } from "@/lib/security/rateLimiter";
import { isValidMerchantId } from "@/lib/dispatch/presence";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: NO_STORE_HEADERS,
  });
}

const VALID_ROLES = [
  "super_admin",
  "support_agent",
  "merchant_staff",
  "rider",
  "hotel_admin",
] as const;

const MERCHANT_SCOPED_ROLES = new Set<string>(["hotel_admin", "merchant_staff", "rider"]);

const VALID_ACTIONS = [
  "grant",
  "revoke",
  "demote",
  "assign_staff",
  "revoke_staff",
  "assign_rider",
  "revoke_rider",
] as const;

const CANONICAL_REVOKED_CLAIMS = {
  super_admin: false,
  support_agent: false,
  hotel_admin: false,
  merchant_staff: false,
  rider: false,
} as const;

type VerifiedMerchantResult =
  | { ok: true; merchantId: string; dispatchGroupId: string | null }
  | { ok: false; status: number; error: string };

async function verifyMerchantBranch(
  db: Firestore,
  rawMerchantId: unknown
): Promise<VerifiedMerchantResult> {
  if (!isValidMerchantId(rawMerchantId)) {
    return {
      ok: false,
      status: 400,
      error: "A valid merchantId is required for merchant-scoped roles",
    };
  }

  const merchantSnap = await db.collection("merchants").doc(rawMerchantId).get();
  if (!merchantSnap.exists) {
    return {
      ok: false,
      status: 404,
      error: `Merchant '${rawMerchantId}' does not exist`,
    };
  }

  const mData = (merchantSnap.data() ?? {}) as Record<string, unknown>;
  const rawDg = mData.dispatchGroupId;
  const dispatchGroupId =
    typeof rawDg === "string" && rawDg.trim().length > 0 ? rawDg.trim() : null;

  return {
    ok: true,
    merchantId: rawMerchantId,
    dispatchGroupId,
  };
}

/**
 * Transactional riderStates/{targetUid} initializer/updater (Batch 6 Correction C):
 * - Existing doc -> tx.update ONLY { primaryMerchantId, dispatchGroupId, updatedAt, updatedBy }.
 *   Strictly preserves availabilityStatus, lastHeartbeatAt, lastOnlineAt, lastOfflineAt,
 *   activeOrderIds, activeOrderCount, deliverFirstOrderId, maxActiveOrdersOverride,
 *   capacitySeededAt, createdAt, and riderUid (never resets Online riders to Offline!).
 * - Missing doc -> tx.create with safe initial defaults; intentionally omits activeOrderIds
 *   and activeOrderCount so capacityTx.ts performs authoritative seeding.
 */
async function upsertRiderStateTx(params: {
  db: Firestore;
  targetUid: string;
  merchantId: string;
  dispatchGroupId: string | null;
  actorUid: string;
}): Promise<void> {
  const riderRef = params.db.collection("riderStates").doc(params.targetUid);
  await params.db.runTransaction(async (tx) => {
    const snap = await tx.get(riderRef);
    if (snap.exists) {
      tx.update(riderRef, {
        primaryMerchantId: params.merchantId,
        dispatchGroupId: params.dispatchGroupId,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: params.actorUid,
      });
    } else {
      tx.create(riderRef, {
        riderUid: params.targetUid,
        primaryMerchantId: params.merchantId,
        dispatchGroupId: params.dispatchGroupId,
        availabilityStatus: "OFFLINE",
        lastHeartbeatAt: null,
        lastOnlineAt: null,
        lastOfflineAt: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: params.actorUid,
      });
    }
  });
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    getAdminApp();
    const db = getFirestore();
    const auth = getAuth();

    const { allowed } = await checkRateLimit(admin.uid, "admin:role-change");
    if (!allowed) {
      return jsonNoStore(
        { error: "Rate limited: 1 role operation per hour" },
        { status: 429 }
      );
    }

    // Idempotency-Key deduplication
    const idempotencyKey = request.headers.get("Idempotency-Key");
    if (idempotencyKey) {
      const existingKey = await db.collection("idempotencyKeys").doc(idempotencyKey).get();
      if (existingKey.exists) {
        return jsonNoStore(existingKey.data());
      }
    }

    const body = (await request.json()) as Record<string, unknown>;
    const targetUid = typeof body.targetUid === "string" ? body.targetUid.trim() : "";
    const action = typeof body.action === "string" ? body.action.trim() : "";
    const role = typeof body.role === "string" ? body.role.trim() : undefined;
    const rawMerchantId = body.merchantId;

    if (!targetUid || !action) {
      return jsonNoStore(
        { error: "targetUid and action are required" },
        { status: 400 }
      );
    }

    if (!VALID_ACTIONS.includes(action as (typeof VALID_ACTIONS)[number])) {
      return jsonNoStore(
        {
          error: `Invalid action: ${action}. Must be one of: ${VALID_ACTIONS.join(", ")}`,
        },
        { status: 400 }
      );
    }

    // Fetch current user claims to preserve unrelated flags
    const userRecord = await auth.getUser(targetUid);
    const currentClaims = (userRecord.customClaims || {}) as Record<string, unknown>;
    const newClaims: Record<string, unknown> = { ...currentClaims };

    // ---- grant: assign any role to a user ----
    if (action === "grant") {
      if (!role || !VALID_ROLES.includes(role as (typeof VALID_ROLES)[number])) {
        return jsonNoStore(
          {
            error: `Valid role required for grant. Must be one of: ${VALID_ROLES.join(", ")}`,
          },
          { status: 400 }
        );
      }

      let verifiedMerchantId: string | null = null;
      let verifiedDispatchGroupId: string | null = null;

      if (MERCHANT_SCOPED_ROLES.has(role)) {
        const verified = await verifyMerchantBranch(db, rawMerchantId);
        if (!verified.ok) {
          return jsonNoStore({ error: verified.error }, { status: verified.status });
        }
        verifiedMerchantId = verified.merchantId;
        verifiedDispatchGroupId = verified.dispatchGroupId;
        newClaims.merchantId = verifiedMerchantId;
      }

      newClaims[role] = true;

      await auth.setCustomUserClaims(targetUid, newClaims);
      await db
        .collection("roleAssignments")
        .doc(targetUid)
        .set(
          {
            [role]: true,
            merchantId:
              verifiedMerchantId ??
              (isValidMerchantId(newClaims.merchantId) ? newClaims.merchantId : null),
            grantedBy: admin.uid,
            grantedAt: Timestamp.now(),
          },
          { merge: true }
        );

      // Identical transactional riderStates initialization/preservation for rider grant
      if (role === "rider" && verifiedMerchantId) {
        await upsertRiderStateTx({
          db,
          targetUid,
          merchantId: verifiedMerchantId,
          dispatchGroupId: verifiedDispatchGroupId,
          actorUid: admin.uid,
        });
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "role.grant",
        targetPath: `roleAssignments/${targetUid}`,
        beforeState: null,
        afterState: {
          role,
          merchantId: verifiedMerchantId,
          ...(role === "rider" ? { dispatchGroupId: verifiedDispatchGroupId } : {}),
        },
      });

      return jsonNoStore({
        success: true,
        targetUid,
        action,
        role,
        merchantId: verifiedMerchantId,
        ...(role === "rider" ? { dispatchGroupId: verifiedDispatchGroupId } : {}),
      });
    }

    // ---- assign_staff: assign merchant_staff with verified merchantId ----
    if (action === "assign_staff") {
      const verified = await verifyMerchantBranch(db, rawMerchantId);
      if (!verified.ok) {
        return jsonNoStore({ error: verified.error }, { status: verified.status });
      }

      newClaims.merchant_staff = true;
      newClaims.merchantId = verified.merchantId;

      await auth.setCustomUserClaims(targetUid, newClaims);
      await db
        .collection("roleAssignments")
        .doc(targetUid)
        .set(
          {
            merchant_staff: true,
            merchantId: verified.merchantId,
            grantedBy: admin.uid,
            grantedAt: Timestamp.now(),
          },
          { merge: true }
        );

      await writeAuditLog({
        actorUid: admin.uid,
        action: "role.assign_staff",
        targetPath: `roleAssignments/${targetUid}`,
        beforeState: {
          merchant_staff: currentClaims.merchant_staff === true,
          merchantId: currentClaims.merchantId ?? null,
        },
        afterState: { merchant_staff: true, merchantId: verified.merchantId },
      });

      return jsonNoStore({
        success: true,
        targetUid,
        action: "assign_staff",
        merchantId: verified.merchantId,
      });
    }

    // ---- revoke_staff: remove merchant_staff claim and revoke refresh tokens (AUD-16b) ----
    if (action === "revoke_staff") {
      newClaims.merchant_staff = false;
      const keepsMerchantScope =
        newClaims.hotel_admin === true || newClaims.rider === true;
      if (!keepsMerchantScope) {
        delete newClaims.merchantId;
      }

      await auth.setCustomUserClaims(targetUid, newClaims);
      await auth.revokeRefreshTokens(targetUid);
      await db
        .collection("roleAssignments")
        .doc(targetUid)
        .set(
          {
            merchant_staff: false,
            ...(keepsMerchantScope ? {} : { merchantId: null }),
            revokedAt: Timestamp.now(),
          },
          { merge: true }
        );

      return jsonNoStore({
        success: true,
        targetUid,
        action: "revoke_staff",
        merchantId: keepsMerchantScope ? (newClaims.merchantId ?? null) : null,
      });
    }

    // ---- assign_rider: grant rider role with verified merchantId & riderStates tx ----
    if (action === "assign_rider") {
      const verified = await verifyMerchantBranch(db, rawMerchantId);
      if (!verified.ok) {
        return jsonNoStore({ error: verified.error }, { status: verified.status });
      }

      newClaims.rider = true;
      newClaims.merchantId = verified.merchantId;

      await auth.setCustomUserClaims(targetUid, newClaims);
      await db
        .collection("roleAssignments")
        .doc(targetUid)
        .set(
          {
            rider: true,
            merchantId: verified.merchantId,
            grantedBy: admin.uid,
            grantedAt: Timestamp.now(),
          },
          { merge: true }
        );

      await upsertRiderStateTx({
        db,
        targetUid,
        merchantId: verified.merchantId,
        dispatchGroupId: verified.dispatchGroupId,
        actorUid: admin.uid,
      });

      await writeAuditLog({
        actorUid: admin.uid,
        action: "role.assign_rider",
        targetPath: `roleAssignments/${targetUid}`,
        beforeState: {
          rider: currentClaims.rider === true,
          merchantId: currentClaims.merchantId ?? null,
        },
        afterState: {
          rider: true,
          merchantId: verified.merchantId,
          dispatchGroupId: verified.dispatchGroupId,
        },
      });

      return jsonNoStore({
        success: true,
        targetUid,
        action: "assign_rider",
        merchantId: verified.merchantId,
        dispatchGroupId: verified.dispatchGroupId,
      });
    }

    // ---- revoke_rider: remove rider claim, revoke refresh tokens (AUD-16b); clear merchantId ONLY if no other merchant role active ----
    if (action === "revoke_rider") {
      newClaims.rider = false;
      const keepsMerchantScope =
        newClaims.hotel_admin === true || newClaims.merchant_staff === true;
      if (!keepsMerchantScope) {
        delete newClaims.merchantId;
      }

      await auth.setCustomUserClaims(targetUid, newClaims);
      await auth.revokeRefreshTokens(targetUid);
      await db
        .collection("roleAssignments")
        .doc(targetUid)
        .set(
          {
            rider: false,
            ...(keepsMerchantScope ? {} : { merchantId: null }),
            revokedAt: Timestamp.now(),
          },
          { merge: true }
        );

      await writeAuditLog({
        actorUid: admin.uid,
        action: "role.revoke_rider",
        targetPath: `roleAssignments/${targetUid}`,
        beforeState: {
          rider: currentClaims.rider === true,
          merchantId: currentClaims.merchantId ?? null,
        },
        afterState: {
          rider: false,
          merchantId: keepsMerchantScope ? (newClaims.merchantId ?? null) : null,
        },
      });

      return jsonNoStore({
        success: true,
        targetUid,
        action: "revoke_rider",
        merchantId: keepsMerchantScope ? (newClaims.merchantId ?? null) : null,
      });
    }

    // ---- demote: remove super_admin claim while preserving other roles ----
    if (action === "demote") {
      newClaims.super_admin = false;

      await auth.setCustomUserClaims(targetUid, newClaims);
      await auth.revokeRefreshTokens(targetUid);
      await db
        .collection("roleAssignments")
        .doc(targetUid)
        .set(
          {
            super_admin: false,
            revokedAt: Timestamp.now(),
          },
          { merge: true }
        );

      await writeAuditLog({
        actorUid: admin.uid,
        action: "role.demote",
        targetPath: `roleAssignments/${targetUid}`,
        beforeState: { super_admin: !!currentClaims.super_admin },
        afterState: { super_admin: false },
      });

      const result = { success: true, targetUid, action: "demote" };
      if (idempotencyKey) {
        await db
          .collection("idempotencyKeys")
          .doc(idempotencyKey)
          .set({ result, createdAt: Timestamp.now() });
      }
      return jsonNoStore(result);
    }

    // ---- revoke: canonical all-false boolean claims, omit merchantId, revoke refresh tokens ----
    if (action === "revoke") {
      const revokedClaims = { ...CANONICAL_REVOKED_CLAIMS };
      await auth.setCustomUserClaims(targetUid, revokedClaims);
      await auth.revokeRefreshTokens(targetUid);
      await db
        .collection("roleAssignments")
        .doc(targetUid)
        .set(
          {
            ...revokedClaims,
            merchantId: null,
            revokedAt: Timestamp.now(),
          },
          { merge: true }
        );

      await writeAuditLog({
        actorUid: admin.uid,
        action: "role.revoke",
        targetPath: `roleAssignments/${targetUid}`,
        beforeState: { claims: currentClaims },
        afterState: { ...revokedClaims, merchantId: null },
      });

      const result = { success: true, targetUid, action: "revoke" };
      if (idempotencyKey) {
        await db
          .collection("idempotencyKeys")
          .doc(idempotencyKey)
          .set({ result, createdAt: Timestamp.now() });
      }
      return jsonNoStore(result);
    }

    return jsonNoStore({ error: "Unexpected error" }, { status: 500 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Roles API error:", err);
    return jsonNoStore(
      { error: message },
      {
        status: getAuthErrorStatus(err),
      }
    );
  }
}
