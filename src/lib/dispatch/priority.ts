import type { DispatchPriorityWeights, OrderPriorityTier } from "@/lib/firestoreSchema";
import { timestampToMillis } from "@/lib/dispatch/presence";

export const DEFAULT_PRIORITY_WEIGHTS: DispatchPriorityWeights = {
  NORMAL: 0,
  HIGH: 40,
  URGENT: 100,
  readyWaitPointsPerMin: 3,
  prepDelayPointsPerMin: 1,
  prepDelayWarnMin: 15,
  readyWaitWarnMin: 8,
  readyWaitCritMin: 15,
  maxWaitCapMin: 25,
};

export interface PriorityComparableOrder {
  id: string;
  status?: string;
  priorityTier?: unknown;
  readyAt?: unknown;
  acceptedAt?: unknown;
  paidAt?: unknown;
  createdAt?: unknown;
  deliveredAt?: unknown;
  assignedAt?: unknown;
}

export interface OrderWaitMetrics {
  readyWaitMin: number;
  prepElapsedMin: number;
  prepDelayMin: number;
  readyWaitSeverity: "normal" | "warn" | "critical";
  prepDelaySeverity: "normal" | "warn";
}

export interface DispatchPriorityScore {
  tier: OrderPriorityTier;
  tierScore: number;
  readyScore: number;
  prepScore: number;
  totalScore: number;
  metrics: OrderWaitMetrics;
}

export function normalizePriorityTier(raw: unknown): OrderPriorityTier {
  if (raw === "URGENT" || raw === "HIGH") {
    return raw;
  }
  return "NORMAL";
}

function readFiniteNonNegative(raw: unknown, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Validates priorityWeights overrides and falls back safely to defaults when missing or invalid.
 */
export function resolvePriorityWeights(
  raw?: Partial<DispatchPriorityWeights> | Record<string, unknown> | null
): DispatchPriorityWeights {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_PRIORITY_WEIGHTS };
  }

  const w = raw as Record<string, unknown>;
  const readyWaitWarnMin = readFiniteNonNegative(
    w.readyWaitWarnMin,
    DEFAULT_PRIORITY_WEIGHTS.readyWaitWarnMin
  );
  const rawCrit = readFiniteNonNegative(
    w.readyWaitCritMin,
    DEFAULT_PRIORITY_WEIGHTS.readyWaitCritMin
  );

  return {
    NORMAL: readFiniteNonNegative(w.NORMAL, DEFAULT_PRIORITY_WEIGHTS.NORMAL),
    HIGH: readFiniteNonNegative(w.HIGH, DEFAULT_PRIORITY_WEIGHTS.HIGH),
    URGENT: readFiniteNonNegative(w.URGENT, DEFAULT_PRIORITY_WEIGHTS.URGENT),
    readyWaitPointsPerMin: readFiniteNonNegative(
      w.readyWaitPointsPerMin,
      DEFAULT_PRIORITY_WEIGHTS.readyWaitPointsPerMin
    ),
    prepDelayPointsPerMin: readFiniteNonNegative(
      w.prepDelayPointsPerMin,
      DEFAULT_PRIORITY_WEIGHTS.prepDelayPointsPerMin
    ),
    prepDelayWarnMin: readFiniteNonNegative(
      w.prepDelayWarnMin,
      DEFAULT_PRIORITY_WEIGHTS.prepDelayWarnMin
    ),
    readyWaitWarnMin,
    readyWaitCritMin: rawCrit >= readyWaitWarnMin ? rawCrit : Math.max(readyWaitWarnMin, DEFAULT_PRIORITY_WEIGHTS.readyWaitCritMin),
    maxWaitCapMin: readFiniteNonNegative(
      w.maxWaitCapMin,
      DEFAULT_PRIORITY_WEIGHTS.maxWaitCapMin
    ),
  };
}

/**
 * Computes ready-wait and prep-delay minutes.
 * Prep-delay uses acceptedAt first, paidAt fallback only when acceptedAt is absent,
 * and returns 0 when both are missing (never createdAt).
 */
