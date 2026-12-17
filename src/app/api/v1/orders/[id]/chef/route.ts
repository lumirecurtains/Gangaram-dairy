// ============================================================
// POST /api/v1/orders/[id]/chef — Atomic Chef Ownership Management
// Kitchen Phase 1 Batch 1 (KIT-008)
// Soft claim with controlled manager takeover:
//   - CLAIM: authorized merchant staff/admin claims an unassigned active order
//   - RELEASE: assigned chef releases own claim, or hotel_admin/super_admin releases
//   - TAKEOVER: hotel_admin/super_admin takes over or reassigns to verified same-merchant staff
// Preserves ownership history via auditLogs. Zero recurring cost.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { resolveActorRoleLabel } from "@/lib/dispatch/outbox";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import {
  MAX_CHEF_TAKEOVER_REASON_LENGTH,
  isOrderEligibleForChefClaim,
  resolveChefDisplayName,
  sanitizeCookingNote,
} from "@/lib/kitchen/chefOwnership";

interface RouteParams {
  params: Promise<{ id: string }>;
}

type ChefAction = "CLAIM" | "RELEASE" | "TAKEOVER";

class ChefOwnershipError extends Error {
  readonly httpStatus: number;
  readonly code: string;
  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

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

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await verifyAuth(request);
    const { id: orderId } = await params;

    if (!orderId || orderId.includes("/") || orderId.includes("..")) {
      return NextResponse.json({ error: "Invalid orderId" }, { status: 400 });
    }

