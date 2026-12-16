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

export const DEFAULT_MAX_ACTIVE_ORDERS = 3;
export const MAX_CONFIGURABLE_ACTIVE_ORDERS = 20;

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
  activeOrderCount?: number;
  effectiveMaxActiveOrders?: number;
  deliverFirstOrderId?: string | null;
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

export interface DispatchPresenceConfigValidation {
  valid: boolean;
  reason?: string;
}

/**
 * Validates presence timing invariants so deduplication, stale detection, and offline timeout never conflict.
 */
export function validateDispatchPresenceConfig(
  config: Partial<DispatchPresenceConfig> | null | undefined
): DispatchPresenceConfigValidation {
  if (!config || typeof config !== "object") {
    return { valid: false, reason: "Configuration object is required" };
  }

  const { heartbeatIntervalSeconds, offlineThresholdSeconds, staleThresholdSeconds } = config;
  if (
    !isPositiveFiniteNumber(heartbeatIntervalSeconds) ||
    !isPositiveFiniteNumber(offlineThresholdSeconds) ||
    !isPositiveFiniteNumber(staleThresholdSeconds)
  ) {
    return {
      valid: false,
      reason: "All presence timing thresholds must be positive finite numbers",
    };
  }

  if (!(staleThresholdSeconds < heartbeatIntervalSeconds)) {
    return {
      valid: false,
      reason: "staleThresholdSeconds must be strictly less than heartbeatIntervalSeconds",
    };
  }

  if (!(heartbeatIntervalSeconds + staleThresholdSeconds < offlineThresholdSeconds)) {
    return {
      valid: false,
      reason:
        "heartbeatIntervalSeconds + staleThresholdSeconds must be strictly less than offlineThresholdSeconds",
    };
  }

  return { valid: true };
}

/**
 * Resolves dispatch presence thresholds from config storage.
 * Preserves valid configurations untouched and safely rejects invalid ones back to approved defaults.
 */
export function resolveDispatchPresenceConfig(
  raw?: Partial<DispatchPresenceConfig> | null
): DispatchPresenceConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_DISPATCH_GLOBAL_CONFIG };
  }

  const hasHeartbeat = raw.heartbeatIntervalSeconds !== undefined;
  const hasOffline = raw.offlineThresholdSeconds !== undefined;
  const hasStale = raw.staleThresholdSeconds !== undefined;

  if (!hasHeartbeat && !hasOffline && !hasStale) {
    return { ...DEFAULT_DISPATCH_GLOBAL_CONFIG };
  }

  const candidate: Partial<DispatchPresenceConfig> = {
    heartbeatIntervalSeconds: hasHeartbeat
      ? raw.heartbeatIntervalSeconds
      : DEFAULT_DISPATCH_GLOBAL_CONFIG.heartbeatIntervalSeconds,
    offlineThresholdSeconds: hasOffline
      ? raw.offlineThresholdSeconds
      : DEFAULT_DISPATCH_GLOBAL_CONFIG.offlineThresholdSeconds,
    staleThresholdSeconds: hasStale
      ? raw.staleThresholdSeconds
      : DEFAULT_DISPATCH_GLOBAL_CONFIG.staleThresholdSeconds,
  };

  if (!validateDispatchPresenceConfig(candidate).valid) {
    return { ...DEFAULT_DISPATCH_GLOBAL_CONFIG };
  }

  return {
    heartbeatIntervalSeconds: candidate.heartbeatIntervalSeconds!,
    offlineThresholdSeconds: candidate.offlineThresholdSeconds!,
    staleThresholdSeconds: candidate.staleThresholdSeconds!,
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
 * Deduplicates rapid duplicate heartbeats strictly from server-authoritative lastHeartbeatAt timestamps.
 */
export function isDuplicateHeartbeat(
  lastHeartbeatAtMs: number | null,
  nowMs: number,
  config: DispatchPresenceConfig
): boolean {
  if (lastHeartbeatAtMs === null) {
    return false;
  }
  const elapsedSeconds = (nowMs - lastHeartbeatAtMs) / 1000;
  return elapsedSeconds >= 0 && elapsedSeconds < config.staleThresholdSeconds;
}

/**
 * Validates whether a capacity value is a positive integer within operational bounds.
 */
export function isValidMaxActiveOrders(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_CONFIGURABLE_ACTIVE_ORDERS
  );
}

/**
 * Resolves a rider's global active-order ceiling across rider override, primary shop config, and global default.
 */
export function resolveEffectiveMaxActiveOrders(params: {
  riderState?: { maxActiveOrdersOverride?: unknown } | null;
  merchantConfig?: { maxActiveOrders?: unknown } | null;
  globalConfig?: { maxActiveOrders?: unknown } | null;
}): number {
  if (isValidMaxActiveOrders(params.riderState?.maxActiveOrdersOverride)) {
    return params.riderState.maxActiveOrdersOverride;
  }
  if (isValidMaxActiveOrders(params.merchantConfig?.maxActiveOrders)) {
    return params.merchantConfig.maxActiveOrders;
  }
  if (isValidMaxActiveOrders(params.globalConfig?.maxActiveOrders)) {
    return params.globalConfig.maxActiveOrders;
  }
  return DEFAULT_MAX_ACTIVE_ORDERS;
}

/**
 * Normalizes and deduplicates an active order ID array while keeping canonical order.
 */
export function normalizeActiveOrderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        normalized.push(trimmed);
      }
    }
  }
  return normalized;
}
