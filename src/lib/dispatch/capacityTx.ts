import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import {
  computeRiderPresenceState,
  isValidMerchantId,
  normalizeActiveOrderIds,
  resolveDispatchPresenceConfig,
  resolveEffectiveMaxActiveOrders,
  timestampToMillis,
  type DispatchPresenceConfig,
} from "@/lib/dispatch/presence";
import { normalizeAvailabilityStatus } from "@/lib/dispatch/presenceServer";

export class DispatchClaimError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.name = "DispatchClaimError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface RiderCapacitySnapshot {
  riderExists: boolean;
  riderData: Record<string, unknown> | null;
  presenceConfig: DispatchPresenceConfig;
  effectiveMaxActiveOrders: number;
  currentOrderIds: string[];
  wasSeeded: boolean;
}

/**
 * Checks live merchant dispatch-group or primary-shop eligibility for a rider.
 */
export function isRiderEligibleForShop(params: {
  riderData: Record<string, unknown> | null;
  riderPrimaryMerchantIdFallback?: string;
  merchantData: Record<string, unknown> | null;
  orderMerchantId: string;
}): boolean {
  const { riderData, riderPrimaryMerchantIdFallback, merchantData, orderMerchantId } = params;
  if (!isValidMerchantId(orderMerchantId)) {
    return false;
  }

  const riderPrimary =
    typeof riderData?.primaryMerchantId === "string" && isValidMerchantId(riderData.primaryMerchantId)
      ? riderData.primaryMerchantId
      : isValidMerchantId(riderPrimaryMerchantIdFallback)
        ? riderPrimaryMerchantIdFallback
        : null;

  if (riderPrimary === orderMerchantId) {
    return true;
  }

  const shopGroup =
    typeof merchantData?.dispatchGroupId === "string" && merchantData.dispatchGroupId.trim().length > 0
      ? merchantData.dispatchGroupId.trim()
      : null;
  const riderGroup =
    typeof riderData?.dispatchGroupId === "string" && riderData.dispatchGroupId.trim().length > 0
      ? riderData.dispatchGroupId.trim()
      : null;

  return shopGroup !== null && riderGroup !== null && shopGroup === riderGroup;
}

/**
 * Reads rider state, capacity configs, and seeds pre-existing active out_for_delivery orders
 * (both direct riderId assignments and PENDING inbound handoffs) during the transaction read phase.
 */
export async function readRiderCapacitySnapshotTx(
  tx: Transaction,
  db: Firestore,
  riderUid: string,
  fallbackMerchantId?: string
): Promise<RiderCapacitySnapshot> {
  const riderRef = db.collection("riderStates").doc(riderUid);
  const globalCfgRef = db.collection("dispatchConfig").doc("global");

  const [riderSnap, globalCfgSnap] = await Promise.all([
    tx.get(riderRef),
    tx.get(globalCfgRef),
  ]);

  const riderExists = riderSnap.exists;
  const riderData = riderExists ? ((riderSnap.data() as Record<string, unknown>) ?? {}) : null;

  const primaryMerchantCandidate =
    typeof riderData?.primaryMerchantId === "string" && isValidMerchantId(riderData.primaryMerchantId)
      ? riderData.primaryMerchantId
      : isValidMerchantId(fallbackMerchantId)
        ? fallbackMerchantId
        : null;

  const merchantCfgSnap = primaryMerchantCandidate
    ? await tx.get(db.collection("dispatchConfig").doc(primaryMerchantCandidate))
    : null;

  const globalCfgData = globalCfgSnap.exists
    ? (globalCfgSnap.data() as Record<string, unknown>)
    : null;
  const merchantCfgData =
    merchantCfgSnap && merchantCfgSnap.exists
      ? (merchantCfgSnap.data() as Record<string, unknown>)
      : null;

  const presenceConfig = resolveDispatchPresenceConfig(
    globalCfgData as Partial<DispatchPresenceConfig> | null
  );
  const effectiveMaxActiveOrders = resolveEffectiveMaxActiveOrders({
    riderState: riderData,
    merchantConfig: merchantCfgData,
    globalConfig: globalCfgData,
  });

  if (riderData && Array.isArray(riderData.activeOrderIds)) {
    return {
      riderExists,
      riderData,
      presenceConfig,
      effectiveMaxActiveOrders,
      currentOrderIds: normalizeActiveOrderIds(riderData.activeOrderIds),
      wasSeeded: false,
    };
  }

  // Seed active orders from authoritative orders collection for uninitialized or Batch 1 riderStates docs.
  const directActiveSnap = await tx.get(
    db
      .collection("orders")
      .where("riderId", "==", riderUid)
      .where("status", "==", "out_for_delivery")
  );
  const inboundHandoffSnap = await tx.get(
    db
      .collection("orders")
      .where("status", "==", "out_for_delivery")
      .where("handoff.status", "==", "PENDING")
      .where("handoff.toRiderId", "==", riderUid)
  );

  const seededIds = normalizeActiveOrderIds([
    ...directActiveSnap.docs.map((d) => d.id),
    ...inboundHandoffSnap.docs.map((d) => d.id),
  ]);

  return {
    riderExists,
    riderData,
    presenceConfig,
    effectiveMaxActiveOrders,
    currentOrderIds: seededIds,
    wasSeeded: true,
  };
}

/**
 * Reads two distinct riders' capacity snapshots in lexicographical UID order to prevent read-order drift.
 */