    if (!user.isSuperAdmin && !user.isHotelAdmin && !user.isMerchantStaff) {
      return NextResponse.json(
        { error: "Forbidden: Kitchen staff or manager access required" },
        { status: 403 }
      );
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

    const action = typeof body.action === "string" ? body.action.trim().toUpperCase() : "";
    if (action !== "CLAIM" && action !== "RELEASE" && action !== "TAKEOVER") {
      return NextResponse.json(
        { error: "action must be CLAIM, RELEASE, or TAKEOVER" },
        { status: 400 }
      );
    }

    const reasonCheck = sanitizeCookingNote(
      body.reason,
      MAX_CHEF_TAKEOVER_REASON_LENGTH,
      "reason"
    );
    if (!reasonCheck.ok) {
      return NextResponse.json({ error: reasonCheck.error }, { status: 400 });
    }
    const reason = reasonCheck.value;

    const rawTargetChefId = body.targetChefId;
    if (rawTargetChefId !== undefined && rawTargetChefId !== null && !isValidUid(rawTargetChefId)) {
      return NextResponse.json({ error: "Invalid targetChefId" }, { status: 400 });
    }
    const requestedTargetChefId = isValidUid(rawTargetChefId) ? rawTargetChefId : null;

    const isManager = user.isHotelAdmin || user.isSuperAdmin;
    if (action === "TAKEOVER" && !isManager) {
      return NextResponse.json(
        { error: "Forbidden: only branch managers or super admins can take over another chef's order" },
        { status: 403 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const actorUserRef = db.collection("users").doc(user.uid);
    const actorRole = resolveActorRoleLabel(user);

    const targetUidForTakeover =
      action === "TAKEOVER" ? (requestedTargetChefId ?? user.uid) : null;
    const targetUserRef =
      targetUidForTakeover && targetUidForTakeover !== user.uid
        ? db.collection("users").doc(targetUidForTakeover)
        : null;
    const targetRoleRef =
      targetUidForTakeover && targetUidForTakeover !== user.uid
        ? db.collection("roleAssignments").doc(targetUidForTakeover)
        : null;

    type ChefTxOutcome = {
      status: "updated" | "noop";
      merchantId: string;
      beforeChefId: string | null;
      beforeChefName: string | null;
      assignedChefId: string | null;
      assignedChefName: string | null;
    };

    const outcome = await db.runTransaction<ChefTxOutcome>(async (tx) => {
      // Phase 1 — Read all dependencies before any write
      const [orderSnap, actorUserSnap, targetUserSnap, targetRoleSnap] = await Promise.all([
        tx.get(orderRef),
        tx.get(actorUserRef),
        targetUserRef ? tx.get(targetUserRef) : Promise.resolve(null),
        targetRoleRef ? tx.get(targetRoleRef) : Promise.resolve(null),
      ]);

      // Phase 2 — Validation
      if (!orderSnap.exists) {
        throw new ChefOwnershipError("NOT_FOUND", "Order not found", 404);
      }

      const orderData = orderSnap.data()!;
      const orderMerchantId = isValidMerchantId(orderData.merchantId)
        ? String(orderData.merchantId)
        : null;

      if (!user.isSuperAdmin) {
        if (!isValidMerchantId(user.merchantId) || !orderMerchantId || user.merchantId !== orderMerchantId) {
          throw new ChefOwnershipError(
            "FORBIDDEN_MERCHANT_SCOPE",
            "Forbidden: cross-merchant chef ownership modification denied",
            403
          );
        }
      }

      if (!isOrderEligibleForChefClaim(orderData.status)) {
        throw new ChefOwnershipError(
          "INVALID_STATUS",
          `Cannot modify chef ownership for order in '${String(orderData.status)}' status`,
          400
        );
      }

      const currentChefId =
        typeof orderData.assignedChefId === "string" && orderData.assignedChefId.trim().length > 0
          ? orderData.assignedChefId.trim()
          : null;
      const currentChefName =
        typeof orderData.assignedChefName === "string" && orderData.assignedChefName.trim().length > 0
          ? orderData.assignedChefName.trim()
          : null;

      const actorDisplayName = resolveChefDisplayName({
        userDocName: actorUserSnap.exists ? actorUserSnap.data()?.name : undefined,
        phoneNumber: user.phoneNumber ?? (actorUserSnap.exists ? actorUserSnap.data()?.phone : undefined),
        roleLabel: actorRole,
      });

      const nowTs = Timestamp.now();

      if (action === "CLAIM") {
        if (currentChefId === user.uid) {
          return {
            status: "noop",
            merchantId: orderMerchantId ?? "",
            beforeChefId: currentChefId,
            beforeChefName: currentChefName,
            assignedChefId: currentChefId,
            assignedChefName: currentChefName ?? actorDisplayName,
          };
        }
        if (currentChefId !== null) {
          throw new ChefOwnershipError(
            "ALREADY_CLAIMED",
            `Order is already claimed by ${currentChefName ?? "another chef"}`,
            409
          );
        }

        tx.update(orderRef, {
          assignedChefId: user.uid,
          assignedChefName: actorDisplayName,
          assignedChefAt: nowTs,
          updatedAt: nowTs,
          updatedBy: user.uid,
        });

        return {
          status: "updated",
          merchantId: orderMerchantId ?? "",
          beforeChefId: null,
          beforeChefName: null,
          assignedChefId: user.uid,
          assignedChefName: actorDisplayName,
        };
      }

      if (action === "RELEASE") {
        if (currentChefId === null) {
          return {
            status: "noop",
            merchantId: orderMerchantId ?? "",
            beforeChefId: null,
            beforeChefName: null,
            assignedChefId: null,
            assignedChefName: null,
          };
        }

        if (currentChefId !== user.uid && !isManager) {
          throw new ChefOwnershipError(
            "FORBIDDEN",
            "Forbidden: you can only release orders claimed by you",
            403
          );
        }

        tx.update(orderRef, {
          assignedChefId: null,
          assignedChefName: null,
          assignedChefAt: null,
          updatedAt: nowTs,
          updatedBy: user.uid,
        });

        return {
          status: "updated",
          merchantId: orderMerchantId ?? "",
          beforeChefId: currentChefId,
          beforeChefName: currentChefName,
          assignedChefId: null,
          assignedChefName: null,
        };
      }

      // action === "TAKEOVER" (already verified isManager)
      const nextChefId = targetUidForTakeover ?? user.uid;
      let nextChefName = actorDisplayName;

      if (nextChefId !== user.uid) {
        if (!targetRoleSnap?.exists) {
          throw new ChefOwnershipError(
            "FORBIDDEN_TARGET_STAFF",
            "Forbidden: target chef does not have an active role assignment",
            403
          );
        }
        const targetRoleData = targetRoleSnap.data() as Record<string, unknown>;
        const targetIsKitchenEligible =
          targetRoleData.merchant_staff === true || targetRoleData.hotel_admin === true;
        const targetMerchantId = isValidMerchantId(targetRoleData.merchantId)
          ? String(targetRoleData.merchantId)
          : null;

        if (!targetIsKitchenEligible || !orderMerchantId || targetMerchantId !== orderMerchantId) {
          throw new ChefOwnershipError(
            "FORBIDDEN_TARGET_STAFF",
            "Forbidden: target chef must belong to the same merchant",
            403
          );
        }

        nextChefName = resolveChefDisplayName({
          userDocName: targetUserSnap?.exists ? targetUserSnap.data()?.name : undefined,
          phoneNumber: targetUserSnap?.exists ? targetUserSnap.data()?.phone : undefined,
          roleLabel: targetRoleData.hotel_admin === true ? "hotel_admin" : "merchant_staff",
        });
      }

      if (currentChefId === nextChefId) {
        return {
          status: "noop",
          merchantId: orderMerchantId ?? "",
          beforeChefId: currentChefId,
          beforeChefName: currentChefName,
          assignedChefId: currentChefId,
          assignedChefName: currentChefName ?? nextChefName,
        };
      }

      tx.update(orderRef, {
        assignedChefId: nextChefId,
        assignedChefName: nextChefName,
        assignedChefAt: nowTs,
        updatedAt: nowTs,
        updatedBy: user.uid,
      });

      return {
        status: "updated",
        merchantId: orderMerchantId ?? "",
        beforeChefId: currentChefId,
        beforeChefName: currentChefName,
        assignedChefId: nextChefId,
        assignedChefName: nextChefName,
      };
    });

    if (outcome.status === "updated") {
      await writeAuditLog({
        actorUid: user.uid,
        action: `kitchen.chef.${(action as ChefAction).toLowerCase()}`,
        targetPath: `orders/${orderId}`,
        beforeState: {
          assignedChefId: outcome.beforeChefId,
          assignedChefName: outcome.beforeChefName,
        },
        afterState: {
          assignedChefId: outcome.assignedChefId,
          assignedChefName: outcome.assignedChefName,
          merchantId: outcome.merchantId,
          actorRole,
          reason,
        },
      });
    }

    return NextResponse.json({
      success: true,
      status: outcome.status,
      orderId,
      assignedChefId: outcome.assignedChefId,
      assignedChefName: outcome.assignedChefName,
    });
  } catch (err: unknown) {
    if (err instanceof ChefOwnershipError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus }
      );
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Chef ownership update error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
