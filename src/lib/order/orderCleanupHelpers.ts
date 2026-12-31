const HIDDEN_ORDERS_PREFIX = "gangaram_hidden_orders_";
const AUTO_HIDE_ORDERS_PREFIX = "gangaram_orders_auto_hide_30d_";
const DAY_MS = 86_400_000;
const MAX_HIDDEN_ORDER_IDS = 500;

const ARCHIVABLE_STATUSES = new Set<string>([
  "delivered",
  "cancelled",
  "refunded",
  "payment_failed",
]);

export function isOrderArchivable(status: string | null | undefined): boolean {
  if (!status || typeof status !== "string") return false;
  return ARCHIVABLE_STATUSES.has(status.trim());
}

export function parseOrderCreatedAtMs(createdAt: unknown): number | null {
  if (!createdAt) return null;
  if (typeof createdAt === "number" && Number.isFinite(createdAt)) {
    return createdAt;
  }
  if (createdAt instanceof Date) {
    const ms = createdAt.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof createdAt === "string") {
    const ms = Date.parse(createdAt);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof createdAt === "object") {
    const obj = createdAt as {
      toDate?: () => Date;
      toMillis?: () => number;
      seconds?: number;
    };
    if (typeof obj.toMillis === "function") {
      const ms = obj.toMillis();
      if (typeof ms === "number" && Number.isFinite(ms)) return ms;
    }
    if (typeof obj.toDate === "function") {
      const d = obj.toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) return d.getTime();
    }
    if (typeof obj.seconds === "number" && Number.isFinite(obj.seconds)) {
      return obj.seconds * 1000;
    }
  }
  return null;
}

export function readHiddenOrderIds(
  uid: string | null | undefined,
  storage?: Pick<Storage, "getItem"> | null
): string[] {
  if (!uid) return [];
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return [];
  try {
    const raw = target.getItem(`${HIDDEN_ORDERS_PREFIX}${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .slice(-MAX_HIDDEN_ORDER_IDS);
  } catch {
    return [];
  }
}

export function writeHiddenOrderIds(
  uid: string | null | undefined,
  ids: readonly string[],
  storage?: Pick<Storage, "setItem" | "removeItem"> | null
): string[] {
  if (!uid) return [];
  const deduped = Array.from(
    new Set(ids.filter((id) => typeof id === "string" && id.trim().length > 0))
  ).slice(-MAX_HIDDEN_ORDER_IDS);

  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return deduped;
  try {
    if (deduped.length === 0) {
      target.removeItem(`${HIDDEN_ORDERS_PREFIX}${uid}`);
    } else {
      target.setItem(`${HIDDEN_ORDERS_PREFIX}${uid}`, JSON.stringify(deduped));
    }
  } catch {
    // Ignore storage quota or restriction
  }
  return deduped;
}

export function readAutoHideOldOrders(
  uid: string | null | undefined,
  storage?: Pick<Storage, "getItem"> | null
): boolean {
  if (!uid) return false;
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return false;
  try {
    return target.getItem(`${AUTO_HIDE_ORDERS_PREFIX}${uid}`) === "1";
  } catch {
    return false;
  }
}

export function writeAutoHideOldOrders(
  uid: string | null | undefined,
  enabled: boolean,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null
): void {
  if (!uid) return;
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return;
  try {
    if (enabled) {
      target.setItem(`${AUTO_HIDE_ORDERS_PREFIX}${uid}`, "1");
    } else {
      target.removeItem(`${AUTO_HIDE_ORDERS_PREFIX}${uid}`);
    }
  } catch {
    // Ignore storage restriction
  }
}

/**
 * Selects only finished/archivable order IDs eligible for hiding.
 * Active orders ("pending_payment", "paid", "preparing", "ready", "out_for_delivery")
 * are NEVER archived so a live delivery is never hidden from the user.
 */
export function selectOrderIdsForArchive<
  T extends { id: string; status: string; createdAt?: unknown },
>(
  orders: readonly T[],
  maxAgeDays: number | null,
  nowMs: number = Date.now()
): string[] {
  const cutoffMs =
    maxAgeDays !== null && Number.isFinite(maxAgeDays) && maxAgeDays > 0
      ? nowMs - maxAgeDays * DAY_MS
      : null;

  const ids: string[] = [];
  for (const order of orders) {
    if (!isOrderArchivable(order.status)) continue;
    if (cutoffMs === null) {
      ids.push(order.id);
      continue;
    }
    const createdMs = parseOrderCreatedAtMs(order.createdAt);
    if (createdMs !== null && createdMs < cutoffMs) {
      ids.push(order.id);
    }
  }
  return ids;
}
