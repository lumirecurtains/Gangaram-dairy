import { cleanupExpiredIdempotencyKeys } from "@/lib/security/idempotencyGuard";

export interface MaintenanceCleanupResult {
  deletedIdempotencyKeys: number;
  deletedRateLimitCounters: number;
}

/**
 * Deletes rate limit counter documents older than 24 hours.
 */
export async function cleanupStaleRateLimitCounters(): Promise<number> {
  const { getAdminApp } = await import("@/lib/firebaseAdmin");
  const { getFirestore, Timestamp } = await import("firebase-admin/firestore");

  getAdminApp();
  const db = getFirestore();
  const cutoff = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);

  const stale = await db
    .collection("rateLimitCounters")
    .where("windowStart", "<", cutoff)
    .get();

  if (stale.empty) return 0;

  const batch = db.batch();
  stale.docs.forEach((doc) => {
    batch.delete(doc.ref);
  });
  await batch.commit();

  return stale.size;
}

/**
 * Purges expired idempotency keys and (unless skipped) stale rate limit counters.
 */
export async function runMaintenanceCleanup(options?: {
  skipRateLimitCleanup?: boolean;
}): Promise<MaintenanceCleanupResult> {
  const deletedIdempotencyKeys = await cleanupExpiredIdempotencyKeys();
  const deletedRateLimitCounters = options?.skipRateLimitCleanup
    ? 0
    : await cleanupStaleRateLimitCounters();

  return {
    deletedIdempotencyKeys,
    deletedRateLimitCounters,
  };
}
