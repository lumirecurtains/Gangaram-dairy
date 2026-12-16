import {
  collection,
  onSnapshot,
  query,
  where,
  type Timestamp,
} from "firebase/firestore";
import { getFirebaseAuth, getFirebaseFirestore } from "@/lib/firebase";
import type { Order, OrderCustodyState } from "@/lib/firestoreSchema";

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

export interface InboundHandoffOrder extends Order {
  id: string;
}

export class DispatchApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "DispatchApiError";
    this.status = status;
    this.code = code;
  }
}

export function createIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function getBearerToken(): Promise<string> {
  const auth = getFirebaseAuth();
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new DispatchApiError("Authentication required", 401, "UNAUTHENTICATED");
  }
  return currentUser.getIdToken();
}

async function callDispatchApi<T>(
  path: string,
  options: {
    method?: "GET" | "POST";
    body?: Record<string, unknown>;
    idempotencyKey?: string;
  } = {}
): Promise<T> {
  const token = await getBearerToken();
  const method = options.method ?? "POST";
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }

  const response = await fetch(path, {
    method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new DispatchApiError(
      typeof payload?.error === "string" ? payload.error : "Dispatch request failed",
      response.status,
      typeof payload?.code === "string" ? payload.code : undefined
    );
  }
  return payload as T;
}

function toSortMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (typeof (value as Timestamp)?.toMillis === "function") {
    return (value as Timestamp).toMillis();
  }
  return 0;
}

/**
 * Subscribes to out_for_delivery orders with a PENDING physical handoff addressed to riderId.
 * Uses equality-only query matching the orders composite index (no orderBy required).
 */
