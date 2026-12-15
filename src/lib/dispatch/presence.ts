import type { RiderAvailabilityStatus, RiderPresenceState } from "@/lib/firestoreSchema";

export interface DispatchPresenceConfig {
  heartbeatIntervalSeconds: number;
  offlineThresholdSeconds: number;
  staleThresholdSeconds: number;
}

export const DEFAULT_DISPATCH_GLOBAL_CONFIG: DispatchPresenceConfig = {
  heartbeatIntervalSeconds: 60,
  offlineThresholdSeconds: 150,
  staleThresholdSeconds: 30,
};

export interface ComputePresenceParams {
  availabilityStatus: RiderAvailabilityStatus;
  lastHeartbeatAtMs: number | null;
  nowMs: number;
  hasActiveDeliveries: boolean;
  isReconnecting?: boolean;
  config?: DispatchPresenceConfig;
}

export interface RiderSelfPresenceDTO {
  riderUid: string;
  primaryMerchantId: string;
  dispatchGroupId: string | null;
  availabilityStatus: RiderAvailabilityStatus;
  presenceState: RiderPresenceState;
  lastHeartbeatAt: string | null;
  lastOnlineAt: string | null;
  lastOfflineAt: string | null;
  hasActiveDeliveries: boolean;
  updatedAt: string | null;
}

export interface MerchantRiderPresenceDTO {
  riderUid: string;
  primaryMerchantId: string;
  dispatchGroupId: string | null;
  availabilityStatus: RiderAvailabilityStatus;
  presenceState: RiderPresenceState;
  lastHeartbeatAt: string | null;
  hasActiveDeliveries: boolean;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Resolves dispatch presence thresholds from config storage with Spark-safe defaults.
 */
export function resolveDispatchPresenceConfig(
  raw?: Partial<DispatchPresenceConfig> | null
): DispatchPresenceConfig {
  return {
    heartbeatIntervalSeconds: isPositiveFiniteNumber(raw?.heartbeatIntervalSeconds)
      ? raw.heartbeatIntervalSeconds
      : DEFAULT_DISPATCH_GLOBAL_CONFIG.heartbeatIntervalSeconds,
    offlineThresholdSeconds: isPositiveFiniteNumber(raw?.offlineThresholdSeconds)
      ? raw.offlineThresholdSeconds
      : DEFAULT_DISPATCH_GLOBAL_CONFIG.offlineThresholdSeconds,
    staleThresholdSeconds: isPositiveFiniteNumber(raw?.staleThresholdSeconds)
      ? raw.staleThresholdSeconds
      : DEFAULT_DISPATCH_GLOBAL_CONFIG.staleThresholdSeconds,
  };
}

/**
 * Validates that a merchant identifier is a non-empty, untrimmed-free, single path segment.
 */
export function isValidMerchantId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value === value.trim() &&
    !value.includes("/") &&
    value !== "." &&
    value !== ".."
  );
}

/**
 * Converts Firestore timestamps, plain objects, Dates, numbers, or ISO strings into epoch millis.
 */
export function timestampToMillis(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object") {
    const record = value as {
      toMillis?: () => unknown;
      seconds?: unknown;
      _seconds?: unknown;
      nanoseconds?: unknown;
      _nanoseconds?: unknown;
    };
    if (typeof record.toMillis === "function") {
      const ms = record.toMillis();
      return typeof ms === "number" && Number.isFinite(ms) ? ms : null;
    }
    const seconds =
      typeof record.seconds === "number"
        ? record.seconds
        : typeof record._seconds === "number"
          ? record._seconds
          : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      const nanos =
        typeof record.nanoseconds === "number"
          ? record.nanoseconds
          : typeof record._nanoseconds === "number"
            ? record._nanoseconds
            : 0;
      const ms = seconds * 1000 + Math.floor((Number.isFinite(nanos) ? nanos : 0) / 1_000_000);
      return Number.isFinite(ms) ? ms : null;
    }
  }
  return null;
}

/**
 * Serializes a timestamp-like value to an ISO-8601 string or null.
 */
export function timestampToIso(value: unknown): string | null {
  const ms = timestampToMillis(value);
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * Computes the five-state rider presence lifecycle deterministically from server timestamps.
 */
export function computeRiderPresenceState({
  availabilityStatus,
  lastHeartbeatAtMs,
  nowMs,
  hasActiveDeliveries,
  isReconnecting = false,
  config = DEFAULT_DISPATCH_GLOBAL_CONFIG,
}: ComputePresenceParams): RiderPresenceState {
  if (availabilityStatus === "OFFLINE") {
    return hasActiveDeliveries ? "OFFLINE_WITH_ACTIVE_ORDERS" : "OFFLINE";
  }

  if (lastHeartbeatAtMs === null) {
    return isReconnecting ? "RECONNECTING" : "STALE";
  }

  const ageSeconds = Math.max(0, (nowMs - lastHeartbeatAtMs) / 1000);
  if (ageSeconds > config.offlineThresholdSeconds) {
    return hasActiveDeliveries ? "OFFLINE_WITH_ACTIVE_ORDERS" : "OFFLINE";
  }

  if (isReconnecting) {
    return "RECONNECTING";
  }

  if (ageSeconds > config.heartbeatIntervalSeconds + config.staleThresholdSeconds) {
    return "STALE";
  }

  return "ONLINE";
}

/**
 * Deduplicates rapid duplicate heartbeats within staleThresholdSeconds unless recovering connectivity.
 */
export function isDuplicateHeartbeat(
  lastHeartbeatAtMs: number | null,
  nowMs: number,
  config: DispatchPresenceConfig,
  isRecovering = false
): boolean {
  if (isRecovering || lastHeartbeatAtMs === null) {
    return false;
  }
  const elapsedSeconds = (nowMs - lastHeartbeatAtMs) / 1000;
  return elapsedSeconds >= 0 && elapsedSeconds < config.staleThresholdSeconds;
}
