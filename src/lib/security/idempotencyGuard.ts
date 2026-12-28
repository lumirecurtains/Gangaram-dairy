// ============================================================
// IDEMPOTENCY GUARD — Gangaram Security Layer
// Module 9 — Checks and stores idempotency keys
// Prevents duplicate processing of the same request
// ============================================================

import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";

export interface IdempotencyRecord {
  key: string;
  uid: string;
  result: unknown | null;
  status: "processing" | "completed";
  operation?: string;
  fingerprint?: string;
  createdAt: FirebaseFirestore.Timestamp;
  ttl: FirebaseFirestore.Timestamp;
}

const IDEMPOTENCY_TTL_HOURS = 24;

/**
 * Atomically attempts to claim an idempotency key for a specific user.
 *
 * Returns:
 *  - isDuplicate: true if key exists.
 *  - existingResult: The result payload if it was completed, or null if it's still 'processing'.
 *  - isProcessing: true if another thread is currently working on this key.
 */
export async function claimIdempotencyKey(
  key: string,
  uid: string,
  binding?: { operation: string; fingerprint: string }
): Promise<{ isDuplicate: boolean; existingResult: unknown | null; isProcessing: boolean }> {
  if (!key) {
    return { isDuplicate: false, existingResult: null, isProcessing: false };
  }

  getAdminApp();
  const db = getFirestore();
  const keyRef = db.collection("idempotencyKeys").doc(`${uid}_${key}`);
  const now = Timestamp.now();
  const ttlMs = IDEMPOTENCY_TTL_HOURS * 60 * 60 * 1000;

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(keyRef);

      if (snap.exists) {
        const data = snap.data() as IdempotencyRecord;
        if (binding && (data.operation !== binding.operation || data.fingerprint !== binding.fingerprint)) {
          return { isDuplicate: true, existingResult: { __idempotencyConflict: true }, isProcessing: false };
        }
        return { 
          isDuplicate: true, 
          existingResult: data.status === "completed" ? data.result : null,
          isProcessing: data.status === "processing"
        };
      }

      // Claim the key
      tx.set(keyRef, {
        key,
        uid,
        result: null,
        status: "processing",
        ...(binding ? { operation: binding.operation, fingerprint: binding.fingerprint } : {}),
        createdAt: now,
        ttl: Timestamp.fromMillis(now.toMillis() + ttlMs),
      });

      return { isDuplicate: false, existingResult: null, isProcessing: false };
    });

    return result;
  } catch (err) {
    console.error("Idempotency claim failed:", err);
    // Fail closed for financial transactions
    return { isDuplicate: true, existingResult: null, isProcessing: true };
  }
}

/**
 * Stores the final result of a successfully processed request.
 */
export async function storeIdempotencyResult(
  key: string,
  uid: string,
  result: unknown
): Promise<void> {
  if (!key) return;

  getAdminApp();
  const db = getFirestore();
  
  await db.collection("idempotencyKeys").doc(`${uid}_${key}`).update({
    result,
    status: "completed",
    updatedAt: Timestamp.now()
  });
}
export interface BoundedCleanupBatchResult {
  deleted: number;
  hasMore: boolean;
}

/**
 * Deletes one bounded, ordered batch (<= 400 docs) of expired idempotency keys.
 * Uses limit(batchSize + 1) to report accurate resumable hasMore state (TWP-004).
 */
export async function cleanupExpiredIdempotencyKeys(options?: {
  db?: Firestore;
  nowMs?: number;
  batchSize?: number;
}): Promise<BoundedCleanupBatchResult> {
  let db = options?.db;
  if (!db) {
    getAdminApp();
    db = getFirestore();
  }

  const batchSize = Math.max(1, Math.min(400, options?.batchSize ?? 400));
  const nowTs = Timestamp.fromMillis(options?.nowMs ?? Date.now());

  const expired = await db
    .collection("idempotencyKeys")
    .where("ttl", "<", nowTs)
    .orderBy("ttl", "asc")
    .limit(batchSize + 1)
    .get();

  if (expired.empty || expired.docs.length === 0) {
    return { deleted: 0, hasMore: false };
  }

  const hasMore = expired.docs.length > batchSize;
  const pageDocs = expired.docs.slice(0, batchSize);

  const batch = db.batch();
  for (const doc of pageDocs) {
    batch.delete(doc.ref);
  }
  await batch.commit();

  return { deleted: pageDocs.length, hasMore };
}
