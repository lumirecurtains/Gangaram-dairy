import * as crypto from "crypto";
import { FieldValue, getFirestore, type Firestore, type Transaction } from "firebase-admin/firestore";
import { createNotification, type CreateNotificationParams } from "@/lib/notify/createNotification";
import type { AuthenticatedUser } from "@/lib/api/verifyAuth";

export type DispatchEventType =
  | "ORDER_CLAIMED"
  | "ORDER_PICKED_UP"
  | "MANUAL_ASSIGNED"
  | "PRE_PICKUP_REASSIGNED"
  | "PRE_PICKUP_UNASSIGNED"
  | "HANDOFF_INITIATED"
  | "HANDOFF_CONFIRMED"
  | "HANDOFF_CANCELLED"
  | "HANDOFF_EXPIRED"
  | "ORDER_DELIVERED"
  | "ORDER_FORCE_CANCELLED"
  | "ORDER_STATUS_OVERRIDDEN"
  | "DISPATCH_GROUP_UPDATED"
  | "CAPACITY_RECONCILED"
  | "ORDER_PRIORITY_UPDATED"
  | "DELIVER_FIRST_UPDATED";

export function resolveActorRoleLabel(user: Pick<
  AuthenticatedUser,
  "isSuperAdmin" | "isHotelAdmin" | "isMerchantStaff" | "isRider"
>): string {
  if (user.isSuperAdmin) return "super_admin";
  if (user.isHotelAdmin) return "hotel_admin";
  if (user.isMerchantStaff) return "merchant_staff";
  if (user.isRider) return "rider";
  return "system";
}

/**
 * Writes an immutable dispatch event inside an open Firestore transaction.
 */
export function writeDispatchEventTx(
  tx: Transaction,
  db: Firestore,
  params: {
    eventId?: string;
    orderId: string | null;
    merchantId: string | null;
    eventType: DispatchEventType;
    actorUid: string;
    actorRole: string;
    fromRiderId?: string | null;
    toRiderId?: string | null;
    reason?: string | null;
    crossZoneOverride?: boolean;
    metadata?: Record<string, unknown> | null;
  }
): string {
  const eventId = params.eventId ?? crypto.randomUUID();
  const eventRef = db.collection("dispatchEvents").doc(eventId);
  tx.set(eventRef, {
    eventId,
    orderId: params.orderId,
    merchantId: params.merchantId,
    eventType: params.eventType,
    actorUid: params.actorUid,
    actorRole: params.actorRole,
    fromRiderId: params.fromRiderId ?? null,
    toRiderId: params.toRiderId ?? null,
    reason: params.reason ?? null,
    crossZoneOverride: Boolean(params.crossZoneOverride),
    metadata: params.metadata ?? null,
    createdAt: FieldValue.serverTimestamp(),
  });
  return eventId;
}

/**
 * Enqueues a durable notification intent inside dispatchOutbox within the same transaction.
 */
export function enqueueNotificationOutboxTx(
  tx: Transaction,
  db: Firestore,
  params: {
    eventId?: string;
    notification: CreateNotificationParams;
  }
): string {
  const eventId = params.eventId ?? crypto.randomUUID();
  const outboxRef = db.collection("dispatchOutbox").doc(eventId);
  tx.set(outboxRef, {
    eventId,
    type: "notification",
    status: "pending",
    attempts: 0,
    notificationPayload: params.notification,
    lastError: null,
    nextRetryAt: null,
    sentAt: null,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return eventId;
}

/**
 * Delivers an outbox notification strictly after transaction commit, marking the outbox record sent.
 * Never throws so committed state is preserved and failed deliveries stay pending for cron retry.
 */
export async function flushOutboxNotification(
  eventId: string,
  notification: CreateNotificationParams | null | undefined
): Promise<void> {
  if (!notification) {
    return;
  }

  try {
    await createNotification(notification);
  } catch (err) {
    try {
      const db = getFirestore();
      await db.collection("dispatchOutbox").doc(eventId).update({
        attempts: FieldValue.increment(1),
        lastError: err instanceof Error ? err.message : String(err),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch {
      // Safe fallback if outbox doc cannot be updated in unit test mocks or transient failure
    }
    return;
  }

  try {
    const db = getFirestore();
    await db.collection("dispatchOutbox").doc(eventId).update({
      status: "sent",
      attempts: FieldValue.increment(1),
      sentAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  } catch {
    // Non-fatal in minimal test mocks without top-level outbox doc updates
  }
}
