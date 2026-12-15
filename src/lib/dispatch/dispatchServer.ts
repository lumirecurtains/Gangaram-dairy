import { NextRequest } from "next/server";
import { Timestamp, type Firestore, type Transaction } from "firebase-admin/firestore";
import type { AuthenticatedUser } from "@/lib/api/verifyAuth";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import {
  DispatchClaimError,
  assertRiderEligibleForClaim,
  isRiderEligibleForShop,
  type RiderCapacitySnapshot,
} from "@/lib/dispatch/capacityTx";

export const DISPATCH_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface SanitizedDispatchRiderDTO {
  riderUid: string;
  label: string;
  isPrimaryForShop: boolean;
  dispatchGroupId: string | null;
  availabilityStatus: "ONLINE" | "OFFLINE";
  presenceState: string;
  activeOrderCount: number;
  effectiveMaxActiveOrders: number;
  lastHeartbeatAt: string | null;
  eligibleForShop: boolean;
}

export function extractIdempotencyKey(request: NextRequest): string {
  const raw = request.headers.get("Idempotency-Key");
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!key || key.length > 128 || key.includes("/")) {
    throw new DispatchClaimError(
      "IDEMPOTENCY_KEY_REQUIRED",
      "Idempotency-Key header is required",
      400
    );
  }
  return key;
}

export async function parseJsonObject(request: NextRequest): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new DispatchClaimError("INVALID_PAYLOAD", "Invalid JSON payload", 400);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof DispatchClaimError) throw err;
    throw new DispatchClaimError("INVALID_JSON", "Invalid JSON body", 400);
  }
}

export function validateIdValue(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.includes("/") || value === "." || value === "..") {
    throw new DispatchClaimError("INVALID_PARAMETER", `Valid ${fieldName} is required`, 400);
  }
  return value;
}

export function validateMandatoryReason(value: unknown, minLength = 5): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length < minLength) {
    throw new DispatchClaimError(
      "REASON_REQUIRED",
      `reason is required (minimum ${minLength} characters)`,
      400
    );
  }
  return trimmed;
}

export function assertDispatcherForOrder(user: AuthenticatedUser, orderMerchantId: string | null): string {
  if (!user.isSuperAdmin && !user.isHotelAdmin) {
    throw new DispatchClaimError(
      "FORBIDDEN",
      "Forbidden: Hotel Admin or Super Admin access required",
      403
    );
  }
  if (!orderMerchantId || !isValidMerchantId(orderMerchantId)) {
    throw new DispatchClaimError("INVALID_ORDER_MERCHANT", "Order is missing a valid merchantId", 400);
  }
  if (!user.isSuperAdmin && (!isValidMerchantId(user.merchantId) || user.merchantId !== orderMerchantId)) {
    throw new DispatchClaimError(
      "FORBIDDEN_CROSS_MERCHANT",
      "Forbidden: cannot manage dispatch for another merchant",
      403
    );
  }
  return orderMerchantId;
}

export function assertTargetRiderEligibleForOrder(params: {
  user: AuthenticatedUser;
  riderSnapshot: RiderCapacitySnapshot;
  merchantData: Record<string, unknown> | null;
  orderMerchantId: string;
  orderId: string;
  crossZoneOverride: boolean;
  reason?: string;
  nowMs: number;
}): { isCrossZoneOverride: boolean } {
  const { user, riderSnapshot, merchantData, orderMerchantId, orderId, crossZoneOverride, reason, nowMs } = params;

  const eligibleForShop = isRiderEligibleForShop({
    riderData: riderSnapshot.riderData,
    merchantData,
    orderMerchantId,
  });

  let usedCrossZoneOverride = false;
  if (!eligibleForShop) {
    if (!user.isSuperAdmin) {
      throw new DispatchClaimError(
        "FORBIDDEN_CROSS_ZONE",
        "Rider does not belong to this shop or its dispatch group",
        403
      );
    }
    if (!crossZoneOverride) {
      throw new DispatchClaimError(
        "CROSS_ZONE_OVERRIDE_REQUIRED",
        "Cross-zone assignment requires explicit crossZoneOverride: true and a reason",
        400
      );
    }
    validateMandatoryReason(reason, 5);
    usedCrossZoneOverride = true;
  }

  assertRiderEligibleForClaim({
    snapshot: riderSnapshot,
    orderId,
    nowMs,
  });

  return { isCrossZoneOverride: usedCrossZoneOverride };
}

export function checkIdempotencyReplayTx(params: {
  idemSnap: { exists: boolean; data: () => Record<string, unknown> | undefined };
  operation: string;
  fingerprint: string;
}): Record<string, unknown> | null {
  if (!params.idemSnap.exists) {
    return null;
  }
  const record = params.idemSnap.data() ?? {};
  if (record.operation !== params.operation || record.fingerprint !== params.fingerprint) {
    throw new DispatchClaimError(
      "IDEMPOTENCY_CONFLICT",
      "Idempotency-Key was already used for a different dispatch request",
      409
    );
  }
  if (record.status === "completed" && record.result && typeof record.result === "object") {
    return record.result as Record<string, unknown>;
  }
  return null;
}

export function writeIdempotencyCompletedTx(
  tx: Transaction,
  db: Firestore,
  params: {
    uid: string;
    key: string;
    operation: string;
    fingerprint: string;
    result: Record<string, unknown>;
    nowMs: number;
  }
): void {
  const nowTs = Timestamp.now();
  tx.set(db.collection("idempotencyKeys").doc(`${params.uid}_${params.key}`), {
    key: params.key,
    uid: params.uid,
    operation: params.operation,
    fingerprint: params.fingerprint,
    status: "completed",
    result: params.result,
    createdAt: nowTs,
    updatedAt: nowTs,
    ttl: Timestamp.fromMillis(params.nowMs + DISPATCH_IDEMPOTENCY_TTL_MS),
  });
}