export async function readTwoRidersCapacitySortedTx(
  tx: Transaction,
  db: Firestore,
  riderUidA: string,
  riderUidB: string,
  fallbackMerchantA?: string,
  fallbackMerchantB?: string
): Promise<{ first: RiderCapacitySnapshot; second: RiderCapacitySnapshot }> {
  if (riderUidA === riderUidB) {
    const snap = await readRiderCapacitySnapshotTx(tx, db, riderUidA, fallbackMerchantA);
    return { first: snap, second: snap };
  }

  const aFirst = riderUidA.localeCompare(riderUidB) < 0;
  const [firstUid, firstFallback, secondUid, secondFallback] = aFirst
    ? [riderUidA, fallbackMerchantA, riderUidB, fallbackMerchantB]
    : [riderUidB, fallbackMerchantB, riderUidA, fallbackMerchantA];

  const firstSnap = await readRiderCapacitySnapshotTx(tx, db, firstUid, firstFallback);
  const secondSnap = await readRiderCapacitySnapshotTx(tx, db, secondUid, secondFallback);

  return aFirst
    ? { first: firstSnap, second: secondSnap }
    : { first: secondSnap, second: firstSnap };
}

/**
 * Enforces Batch 1 presence freshness and Batch 2 global capacity limit in memory before writes.
 */
export function assertRiderEligibleForClaim(params: {
  snapshot: RiderCapacitySnapshot;
  orderId: string;
  nowMs: number;
}): void {
  const { snapshot, orderId, nowMs } = params;

  if (!snapshot.riderExists || !snapshot.riderData) {
    throw new DispatchClaimError(
      "RIDER_OFFLINE",
      "You must be Online before claiming orders.",
      409
    );
  }

  const availabilityStatus = normalizeAvailabilityStatus(snapshot.riderData.availabilityStatus);
  const lastHeartbeatAtMs = timestampToMillis(snapshot.riderData.lastHeartbeatAt);
  const presenceState = computeRiderPresenceState({
    availabilityStatus,
    lastHeartbeatAtMs,
    nowMs,
    hasActiveDeliveries: snapshot.currentOrderIds.length > 0,
    isReconnecting: false,
    config: snapshot.presenceConfig,
  });

  if (presenceState === "STALE") {
    throw new DispatchClaimError(
      "RIDER_STALE",
      "Rider signal is stale. Wait for connection recovery before taking new orders.",
      409
    );
  }

  if (presenceState !== "ONLINE") {
    throw new DispatchClaimError(
      "RIDER_OFFLINE",
      "Offline riders cannot accept or be assigned new orders.",
      409
    );
  }

  const alreadyHoldingOrder = snapshot.currentOrderIds.includes(orderId);
  if (!alreadyHoldingOrder && snapshot.currentOrderIds.length >= snapshot.effectiveMaxActiveOrders) {
    throw new DispatchClaimError(
      "CAPACITY_REACHED",
      `Maximum active delivery capacity reached (${snapshot.currentOrderIds.length}/${snapshot.effectiveMaxActiveOrders}). Complete an active delivery first.`,
      409
    );
  }
}

/**
 * Reserves an active order slot on riderStates/{riderUid} atomically inside the transaction.
 */
export function writeReservedRiderSlotTx(
  tx: Transaction,
  db: Firestore,
  params: {
    riderUid: string;
    currentOrderIds: string[];
    orderId: string;
    wasSeeded: boolean;
    actorUid: string;
  }
): { activeOrderIds: string[]; activeOrderCount: number } {
  const nextIds = params.currentOrderIds.includes(params.orderId)
    ? [...params.currentOrderIds]
    : [...params.currentOrderIds, params.orderId];

  const riderRef = db.collection("riderStates").doc(params.riderUid);
  tx.set(
    riderRef,
    {
      activeOrderIds: nextIds,
      activeOrderCount: nextIds.length,
      ...(params.wasSeeded ? { capacitySeededAt: FieldValue.serverTimestamp() } : {}),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: params.actorUid,
    },
    { merge: true }
  );

  return {
    activeOrderIds: nextIds,
    activeOrderCount: nextIds.length,
  };
}

/**
 * Releases an active order slot from riderStates/{riderUid} atomically inside the transaction
 * when an out_for_delivery order exits active delivery state or transfers custody.
 */
export function writeReleasedRiderSlotTx(
  tx: Transaction,
  db: Firestore,
  params: {
    riderUid: string;
    riderExists: boolean;
    currentOrderIds: string[];
    orderId: string;
    wasSeeded: boolean;
    actorUid: string;
    currentDeliverFirstOrderId?: unknown;
  }
): { activeOrderIds: string[]; activeOrderCount: number } | null {
  if (!params.riderExists) {
    return null;
  }

  const nextIds = params.currentOrderIds.filter((id) => id !== params.orderId);
  const riderRef = db.collection("riderStates").doc(params.riderUid);

  tx.set(
    riderRef,
    {
      activeOrderIds: nextIds,
      activeOrderCount: nextIds.length,
      ...(params.currentDeliverFirstOrderId === params.orderId
        ? { deliverFirstOrderId: null }
        : {}),
      ...(params.wasSeeded ? { capacitySeededAt: FieldValue.serverTimestamp() } : {}),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: params.actorUid,
    },
    { merge: true }
  );

  return {
    activeOrderIds: nextIds,
    activeOrderCount: nextIds.length,
  };
}
