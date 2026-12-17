// ============================================================
// Kitchen Phase 1 Batch 1 — Pure Chef Ownership, Workload & Notes Helpers
// Zero recurring Firestore cost: workloads are derived purely from active orders.
// ============================================================

export const MAX_ORDER_NOTES_LENGTH = 300;
export const MAX_ITEM_COOKING_NOTES_LENGTH = 150;
export const MAX_CHEF_TAKEOVER_REASON_LENGTH = 200;
export const MAX_CUSTOMER_NAME_LENGTH = 100;

export const CHEF_ACTIVE_STATUSES = ["paid", "preparing"] as const;
export type ChefActiveStatus = (typeof CHEF_ACTIVE_STATUSES)[number];

export interface ChefWorkloadEntry {
  chefId: string;
  chefName: string;
  activeCount: number;
  orderIds: string[];
}

export type NoteValidationResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

/**
 * Validates and normalizes an optional cooking note string.
 * Rejects non-string values and strings exceeding maxLength.
 */
export function sanitizeCookingNote(
  raw: unknown,
  maxLength: number,
  fieldName: string
): NoteValidationResult {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: `${fieldName} must be a string` };
  }
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) {
    return { ok: true, value: null };
  }
  if (normalized.length > maxLength) {
    return {
      ok: false,
      error: `${fieldName} cannot exceed ${maxLength} characters`,
    };
  }
  return { ok: true, value: normalized };
}

/**
 * Extracts a safe customer display name from a verified server profile record.
 */
export function sanitizeCustomerName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_CUSTOMER_NAME_LENGTH);
}

/**
 * Extracts a safe customer phone string from verified Auth/profile sources.
 * Never returns a fabricated or placeholder phone number.
 */
export function sanitizeCustomerPhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return null;
  if (digits === "9876543210") return null;
  return cleaned;
}

/**
 * Checks whether an order status is eligible for active kitchen chef ownership.
 * Completed, ready, out_for_delivery, cancelled, refunded, or unpaid orders are ineligible.
 */
export function isOrderEligibleForChefClaim(status: unknown): status is ChefActiveStatus {
  return status === "paid" || status === "preparing";
}

/**
 * Resolves a human-readable chef display name from trusted server identity data.
 */
export function resolveChefDisplayName(params: {
  userDocName?: unknown;
  phoneNumber?: string | null;
  roleLabel?: string;
}): string {
  const fromProfile = sanitizeCustomerName(params.userDocName);
  if (fromProfile) return fromProfile;

  if (typeof params.phoneNumber === "string") {
    const digits = params.phoneNumber.replace(/\D/g, "");
    if (digits.length >= 4) {
      return `Staff ••••${digits.slice(-4)}`;
    }
  }

  return params.roleLabel === "hotel_admin"
    ? "Branch Manager"
    : params.roleLabel === "super_admin"
      ? "Platform Admin"
      : "Kitchen Staff";
}

/**
 * Derives per-chef active workload strictly from active Kitchen orders (`paid` | `preparing`).
 * Excludes ready, out_for_delivery, delivered, cancelled, refunded, and unassigned orders.
 */
export function computeChefWorkloads(
  orders: ReadonlyArray<{
    id: string;
    status: string;
    assignedChefId?: string | null;
    assignedChefName?: string | null;
  }>
): ChefWorkloadEntry[] {
  const byChef = new Map<string, ChefWorkloadEntry>();

  for (const order of orders) {
    if (!isOrderEligibleForChefClaim(order.status)) continue;
    const chefId =
      typeof order.assignedChefId === "string" && order.assignedChefId.trim().length > 0
        ? order.assignedChefId.trim()
        : null;
    if (!chefId) continue;

    const existing = byChef.get(chefId);
    if (existing) {
      existing.activeCount += 1;
      existing.orderIds.push(order.id);
    } else {
      const chefName =
        typeof order.assignedChefName === "string" && order.assignedChefName.trim().length > 0
          ? order.assignedChefName.trim()
          : "Kitchen Staff";
      byChef.set(chefId, {
        chefId,
        chefName,
        activeCount: 1,
        orderIds: [order.id],
      });
    }
  }

  return Array.from(byChef.values()).sort((a, b) => {
    if (b.activeCount !== a.activeCount) return b.activeCount - a.activeCount;
    return a.chefName.localeCompare(b.chefName);
  });
}
