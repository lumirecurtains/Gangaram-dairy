import type { Firestore } from "firebase-admin/firestore";
import {
  resolvePriorityWeights,
} from "@/lib/dispatch/priority";
import type { DispatchPriorityWeights, RiderAvailabilityStatus } from "@/lib/firestoreSchema";
import {
  computeRiderPresenceState,
  isValidMerchantId,
  normalizeActiveOrderIds,
  resolveDispatchPresenceConfig,
  resolveEffectiveMaxActiveOrders,
  timestampToIso,
  timestampToMillis,
  type DispatchPresenceConfig,
  type MerchantRiderPresenceDTO,
  type RiderSelfPresenceDTO,
} from "@/lib/dispatch/presence";

export async function loadGlobalPriorityWeights(
  db: Firestore
): Promise<DispatchPriorityWeights> {
  const snap = await db.collection("dispatchConfig").doc("global").get();
  const raw = snap.exists ? (snap.data()?.priorityWeights as Record<string, unknown> | undefined) : null;
  return resolvePriorityWeights(raw);
}

export async function loadGlobalDispatchConfig(db: Firestore): Promise<DispatchPresenceConfig> {
  const snap = await db.collection("dispatchConfig").doc("global").get();
  return resolveDispatchPresenceConfig(
    snap.exists ? (snap.data() as Partial<DispatchPresenceConfig>) : null
  );
}

export async function loadRiderEffectiveMaxActiveOrders(
  db: Firestore,
  riderData: Record<string, unknown> | null | undefined,
  primaryMerchantId: string
): Promise<number> {
  const [globalSnap, merchantSnap] = await Promise.all([
    db.collection("dispatchConfig").doc("global").get(),
    isValidMerchantId(primaryMerchantId)
      ? db.collection("dispatchConfig").doc(primaryMerchantId).get()
      : Promise.resolve(null),
  ]);

  return resolveEffectiveMaxActiveOrders({
    riderState: riderData ?? null,
    merchantConfig: merchantSnap && merchantSnap.exists ? (merchantSnap.data() as Record<string, unknown>) : null,
    globalConfig: globalSnap.exists ? (globalSnap.data() as Record<string, unknown>) : null,
  });
}

export async function countActiveRiderDeliveries(
  db: Firestore,
  riderUid: string
): Promise<number> {
  const snap = await db
    .collection("orders")
    .where("riderId", "==", riderUid)
    .where("status", "==", "out_for_delivery")
    .get();
  return normalizeActiveOrderIds(snap.docs.map((d) => d.id)).length;
}

export async function getMerchantDispatchGroupId(
  db: Firestore,
  merchantId: string
): Promise<string | null> {
  const merchantSnap = await db.collection("merchants").doc(merchantId).get();
  if (!merchantSnap.exists) {
    return null;
  }
  const groupId = merchantSnap.data()?.dispatchGroupId;
  return typeof groupId === "string" && groupId.trim().length > 0 ? groupId : null;
}

export async function hasActiveRiderDeliveries(
  db: Firestore,
  riderUid: string
): Promise<boolean> {
  const snap = await db
    .collection("orders")
    .where("riderId", "==", riderUid)
    .where("status", "==", "out_for_delivery")
    .limit(1)
    .get();
  return !snap.empty;
}

export function normalizeAvailabilityStatus(raw: unknown): RiderAvailabilityStatus {
  return raw === "ONLINE" ? "ONLINE" : "OFFLINE";
}

export function buildSelfPresenceDTO(params: {
  riderUid: string;
  primaryMerchantId: string;
  dispatchGroupId: string | null;
  availabilityStatus: RiderAvailabilityStatus;
  lastHeartbeatAtMs: number | null;
  lastOnlineAt: unknown;
  lastOfflineAt: unknown;
  updatedAt: unknown;
  nowMs: number;
  hasActiveDeliveries: boolean;
  activeOrderCount?: number;
  effectiveMaxActiveOrders?: number;
  deliverFirstOrderId?: string | null;
  config: DispatchPresenceConfig;
}): RiderSelfPresenceDTO {
  const presenceState = computeRiderPresenceState({
    availabilityStatus: params.availabilityStatus,
    lastHeartbeatAtMs: params.lastHeartbeatAtMs,
    nowMs: params.nowMs,
    hasActiveDeliveries: params.hasActiveDeliveries,
    isReconnecting: false,
    config: params.config,
  });

  return {
    riderUid: params.riderUid,
    primaryMerchantId: params.primaryMerchantId,
    dispatchGroupId: params.dispatchGroupId,
    availabilityStatus: params.availabilityStatus,
    presenceState,
    lastHeartbeatAt:
      params.lastHeartbeatAtMs !== null ? new Date(params.lastHeartbeatAtMs).toISOString() : null,
    lastOnlineAt: timestampToIso(params.lastOnlineAt),
    lastOfflineAt: timestampToIso(params.lastOfflineAt),
    hasActiveDeliveries: params.hasActiveDeliveries,
    ...(typeof params.activeOrderCount === "number"
      ? { activeOrderCount: params.activeOrderCount }
      : {}),
    ...(typeof params.effectiveMaxActiveOrders === "number"
      ? { effectiveMaxActiveOrders: params.effectiveMaxActiveOrders }
      : {}),
    ...(params.deliverFirstOrderId !== undefined
      ? { deliverFirstOrderId: params.deliverFirstOrderId }
      : {}),
    updatedAt: timestampToIso(params.updatedAt),
  };
}

export function buildMerchantRiderPresenceDTO(params: {
  riderUid: string;
  data: Record<string, unknown>;
  nowMs: number;
  hasActiveDeliveries: boolean;
  config: DispatchPresenceConfig;
}): MerchantRiderPresenceDTO {
  const availabilityStatus = normalizeAvailabilityStatus(params.data.availabilityStatus);
  const lastHeartbeatAtMs = timestampToMillis(params.data.lastHeartbeatAt);
  const dispatchGroupId =
    typeof params.data.dispatchGroupId === "string" && params.data.dispatchGroupId.trim().length > 0
      ? params.data.dispatchGroupId
      : null;

  return {
    riderUid: params.riderUid,
    primaryMerchantId:
      typeof params.data.primaryMerchantId === "string" ? params.data.primaryMerchantId : "",
    dispatchGroupId,
    availabilityStatus,
    presenceState: computeRiderPresenceState({
      availabilityStatus,
      lastHeartbeatAtMs,
      nowMs: params.nowMs,
      hasActiveDeliveries: params.hasActiveDeliveries,
      isReconnecting: false,
      config: params.config,
    }),
    lastHeartbeatAt:
      lastHeartbeatAtMs !== null ? new Date(lastHeartbeatAtMs).toISOString() : null,
    hasActiveDeliveries: params.hasActiveDeliveries,
  };
}
