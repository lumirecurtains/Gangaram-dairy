import {
  collection,
  query,
  where,
  onSnapshot,
  Timestamp
} from "firebase/firestore";
import { getFirebaseFirestore } from "../firebase";
import { Order } from "../firestoreSchema";

export interface ClaimOrderApiResult {
  status: "updated" | "noop";
  orderId: string;
  riderId: string;
  currentStatus: string;
  activeOrderCount?: number;
  effectiveMaxActiveOrders?: number;
}

export class ClaimOrderApiError extends Error {
  readonly httpStatus: number;
  readonly code?: string;

  constructor(message: string, httpStatus: number, code?: string) {
    super(message);
    this.name = "ClaimOrderApiError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export function subscribeToAvailableJobs(
  merchantId: string,
  callback: (orders: (Order & { id: string })[], isOffline: boolean) => void
) {
  const db = getFirebaseFirestore();

  const nowMs = Date.now();
  const cutoff = nowMs - 24 * 60 * 60 * 1000;
  const cutoffTimestamp = Timestamp.fromMillis(cutoff);

  const q = query(
    collection(db, "orders"),
    where("merchantId", "==", merchantId),
    where("status", "==", "ready"),
    where("riderId", "==", null),
    where("createdAt", ">=", cutoffTimestamp)
  );

  return onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
    const isOffline = snapshot.metadata.fromCache;

    const orders = snapshot.docs
      .map((d) => ({ id: d.id, ...(d.data() as Order) }))
      .sort((a, b) => {
        const timeA = (a.createdAt as any).seconds || 0;
        const timeB = (b.createdAt as any).seconds || 0;
        return timeA - timeB; // Oldest first
      });

    callback(orders, isOffline);
  });
}

export function subscribeToMyDeliveries(
  riderId: string,
  callback: (orders: (Order & { id: string })[], isOffline: boolean) => void
) {
  const db = getFirebaseFirestore();

  const nowMs = Date.now();
  const cutoff = nowMs - 12 * 60 * 60 * 1000;
  const cutoffTimestamp = Timestamp.fromMillis(cutoff);

  const q = query(
    collection(db, "orders"),
    where("riderId", "==", riderId),
    where("status", "in", ["out_for_delivery", "delivered"]),
    where("createdAt", ">=", cutoffTimestamp)
  );

  return onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
    const isOffline = snapshot.metadata.fromCache;

    const orders = snapshot.docs
      .map((d) => ({ id: d.id, ...(d.data() as Order) }))
      .sort((a, b) => {
        const timeA = (a.createdAt as any).seconds || 0;
        const timeB = (b.createdAt as any).seconds || 0;
        return timeB - timeA; // Newest first
      });

    callback(orders, isOffline);
  });
}

/**
 * Claims a ready order via the authoritative server-side atomic claim API.
 */
export async function claimOrderViaApi(params: {
  orderId: string;
  idToken: string;
  idempotencyKey: string;
  fetchImpl?: typeof fetch;
}): Promise<ClaimOrderApiResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const res = await fetchFn(`/api/v1/orders/${params.orderId}/delivery`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.idToken}`,
      "Idempotency-Key": params.idempotencyKey,
    },
    body: JSON.stringify({ action: "ACCEPT_JOB" }),
  });

  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new ClaimOrderApiError(
      typeof data.error === "string" ? data.error : "Failed to accept job",
      res.status,
      typeof data.code === "string" ? data.code : undefined
    );
  }

  return {
    status: data.status === "noop" ? "noop" : "updated",
    orderId: typeof data.orderId === "string" ? data.orderId : params.orderId,
    riderId: typeof data.riderId === "string" ? data.riderId : "",
    currentStatus: typeof data.currentStatus === "string" ? data.currentStatus : "out_for_delivery",
    activeOrderCount: typeof data.activeOrderCount === "number" ? data.activeOrderCount : undefined,
    effectiveMaxActiveOrders:
      typeof data.effectiveMaxActiveOrders === "number" ? data.effectiveMaxActiveOrders : undefined,
  };
}

export {
  DispatchApiError,
  subscribeToInboundHandoffs,
  confirmPickupViaApi,
  confirmHandoffViaApi,
  cancelHandoffViaApi,
  type InboundHandoffOrder,
} from "./dispatchClient";