export function computeOrderWaitMetrics(
  order: PriorityComparableOrder,
  nowMs: number,
  weights: DispatchPriorityWeights = DEFAULT_PRIORITY_WEIGHTS
): OrderWaitMetrics {
  const readyAtMs = timestampToMillis(order.readyAt);
  const acceptedAtMs = timestampToMillis(order.acceptedAt);
  const paidAtMs = timestampToMillis(order.paidAt);

  const readyWaitMin =
    readyAtMs !== null ? Math.max(0, Math.floor((nowMs - readyAtMs) / 60000)) : 0;

  const prepStartMs = acceptedAtMs ?? paidAtMs ?? null;
  let prepElapsedMin = 0;
  let prepDelayMin = 0;

  if (prepStartMs !== null) {
    const prepEndMs = readyAtMs !== null ? readyAtMs : nowMs;
    prepElapsedMin = Math.max(0, Math.floor((prepEndMs - prepStartMs) / 60000));
    prepDelayMin = Math.max(0, prepElapsedMin - weights.prepDelayWarnMin);
  }

  const readyWaitSeverity: "normal" | "warn" | "critical" =
    readyWaitMin >= weights.readyWaitCritMin
      ? "critical"
      : readyWaitMin >= weights.readyWaitWarnMin
        ? "warn"
        : "normal";

  const prepDelaySeverity: "normal" | "warn" =
    prepStartMs !== null && prepElapsedMin >= weights.prepDelayWarnMin ? "warn" : "normal";

  return {
    readyWaitMin,
    prepElapsedMin,
    prepDelayMin,
    readyWaitSeverity,
    prepDelaySeverity,
  };
}

export function computeDispatchPriorityScore(
  order: PriorityComparableOrder,
  nowMs: number,
  weights: DispatchPriorityWeights = DEFAULT_PRIORITY_WEIGHTS
): DispatchPriorityScore {
  const tier = normalizePriorityTier(order.priorityTier);
  const metrics = computeOrderWaitMetrics(order, nowMs, weights);

  const tierScore = weights[tier];
  const readyScore =
    Math.min(metrics.readyWaitMin, weights.maxWaitCapMin) * weights.readyWaitPointsPerMin;
  const prepScore =
    Math.min(metrics.prepDelayMin, weights.maxWaitCapMin) * weights.prepDelayPointsPerMin;

  return {
    tier,
    tierScore,
    readyScore,
    prepScore,
    totalScore: tierScore + readyScore + prepScore,
    metrics,
  };
}

function compareTimestampAscNullable(aVal: unknown, bVal: unknown): number {
  const aMs = timestampToMillis(aVal);
  const bMs = timestampToMillis(bVal);
  if (aMs === null && bMs === null) return 0;
  if (aMs === null) return 1;
  if (bMs === null) return -1;
  return aMs - bMs;
}

/**
 * Pure deterministic comparator for dispatch urgency queues (ready / unassigned orders).
 * Sorts by highest priority score DESC, then deterministic tie-breakers:
 *   readyAt ASC -> createdAt ASC -> orderId ASC.
 */
export function compareDispatchPriority(
  a: PriorityComparableOrder,
  b: PriorityComparableOrder,
  weights: DispatchPriorityWeights = DEFAULT_PRIORITY_WEIGHTS,
  nowMs: number = Date.now()
): number {
  const scoreA = computeDispatchPriorityScore(a, nowMs, weights).totalScore;
  const scoreB = computeDispatchPriorityScore(b, nowMs, weights).totalScore;
  if (scoreB !== scoreA) {
    return scoreB - scoreA;
  }

  const readyCmp = compareTimestampAscNullable(a.readyAt, b.readyAt);
  if (readyCmp !== 0) {
    return readyCmp;
  }

  const createdCmp = compareTimestampAscNullable(a.createdAt, b.createdAt);
  if (createdCmp !== 0) {
    return createdCmp;
  }

  return a.id.localeCompare(b.id);
}

/**
 * Pure deterministic comparator for a rider's assigned delivery sequence.
 * Separates rider delivery sequence from general dispatch urgency:
 *   1) Active out_for_delivery orders always rank above completed/delivered orders.
 *   2) Canonical deliverFirstOrderId (from riderStates/{uid}) always ranks strictly first.
 *   3) Remaining active orders fall back to compareDispatchPriority.
 */
export function compareRiderDeliverySequence(
  a: PriorityComparableOrder,
  b: PriorityComparableOrder,
  deliverFirstOrderId: string | null | undefined,
  weights: DispatchPriorityWeights = DEFAULT_PRIORITY_WEIGHTS,
  nowMs: number = Date.now()
): number {
  const aActive = a.status === "out_for_delivery";
  const bActive = b.status === "out_for_delivery";
  if (aActive !== bActive) {
    return aActive ? -1 : 1;
  }

  if (!aActive && !bActive) {
    const aMs = timestampToMillis(a.deliveredAt ?? a.createdAt) ?? 0;
    const bMs = timestampToMillis(b.deliveredAt ?? b.createdAt) ?? 0;
    if (bMs !== aMs) return bMs - aMs;
    return a.id.localeCompare(b.id);
  }

  const aDeliverFirst = Boolean(deliverFirstOrderId && a.id === deliverFirstOrderId);
  const bDeliverFirst = Boolean(deliverFirstOrderId && b.id === deliverFirstOrderId);
  if (aDeliverFirst !== bDeliverFirst) {
    return aDeliverFirst ? -1 : 1;
  }

  return compareDispatchPriority(a, b, weights, nowMs);
}
