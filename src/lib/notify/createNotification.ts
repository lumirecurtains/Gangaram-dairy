// ============================================================
// CREATE NOTIFICATION — Gangaram Notifications
// Module 18 — In-app notification creation
// Writes directly to /notifications/{userId}/items/{autoId|docId}
// Admin SDK only
// ============================================================

import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";

import { getFailureScope, getResponsibleRoleForFailure } from "@/lib/business-layer/failure-mapping";

export interface CreateNotificationParams {
  userId: string;
  type: string;
  title: string;
  body: string;
  link: string;
  metadata?: Record<string, unknown>;
  /** Optional deterministic document ID for idempotent creation (ALREADY_EXISTS treated as success). */
  docId?: string;
}

export interface CreateIncidentParams {
  failureId: string;
  merchantId?: string;
  description: string;
  metadata?: Record<string, unknown>;
}

const NOTIFICATION_LIMIT = 200;
const NOTIFICATION_TTL_DAYS = 90;

function isAlreadyExistsError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; message?: unknown };
  if (rec.code === 6 || rec.code === "already-exists" || rec.code === "ALREADY_EXISTS") {
    return true;
  }
  return typeof rec.message === "string" && /already\s*exists/i.test(rec.message);
}

/**
 * Creates an in-app notification for a user and THROWS on real Firestore write failures
 * (intended for durable outbox workers so failed writes retry instead of falsely marking sent).
 * Supports optional deterministic `docId` with ALREADY_EXISTS treated as idempotent success.
 * Post-create count-trimming runs in a separate non-fatal try/catch.
 */
export async function createNotificationOrThrow(params: CreateNotificationParams): Promise<void> {
  getAdminApp();
  const db = getFirestore();
  const now = Timestamp.now();
  const itemsCol = db
    .collection("notifications")
    .doc(params.userId)
    .collection("items");

  const payload = {
    type: params.type,
    title: params.title,
    body: params.body,
    link: params.link,
    read: false,
    metadata: params.metadata ?? null,
    createdAt: now,
    ttl: new Timestamp(now.seconds + NOTIFICATION_TTL_DAYS * 86400, now.nanoseconds),
  };

  if (typeof params.docId === "string" && params.docId.trim().length > 0) {
    try {
      await itemsCol.doc(params.docId.trim()).create(payload);
    } catch (createErr) {
      if (isAlreadyExistsError(createErr)) {
        return;
      }
      throw createErr;
    }
  } else {
    await itemsCol.add(payload);
  }

  // Non-fatal post-create count trimming: a trim error must never fail an already-created notification.
  try {
    const countSnap = await itemsCol.count().get();

    if (countSnap.data().count > NOTIFICATION_LIMIT) {
      const overflow = countSnap.data().count - NOTIFICATION_LIMIT;
      const oldestQuery = await itemsCol
        .orderBy("createdAt", "asc")
        .limit(overflow)
        .get();

      const batch = db.batch();
      oldestQuery.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
  } catch (trimErr) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Non-fatal notification retention trim failure",
        userId: params.userId,
        type: params.type,
        error: trimErr instanceof Error ? trimErr.message : String(trimErr),
      })
    );
  }
}

/**
 * Creates an in-app notification for a user.
 * Fire-and-forget — never throws, logs errors to console.
 * Supports optional deterministic `docId` with ALREADY_EXISTS idempotency.
 * Uses Admin SDK to bypass Firestore rules.
 */
export async function createNotification(params: CreateNotificationParams): Promise<void> {
  try {
    await createNotificationOrThrow(params);
  } catch (err) {
    console.error(JSON.stringify({
      level: "error",
      message: `Failed to create notification of type ${params.type}`,
      userId: params.userId,
      error: err instanceof Error ? err.message : String(err)
    }));
  }
}

/**
 * Creates an operational incident record in /incidents collection.
 * Uses failure-mapping.ts to resolve scope & responsible role automatically.
 */
export async function createOperationalIncident(params: CreateIncidentParams): Promise<string | null> {
  try {
    getAdminApp();
    const db = getFirestore();
    const now = Timestamp.now();

    const failureScope = getFailureScope(params.failureId) || "PLATFORM";
    const responsibleRole = getResponsibleRoleForFailure(params.failureId) || "PLATFORM_OWNER";

    const incidentRef = await db.collection("incidents").add({
      failureId: params.failureId,
      scope: failureScope,
      responsibleRole,
      merchantId: params.merchantId ?? null,
      description: params.description,
      status: "open", // open -> acknowledged -> resolved
      metadata: params.metadata ?? null,
      createdAt: now,
      updatedAt: now,
      acknowledgedAt: null,
      resolvedAt: null,
    });

    return incidentRef.id;
  } catch (err) {
    console.error("Failed to create operational incident:", err);
    return null;
  }
}
