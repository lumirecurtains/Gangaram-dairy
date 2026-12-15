import * as crypto from "crypto";
import type { OrderCustodyState } from "@/lib/firestoreSchema";
import { timestampToIso } from "@/lib/dispatch/presence";

export const HANDOFF_TTL_MS = 15 * 60 * 1000;
export const MAX_HANDOFF_CODE_ATTEMPTS = 5;

export interface SanitizedHandoffDTO {
  status: "PENDING" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
  fromRiderId: string;
  toRiderId: string;
  initiatedBy: string;
  reason: string;
  initiatedAt: string | null;
  expiresAt: string | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
}

/**
 * Resolves physical custody state from an order document while remaining backward compatible
 * with Batch 2 out_for_delivery orders that predate explicit custodyState.
 */
export function resolveOrderCustodyState(
  orderData: Record<string, unknown> | null | undefined
): OrderCustodyState | null {
  if (!orderData || orderData.status !== "out_for_delivery") {
    return null;
  }

  const handoff =
    orderData.handoff && typeof orderData.handoff === "object"
      ? (orderData.handoff as Record<string, unknown>)
      : null;

  if (handoff?.status === "PENDING" || orderData.custodyState === "HANDOFF_PENDING") {
    return "HANDOFF_PENDING";
  }

  if (
    orderData.pickupConfirmedAt != null ||
    orderData.custodyState === "PICKED_UP_IN_TRANSIT"
  ) {
    return "PICKED_UP_IN_TRANSIT";
  }

  return "ASSIGNED_AT_SHOP";
}

/**
 * Generates a 4-digit handoff code and its salted scrypt hash.
 */
export function generateHandoffCode(): { code: string; codeHash: string } {
  const code = crypto.randomInt(1000, 10000).toString();
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(code, salt, 64).toString("hex");
  return { code, codeHash: `${salt}:${hash}` };
}

/**
 * Verifies a 4-digit handoff code against a stored scrypt hash using constant-time comparison.
 */
export function verifyHandoffCode(code: string, storedHash: string): boolean {
  const trimmed = code.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    return false;
  }
  const [salt, expectedHex] = (storedHash || "").split(":");
  if (!salt || !expectedHex) {
    return false;
  }
  const computedBuf = crypto.scryptSync(trimmed, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (computedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(computedBuf, expectedBuf);
}

/**
 * Strips sensitive handoffCodeHash and serializes timestamps for UI / API clients.
 */
export function sanitizeHandoffForClient(rawHandoff: unknown): SanitizedHandoffDTO | null {
  if (!rawHandoff || typeof rawHandoff !== "object") {
    return null;
  }
  const h = rawHandoff as Record<string, unknown>;
  const status = h.status;
  if (
    status !== "PENDING" &&
    status !== "CONFIRMED" &&
    status !== "CANCELLED" &&
    status !== "EXPIRED"
  ) {
    return null;
  }

  return {
    status,
    fromRiderId: typeof h.fromRiderId === "string" ? h.fromRiderId : "",
    toRiderId: typeof h.toRiderId === "string" ? h.toRiderId : "",
    initiatedBy: typeof h.initiatedBy === "string" ? h.initiatedBy : "",
    reason: typeof h.reason === "string" ? h.reason : "",
    initiatedAt: timestampToIso(h.initiatedAt),
    expiresAt: timestampToIso(h.expiresAt),
    confirmedAt: timestampToIso(h.confirmedAt),
    cancelledAt: timestampToIso(h.cancelledAt),
  };
}
