import {
  collection,
  query,
  where,
  onSnapshot,
  Timestamp,
} from "firebase/firestore";
import { getFirebaseFirestore } from "../firebase";
import { Order, OrderStatus } from "../firestoreSchema";
import { KITCHEN_CONFIG } from "../config/constants";

export class KitchenApiError extends Error {
  readonly httpStatus: number;
  readonly code?: string;

  constructor(message: string, httpStatus: number, code?: string) {
    super(message);
    this.name = "KitchenApiError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export interface TransitionOrderStatusResult {
  status: "updated" | "noop";
  orderId: string;
  currentStatus: OrderStatus;
}

export interface ChefOwnershipResult {
  success: boolean;
  status: "updated" | "noop";
  orderId: string;
  assignedChefId: string | null;
  assignedChefName: string | null;
}

export interface OrderCustomerContact {
  orderId: string;
  customerName: string | null;
  customerPhone: string | null;
}

export function subscribeToActiveOrders(
  merchantId: string,
  callback: (orders: (Order & { id: string })[], isOffline: boolean) => void,
  onError?: (err: Error) => void
) {
  const db = getFirebaseFirestore();

  const nowMs = Date.now();
  const cutoff = nowMs - KITCHEN_CONFIG.ACTIVE_ORDER_WINDOW_HOURS * 60 * 60 * 1000;
  const cutoffTimestamp = Timestamp.fromMillis(cutoff);

  // Scalability: Query time bounds directly on Firestore using composite index
  const q = query(
    collection(db, "orders"),
    where("merchantId", "==", merchantId),
    where("status", "in", ["paid", "preparing", "ready"]),
    where("createdAt", ">=", cutoffTimestamp)
  );

  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snapshot) => {
      const isOffline = snapshot.metadata.fromCache;

      const orders = snapshot.docs
        .map((d) => ({ id: d.id, ...(d.data() as Order) }))
        .sort((a, b) => {
          const timeA = (a.createdAt as { seconds?: number })?.seconds || 0;
          const timeB = (b.createdAt as { seconds?: number })?.seconds || 0;
          return timeA - timeB;
        });

      callback(orders, isOffline);
    },
    (err) => {
      console.error("Failed to subscribe to active kitchen orders:", err);
      onError?.(err instanceof Error ? err : new Error("Failed to load kitchen orders"));
    }
  );
}

/**
 * Transitions a kitchen order status exclusively through the authoritative server API.
 * Direct Client SDK status mutations are intentionally eliminated (KIT-001).
 */
export async function transitionOrderStatus(params: {
  orderId: string;
  expectedCurrentStatus: OrderStatus;
  newStatus: OrderStatus;
  idToken: string;
  idempotencyKey: string;
  fetchImpl?: typeof fetch;
}): Promise<TransitionOrderStatusResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const res = await fetchFn(`/api/v1/orders/${params.orderId}/status`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.idToken}`,
      "Idempotency-Key": params.idempotencyKey,
    },
    body: JSON.stringify({
      newStatus: params.newStatus,
      expectedCurrentStatus: params.expectedCurrentStatus,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new KitchenApiError(
      typeof data.error === "string" ? data.error : "Failed to update order status",
      res.status,
      typeof data.code === "string" ? data.code : undefined
    );
  }

  return {
    status: data.status === "noop" ? "noop" : "updated",
    orderId: typeof data.orderId === "string" ? data.orderId : params.orderId,
    currentStatus: (typeof data.currentStatus === "string"
      ? data.currentStatus
      : params.newStatus) as OrderStatus,
  };
}

/**
 * Performs an atomic chef ownership action (CLAIM, RELEASE, TAKEOVER) via server API.
 */
export async function updateChefOwnership(params: {
  orderId: string;
  action: "CLAIM" | "RELEASE" | "TAKEOVER";
  idToken: string;
  reason?: string;
  targetChefId?: string;
  fetchImpl?: typeof fetch;
}): Promise<ChefOwnershipResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const res = await fetchFn(`/api/v1/orders/${params.orderId}/chef`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      action: params.action,
      ...(params.reason ? { reason: params.reason } : {}),
      ...(params.targetChefId ? { targetChefId: params.targetChefId } : {}),
    }),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new KitchenApiError(
      typeof data.error === "string" ? data.error : "Failed to update chef ownership",
      res.status,
      typeof data.code === "string" ? data.code : undefined
    );
  }

  return {
    success: Boolean(data.success),
    status: data.status === "noop" ? "noop" : "updated",
    orderId: typeof data.orderId === "string" ? data.orderId : params.orderId,
    assignedChefId: typeof data.assignedChefId === "string" ? data.assignedChefId : null,
    assignedChefName: typeof data.assignedChefName === "string" ? data.assignedChefName : null,
  };
}

/**
 * Fetches server-authorized customer contact details for a single order on demand.
 */
export async function fetchOrderCustomerContact(params: {
  orderId: string;
  idToken: string;
  fetchImpl?: typeof fetch;
}): Promise<OrderCustomerContact> {
  const fetchFn = params.fetchImpl ?? fetch;
  const res = await fetchFn(`/api/v1/orders/${params.orderId}/customer-contact`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${params.idToken}`,
    },
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new KitchenApiError(
      typeof data.error === "string" ? data.error : "Failed to load customer contact",
      res.status,
      typeof data.code === "string" ? data.code : undefined
    );
  }

  return {
    orderId: typeof data.orderId === "string" ? data.orderId : params.orderId,
    customerName: typeof data.customerName === "string" ? data.customerName : null,
    customerPhone: typeof data.customerPhone === "string" ? data.customerPhone : null,
  };
}