export function subscribeToInboundHandoffs(
  riderId: string,
  callback: (orders: InboundHandoffOrder[]) => void,
  onError?: (err: Error) => void
) {
  const db = getFirebaseFirestore();
  const q = query(
    collection(db, "orders"),
    where("status", "==", "out_for_delivery"),
    where("handoff.status", "==", "PENDING"),
    where("handoff.toRiderId", "==", riderId)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const orders: InboundHandoffOrder[] = snapshot.docs.map((doc) => ({
        id: doc.id,
        ...(doc.data() as Order),
      }));
      orders.sort((a, b) => toSortMillis(b.createdAt) - toSortMillis(a.createdAt));
      callback(orders);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function confirmPickupViaApi(orderId: string): Promise<{
  success: boolean;
  status: "updated" | "noop";
  orderId: string;
  custodyState: OrderCustodyState;
}> {
  return callDispatchApi(`/api/v1/orders/${encodeURIComponent(orderId)}/pickup`, {
    method: "POST",
  });
}

export async function fetchDispatchRidersViaApi(
  merchantId: string,
  includeAll = false
): Promise<{
  riders: SanitizedDispatchRiderDTO[];
  merchantId: string;
  merchantGroupId: string | null;
}> {
  const params = new URLSearchParams({ merchantId });
  if (includeAll) params.set("includeAll", "true");
  return callDispatchApi(`/api/v1/dispatch/riders?${params.toString()}`, {
    method: "GET",
  });
}

export async function assignDispatchViaApi(params: {
  orderId: string;
  riderUid: string;
  reason?: string;
  crossZoneOverride?: boolean;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  return callDispatchApi("/api/v1/dispatch/assign", {
    method: "POST",
    idempotencyKey: params.idempotencyKey ?? createIdempotencyKey("assign"),
    body: {
      orderId: params.orderId,
      riderUid: params.riderUid,
      reason: params.reason,
      crossZoneOverride: params.crossZoneOverride === true,
    },
  });
}

export async function reassignDispatchViaApi(params: {
  orderId: string;
  toRiderUid: string;
  reason: string;
  crossZoneOverride?: boolean;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  return callDispatchApi("/api/v1/dispatch/reassign", {
    method: "POST",
    idempotencyKey: params.idempotencyKey ?? createIdempotencyKey("reassign"),
    body: {
      orderId: params.orderId,
      toRiderUid: params.toRiderUid,
      reason: params.reason,
      crossZoneOverride: params.crossZoneOverride === true,
    },
  });
}

export async function unassignDispatchViaApi(params: {
  orderId: string;
  reason: string;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  return callDispatchApi("/api/v1/dispatch/unassign", {
    method: "POST",
    idempotencyKey: params.idempotencyKey ?? createIdempotencyKey("unassign"),
    body: {
      orderId: params.orderId,
      reason: params.reason,
    },
  });
}

export async function initiateHandoffViaApi(params: {
  orderId: string;
  toRiderUid: string;
  reason: string;
  crossZoneOverride?: boolean;
  idempotencyKey?: string;
}): Promise<{
  success: boolean;
  status: string;
  orderId: string;
  fromRiderId: string;
  toRiderId: string;
  handoffCode?: string;
  expiresAt?: string;
}> {
  return callDispatchApi("/api/v1/dispatch/handoff/initiate", {
    method: "POST",
    idempotencyKey: params.idempotencyKey ?? createIdempotencyKey("handoff_init"),
    body: {
      orderId: params.orderId,
      toRiderUid: params.toRiderUid,
      reason: params.reason,
      crossZoneOverride: params.crossZoneOverride === true,
    },
  });
}

export async function confirmHandoffViaApi(params: {
  orderId: string;
  handoffCode?: string;
  custodyVerifiedReason?: string;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  return callDispatchApi("/api/v1/dispatch/handoff/confirm", {
    method: "POST",
    idempotencyKey: params.idempotencyKey ?? createIdempotencyKey("handoff_confirm"),
    body: {
      orderId: params.orderId,
      ...(params.handoffCode ? { handoffCode: params.handoffCode } : {}),
      ...(params.custodyVerifiedReason
        ? { custodyVerifiedReason: params.custodyVerifiedReason }
        : {}),
    },
  });
}

export async function cancelHandoffViaApi(params: {
  orderId: string;
  reason?: string;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  return callDispatchApi("/api/v1/dispatch/handoff/cancel", {
    method: "POST",
    idempotencyKey: params.idempotencyKey ?? createIdempotencyKey("handoff_cancel"),
    body: {
      orderId: params.orderId,
      ...(params.reason ? { reason: params.reason } : {}),
    },
  });
}

export async function fetchDispatchGroupsViaApi(): Promise<{
  success: boolean;
  groups: Array<{ id: string; name?: string; merchantIds?: string[] }>;
  merchants: Array<{
    merchantId: string;
    dispatchGroupId: string | null;
    onboardingStatus: string | null;
  }>;
}> {
  return callDispatchApi("/api/v1/admin/dispatch-groups", { method: "GET" });
}

export async function updateDispatchGroupViaApi(params: {
  merchantId: string;
  dispatchGroupId: string | null;
  groupName?: string;
}): Promise<{
  success: boolean;
  merchantId: string;
  dispatchGroupId: string | null;
  refreshedReadyOrders: number;
}> {
  return callDispatchApi("/api/v1/admin/dispatch-groups", {
    method: "POST",
    body: {
      merchantId: params.merchantId,
      dispatchGroupId: params.dispatchGroupId,
      ...(params.groupName ? { groupName: params.groupName } : {}),
    },
  });
}

export async function reconcileCapacityViaApi(riderUid?: string): Promise<{
  success: boolean;
  scannedCount: number;
  repairedCount: number;
  repairedRiderUids: string[];
}> {
  return callDispatchApi("/api/v1/admin/dispatch/reconcile-capacity", {
    method: "POST",
    body: riderUid ? { riderUid } : {},
  });
}

export async function updateOrderPriorityViaApi(params: {
  orderId: string;
  priorityTier?: "NORMAL" | "HIGH" | "URGENT";
  deliverFirst?: boolean;
  reason: string;
  idempotencyKey?: string;
}): Promise<{
  success: boolean;
  status: string;
  orderId: string;
  priorityTier: "NORMAL" | "HIGH" | "URGENT";
  riderId?: string | null;
  deliverFirstOrderId?: string | null;
}> {
  return callDispatchApi("/api/v1/dispatch/priority", {
    method: "POST",
    idempotencyKey: params.idempotencyKey ?? createIdempotencyKey("priority"),
    body: {
      orderId: params.orderId,
      ...(params.priorityTier !== undefined ? { priorityTier: params.priorityTier } : {}),
      ...(params.deliverFirst !== undefined ? { deliverFirst: params.deliverFirst } : {}),
      reason: params.reason,
    },
  });
}
