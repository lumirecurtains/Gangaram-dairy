export const AUTO_CLEANUP_PREF_KEY = "gangaram_notif_auto_clean_7d";
export const AUTO_CLEANUP_LAST_RUN_KEY = "gangaram_notif_auto_clean_notice";

const DAY_MS = 86_400_000;

export function parseNotificationTimestampMs(createdAt: unknown): number | null {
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

export function partitionNotificationsByAge<
  T extends { id: string; createdAt?: unknown },
>(
  items: readonly T[],
  maxAgeDays: number | null,
  nowMs: number = Date.now()
): { toDelete: T[]; toKeep: T[] } {
  if (maxAgeDays === null) {
    return { toDelete: [...items], toKeep: [] };
  }
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) {
    return { toDelete: [], toKeep: [...items] };
  }

  const cutoffMs = nowMs - maxAgeDays * DAY_MS;
  const toDelete: T[] = [];
  const toKeep: T[] = [];

  for (const item of items) {
    const tsMs = parseNotificationTimestampMs(item.createdAt);
    if (tsMs !== null && tsMs < cutoffMs) {
      toDelete.push(item);
    } else {
      toKeep.push(item);
    }
  }

  return { toDelete, toKeep };
}

export function chunkItems<T>(items: readonly T[], chunkSize = 400): T[][] {
  if (items.length === 0) return [];
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function readAutoCleanupEnabled(
  storage?: Pick<Storage, "getItem"> | null
): boolean {
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return false;
  try {
    return target.getItem(AUTO_CLEANUP_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeAutoCleanupEnabled(
  enabled: boolean,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null
): void {
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return;
  try {
    if (enabled) {
      target.setItem(AUTO_CLEANUP_PREF_KEY, "1");
    } else {
      target.removeItem(AUTO_CLEANUP_PREF_KEY);
    }
  } catch {
    // Ignore storage restriction
  }
}
