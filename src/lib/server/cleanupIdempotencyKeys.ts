// ============================================================
// BOUNDED RESUMABLE LIFECYCLE CLEANUP ENGINE
// TWP-004, AUD-02, AUD-05, AUD-08, AUD-10
// Strictly purges:
//   1. Expired idempotencyKeys (ttl < now)
//   2. Stale rateLimitCounters (fair 5+5 split: windowStart < 24h ago & legacy ttlAt < now)
//   3. Expired togetherRooms (expiresAt < now)
//   4. Expired orders/{orderId}/private/partnerShare (docType === "partnerShare", ttlAt < now)
//      with exact 4-segment path validation & non-starving durable cursor.
// Native Firestore TTL MUST NEVER be configured on private.ttlAt (AUD-02).
// ============================================================

import * as crypto from "crypto";
import {
  FieldPath,
  getFirestore,
  Timestamp,
  type DocumentReference,
  type Firestore,
} from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { cleanupExpiredIdempotencyKeys } from "@/lib/security/idempotencyGuard";
import { upsertAlertLockAndIncidentTx } from "@/lib/dispatch/alerts";

export const CLEANUP_BATCH_SIZE = 400;
export const MAX_BATCHES_PER_PASS = 10;
export const MAX_PASSES_PER_INVOCATION = 3;
export const MAX_CLEANUP_DURATION_MS = 20_000;
export const CLEANUP_LEASE_TTL_MS = 5 * 60 * 1000;
export const CLEANUP_CURSOR_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const CLEANUP_BACKLOG_ALERT_DEDUP_KEY = "platform:maintenance_cleanup_backlog";
export const CLEANUP_STATE_DOC_PATH = "systemMeta/maintenanceCleanupState";

export interface PartnerShareCursor {
  ttlAtMillis: number;
  docPath: string;
  updatedAtMs: number;
}

export type MaintenanceCleanupStatus =
  | "ok"
  | "incomplete_backlog"
  | "partial_failure"
  | "skipped_concurrent_run"
  | "failed";

export interface MaintenanceCleanupResult {
  status: MaintenanceCleanupStatus;
  code?: "CLEANUP_ALREADY_RUNNING";
  fatalError?: boolean;
  error?: string;
  deletedIdempotencyKeys: number;
  deletedRateLimitCounters: number;
  deletedTogetherRooms: number;
  deletedPartnerShares: number;
  skippedUnsafePathCount: number;
  passesExecuted: number;
  hasMore: boolean;
  consecutiveHasMoreRuns: number;
  partnerShareStatus: "ok" | "incomplete_backlog" | "skipped_missing_index" | "failed";
  warnings: string[];
}

export interface MaintenanceCleanupOptions {
  skipRateLimitCleanup?: boolean;
  db?: Firestore;
  nowMs?: number;
  batchSize?: number;
  maxBatchesPerPass?: number;
  maxPasses?: number;
  maxDurationMs?: number;
}

interface DocRefPathShape {
  id: string;
  path: string;
  parent?: {
    id: string;
    parent?: {
      id: string;
      parent?: {
        id: string;
        parent?: unknown | null;
      } | null;
    } | null;
  } | null;
}

/**
 * Exact 4-segment path validator for `orders/{orderId}/private/partnerShare` (AUD-05).
 * Rejects `merchants/...`, `users/...`, nested `tenants/.../orders/...`, or any doc id !== "partnerShare".
 */
export function isValidOrderPartnerSharePath(docRef: DocRefPathShape | null | undefined): boolean {
  if (!docRef || typeof docRef.id !== "string" || typeof docRef.path !== "string") {
    return false;
  }
  if (docRef.id !== "partnerShare") return false;

  const privateCol = docRef.parent;
  if (!privateCol || privateCol.id !== "private") return false;

  const orderDocRef = privateCol.parent ?? null;
  if (!orderDocRef || typeof orderDocRef.id !== "string" || !orderDocRef.id) return false;

  const ordersCol = orderDocRef.parent ?? null;
  if (!ordersCol || ordersCol.id !== "orders") return false;

  if (ordersCol.parent !== null && ordersCol.parent !== undefined) return false;

  return docRef.path === `orders/${orderDocRef.id}/private/partnerShare`;
}

function timestampToMillis(ts: unknown): number | null {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (ts instanceof Date) {
    const ms = ts.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts === "object") {
    const rec = ts as {
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
      nanoseconds?: number;
      _nanoseconds?: number;
    };
    if (typeof rec.toMillis === "function") {
      const ms = rec.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof rec.seconds === "number" && Number.isFinite(rec.seconds)) {
      const nanos = typeof rec.nanoseconds === "number" ? rec.nanoseconds : 0;
      return rec.seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
    if (typeof rec._seconds === "number" && Number.isFinite(rec._seconds)) {
      const nanos = typeof rec._nanoseconds === "number" ? rec._nanoseconds : 0;
      return rec._seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  return null;
}

function isMissingIndexError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; message?: unknown };
  if (rec.code === 9 || rec.code === "FAILED_PRECONDITION" || rec.code === "failed-precondition") {
    return true;
  }
  const msg = typeof rec.message === "string" ? rec.message : "";
  return /FAILED_PRECONDITION|requires an index/i.test(msg);
}

function validatePartnerShareCursor(
  raw: unknown,
  nowMs: number
): { valid: true; cursor: PartnerShareCursor } | { valid: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, reason: "malformed_object" };
  }
  const rec = raw as Record<string, unknown>;
  const ttlAtMillis = rec.ttlAtMillis;
  const docPath = rec.docPath;
  const updatedAtMs = rec.updatedAtMs;

  if (typeof ttlAtMillis !== "number" || !Number.isFinite(ttlAtMillis) || ttlAtMillis <= 0) {
    return { valid: false, reason: "invalid_ttlAtMillis" };
  }
  if (ttlAtMillis >= nowMs) {
    return { valid: false, reason: "cursor_in_future_or_now" };
  }
  if (typeof docPath !== "string" || !docPath.trim()) {
    return { valid: false, reason: "invalid_docPath" };
  }
  const trimmedPath = docPath.trim();
  const segments = trimmedPath.split("/");
  if (
    trimmedPath.startsWith("/") ||
    trimmedPath.endsWith("/") ||
    segments.length < 2 ||
    segments.length % 2 !== 0 ||
    segments.some((s) => !s || s === "." || s === "..")
  ) {
    return { valid: false, reason: "invalid_docPath_segments" };
  }
  if (
    typeof updatedAtMs !== "number" ||
    !Number.isFinite(updatedAtMs) ||
    updatedAtMs < nowMs - CLEANUP_CURSOR_MAX_AGE_MS
  ) {
    return { valid: false, reason: "cursor_expired_over_24h" };
  }

  return {
    valid: true,
    cursor: { ttlAtMillis, docPath: trimmedPath, updatedAtMs },
  };
}

/**
 * Deletes stale rateLimitCounters using a fair 5+5 batch split across:
 *   A. `windowStart < now - 24h` (active atomic + legacy rateLimitCounters)
 *   B. `ttlAt < now` (legacy counters without windowStart)
 * Unused batch budget from either query is donated to the sibling query.
 */
export async function cleanupStaleRateLimitCounters(options?: {
  db?: Firestore;
  nowMs?: number;
  batchSize?: number;
  maxBatches?: number;
  startedAtMs?: number;
  maxDurationMs?: number;
}): Promise<{ deleted: number; hasMore: boolean }> {
  let db = options?.db;
  if (!db) {
    getAdminApp();
    db = getFirestore();
  }

  const nowMs = options?.nowMs ?? Date.now();
  const batchSize = Math.max(1, Math.min(CLEANUP_BATCH_SIZE, options?.batchSize ?? CLEANUP_BATCH_SIZE));
  const maxBatches = Math.max(2, options?.maxBatches ?? MAX_BATCHES_PER_PASS);
  const startedAtMs = options?.startedAtMs ?? Date.now();
  const maxDurationMs = options?.maxDurationMs ?? MAX_CLEANUP_DURATION_MS;

  const cutoff24h = Timestamp.fromMillis(nowMs - 24 * 60 * 60 * 1000);
  const nowTs = Timestamp.fromMillis(nowMs);
  const halfBudget = Math.floor(maxBatches / 2);

  let deleted = 0;
  let windowStartHasMore = true;
  let ttlAtHasMore = true;
  let windowBatchesUsed = 0;
  let ttlBatchesUsed = 0;

  const isBudgetExceeded = () => Date.now() - startedAtMs >= maxDurationMs;

  const runWindowBatch = async (): Promise<boolean> => {
    const snap = await db!
      .collection("rateLimitCounters")
      .where("windowStart", "<", cutoff24h)
      .orderBy("windowStart", "asc")
      .limit(batchSize + 1)
      .get();
    if (snap.empty || snap.docs.length === 0) {
      windowStartHasMore = false;
      return false;
    }
    const pageDocs = snap.docs.slice(0, batchSize);
    const batch = db!.batch();
    for (const d of pageDocs) batch.delete(d.ref);
    await batch.commit();
    deleted += pageDocs.length;
    windowStartHasMore = snap.docs.length > batchSize;
    return windowStartHasMore;
  };

  const runTtlBatch = async (): Promise<boolean> => {
    const snap = await db!
      .collection("rateLimitCounters")
      .where("ttlAt", "<", nowTs)
      .orderBy("ttlAt", "asc")
      .limit(batchSize + 1)
      .get();
    if (snap.empty || snap.docs.length === 0) {
      ttlAtHasMore = false;
      return false;
    }
    const pageDocs = snap.docs.slice(0, batchSize);
    const batch = db!.batch();
    for (const d of pageDocs) batch.delete(d.ref);
    await batch.commit();
    deleted += pageDocs.length;
    ttlAtHasMore = snap.docs.length > batchSize;
    return ttlAtHasMore;
  };

  // Phase 1: Fair 5 batches for windowStart
  while (windowBatchesUsed < halfBudget && windowStartHasMore && !isBudgetExceeded()) {
    windowBatchesUsed += 1;
    await runWindowBatch();
  }

  // Phase 2: Fair 5 batches + any unused windowStart budget donated to legacy ttlAt
  const ttlAllowed = maxBatches - windowBatchesUsed;
  while (ttlBatchesUsed < ttlAllowed && ttlAtHasMore && !isBudgetExceeded()) {
    ttlBatchesUsed += 1;
    await runTtlBatch();
  }

  // Phase 3: Donate any unused ttlAt budget back to windowStart if still remaining
  const remainingBudget = maxBatches - windowBatchesUsed - ttlBatchesUsed;
  for (let i = 0; i < remainingBudget && windowStartHasMore && !isBudgetExceeded(); i++) {
    windowBatchesUsed += 1;
    await runWindowBatch();
  }

  return { deleted, hasMore: windowStartHasMore || ttlAtHasMore };
}

/**
 * Deletes one bounded ordered batch (<= 400 docs) of expired togetherRooms.
 */
export async function cleanupExpiredTogetherRooms(options?: {
  db?: Firestore;
  nowMs?: number;
  batchSize?: number;
}): Promise<{ deleted: number; hasMore: boolean }> {
  let db = options?.db;
  if (!db) {
    getAdminApp();
    db = getFirestore();
  }

  const batchSize = Math.max(1, Math.min(CLEANUP_BATCH_SIZE, options?.batchSize ?? CLEANUP_BATCH_SIZE));
  const nowTs = Timestamp.fromMillis(options?.nowMs ?? Date.now());

  const snap = await db
    .collection("togetherRooms")
    .where("expiresAt", "<", nowTs)
    .orderBy("expiresAt", "asc")
    .limit(batchSize + 1)
    .get();

  if (snap.empty || snap.docs.length === 0) {
    return { deleted: 0, hasMore: false };
  }

  const hasMore = snap.docs.length > batchSize;
  const pageDocs = snap.docs.slice(0, batchSize);
  const batch = db.batch();
  for (const d of pageDocs) {
    batch.delete(d.ref);
  }
  await batch.commit();

  return { deleted: pageDocs.length, hasMore };
}

async function updateCleanupStateIfLeaseOwnedTx(
  db: Firestore,
  stateRef: DocumentReference,
  activeLeaseId: string,
  patch: Record<string, unknown>
): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(stateRef);
    const data = snap.exists ? (snap.data() as Record<string, unknown>) : null;
    if (!data || data.runLeaseId !== activeLeaseId) {
      return false;
    }
    tx.set(stateRef, patch, { merge: true });
    return true;
  });
}

interface PartnerShareCleanupPassResult {
  deleted: number;
  skippedUnsafePathCount: number;
  hasMore: boolean;
  missingIndex: boolean;
  nextCursor: PartnerShareCursor | null;
}

/**
 * Non-starving cursor-paginated cleanup of expired `orders/{id}/private/partnerShare` docs (AUD-05, AUD-08).
 */
async function cleanupExpiredPartnerSharesPass(params: {
  db: Firestore;
  stateRef: DocumentReference;
  activeLeaseId: string;
  initialCursor: PartnerShareCursor | null;
  nowMs: number;
  batchSize: number;
  maxBatches: number;
  startedAtMs: number;
  maxDurationMs: number;
}): Promise<PartnerShareCleanupPassResult> {
  const { db, stateRef, activeLeaseId, nowMs, batchSize, maxBatches, startedAtMs, maxDurationMs } = params;
  const nowTs = Timestamp.fromMillis(nowMs);

  let cursor: PartnerShareCursor | null = params.initialCursor;
  let deleted = 0;
  let skippedUnsafePathCount = 0;
  let hasMore = false;

  for (let b = 0; b < maxBatches; b++) {
    if (Date.now() - startedAtMs >= maxDurationMs) {
      hasMore = true;
      break;
    }

    let query = db
      .collectionGroup("private")
      .where("docType", "==", "partnerShare")
      .where("ttlAt", "<", nowTs)
      .orderBy("ttlAt", "asc")
      .orderBy(FieldPath.documentId(), "asc");

    if (cursor) {
      query = query.startAfter(
        Timestamp.fromMillis(cursor.ttlAtMillis),
        db.doc(cursor.docPath)
      );
    }

    let snap: FirebaseFirestore.QuerySnapshot;
    try {
      snap = await query.limit(batchSize + 1).get();
    } catch (err: unknown) {
      if (isMissingIndexError(err)) {
        console.warn({
          event: "PARTNER_SHARE_INDEX_MISSING",
          error: err instanceof Error ? err.message : String(err),
        });
        return {
          deleted,
          skippedUnsafePathCount,
          hasMore: false,
          missingIndex: true,
          nextCursor: cursor,
        };
      }
      throw err;
    }

    if (snap.empty || snap.docs.length === 0) {
      if (cursor !== null) {
        await updateCleanupStateIfLeaseOwnedTx(db, stateRef, activeLeaseId, {
          partnerShareCursor: null,
        });
        cursor = null;
      }
      hasMore = false;
      break;
    }

    const hasMorePage = snap.docs.length > batchSize;
    const pageDocs = snap.docs.slice(0, batchSize);
    const validRefsToDelete: DocumentReference[] = [];

    for (const docSnap of pageDocs) {
      const data = (docSnap.data() ?? {}) as Record<string, unknown>;
      const ttlMs = timestampToMillis(data.ttlAt);
      const isSafePath = isValidOrderPartnerSharePath(docSnap.ref as unknown as DocRefPathShape);
      const isValidDoc =
        isSafePath &&
        data.docType === "partnerShare" &&
        ttlMs !== null &&
        ttlMs > 0 &&
        ttlMs < nowMs;

      if (isValidDoc) {
        validRefsToDelete.push(docSnap.ref);
      } else {
        skippedUnsafePathCount += 1;
        console.warn({
          event: "CLEANUP_SKIPPED_UNEXPECTED_PATH",
          docPath: docSnap.ref.path,
          docType: data.docType ?? null,
          ttlMs,
        });
      }
    }

    // Commit valid deletions FIRST. On failure, do NOT advance cursor!
    if (validRefsToDelete.length > 0) {
      const batch = db.batch();
      for (const ref of validRefsToDelete) {
        batch.delete(ref);
      }
      await batch.commit();
      deleted += validRefsToDelete.length;
    }

    // Advance durable cursor after commit succeeds — AND equally on 100% unsafe skipped pages!
    if (!hasMorePage) {
      await updateCleanupStateIfLeaseOwnedTx(db, stateRef, activeLeaseId, {
        partnerShareCursor: null,
      });
      cursor = null;
      hasMore = false;
      break;
    }

    const lastScanned = pageDocs[pageDocs.length - 1];
    const lastData = (lastScanned.data() ?? {}) as Record<string, unknown>;
    const lastTtlMs = timestampToMillis(lastData.ttlAt);
    if (lastTtlMs === null) {
      // Defensive: cannot construct valid cursor from missing ttlAt
      hasMore = true;
      break;
    }

    const nextCursor: PartnerShareCursor = {
      ttlAtMillis: lastTtlMs,
      docPath: lastScanned.ref.path,
      updatedAtMs: nowMs,
    };

    await updateCleanupStateIfLeaseOwnedTx(db, stateRef, activeLeaseId, {
      partnerShareCursor: nextCursor,
    });
    cursor = nextCursor;
    hasMore = true;
  }

  return {
    deleted,
    skippedUnsafePathCount,
    hasMore,
    missingIndex: false,
    nextCursor: cursor,
  };
}

/**
 * Runs bounded, lease-fenced, multipass lifecycle cleanup across all 4 collections
 * with honest backlog & failure reporting (TWP-004, AUD-02/05/08/10).
 */
export async function runMaintenanceCleanup(
  options?: MaintenanceCleanupOptions
): Promise<MaintenanceCleanupResult> {
  let db = options?.db;
  if (!db) {
    getAdminApp();
    db = getFirestore();
  }

  const nowMs = options?.nowMs ?? Date.now();
  const batchSize = Math.max(1, Math.min(CLEANUP_BATCH_SIZE, options?.batchSize ?? CLEANUP_BATCH_SIZE));
  const maxBatchesPerPass = Math.max(1, options?.maxBatchesPerPass ?? MAX_BATCHES_PER_PASS);
  const maxPasses = Math.max(1, options?.maxPasses ?? MAX_PASSES_PER_INVOCATION);
  const maxDurationMs = Math.max(1, options?.maxDurationMs ?? MAX_CLEANUP_DURATION_MS);

  const startedAtMs = Date.now();
  const activeLeaseId = `cleanup_${nowMs}_${crypto.randomBytes(6).toString("hex")}`;
  const stateRef = db.doc(CLEANUP_STATE_DOC_PATH);

  // 1. Transactional 5-minute run lease acquisition
  let priorState: Record<string, unknown> = {};
  try {
    const leaseResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(stateRef);
      const data = snap.exists ? ((snap.data() ?? {}) as Record<string, unknown>) : {};
      const existingLeaseId = typeof data.runLeaseId === "string" ? data.runLeaseId : null;
      const leaseExpiresAtMs =
        typeof data.leaseExpiresAtMs === "number" ? data.leaseExpiresAtMs : 0;

      if (existingLeaseId && leaseExpiresAtMs > nowMs) {
        return { acquired: false as const, data };
      }

      tx.set(
        stateRef,
        {
          runLeaseId: activeLeaseId,
          leaseExpiresAtMs: nowMs + CLEANUP_LEASE_TTL_MS,
          leaseAcquiredAtMs: nowMs,
        },
        { merge: true }
      );
      return { acquired: true as const, data };
    });

    if (!leaseResult.acquired) {
      return {
        status: "skipped_concurrent_run",
        code: "CLEANUP_ALREADY_RUNNING",
        deletedIdempotencyKeys: 0,
        deletedRateLimitCounters: 0,
        deletedTogetherRooms: 0,
        deletedPartnerShares: 0,
        skippedUnsafePathCount: 0,
        passesExecuted: 0,
        hasMore: false,
        consecutiveHasMoreRuns: Number(leaseResult.data.consecutiveHasMoreRuns ?? 0),
        partnerShareStatus: "ok",
        warnings: ["CLEANUP_ALREADY_RUNNING"],
      };
    }

    priorState = leaseResult.data;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error({ event: "MAINTENANCE_CLEANUP_FAILED", stage: "lease_acquire", error: message });
    return {
      status: "failed",
      fatalError: true,
      error: message,
      deletedIdempotencyKeys: 0,
      deletedRateLimitCounters: 0,
      deletedTogetherRooms: 0,
      deletedPartnerShares: 0,
      skippedUnsafePathCount: 0,
      passesExecuted: 0,
      hasMore: false,
      consecutiveHasMoreRuns: 0,
      partnerShareStatus: "failed",
      warnings: ["MAINTENANCE_CLEANUP_FAILED"],
    };
  }

  let deletedIdempotencyKeys = 0;
  let deletedRateLimitCounters = 0;
  let deletedTogetherRooms = 0;
  let deletedPartnerShares = 0;
  let skippedUnsafePathCount = 0;
  let passesExecuted = 0;
  let partnerShareMissingIndex = false;

  let idemHasMore = true;
  let rateLimitHasMore = !options?.skipRateLimitCleanup;
  let roomsHasMore = true;
  let partnerShareHasMore = true;

  // Validate stored partnerShareCursor (auto-reset if malformed, future, or > 24h old)
  let activePartnerCursor: PartnerShareCursor | null = null;
  if (priorState.partnerShareCursor !== undefined && priorState.partnerShareCursor !== null) {
    const validated = validatePartnerShareCursor(priorState.partnerShareCursor, nowMs);
    if (validated.valid) {
      activePartnerCursor = validated.cursor;
    } else {
      console.warn({
        event: "CLEANUP_CURSOR_RESET",
        reason: validated.reason,
        cursor: priorState.partnerShareCursor,
      });
      await updateCleanupStateIfLeaseOwnedTx(db, stateRef, activeLeaseId, {
        partnerShareCursor: null,
      }).catch(() => {});
      activePartnerCursor = null;
    }
  }

  try {
    const isBudgetExceeded = () => Date.now() - startedAtMs >= maxDurationMs;

    for (let pass = 0; pass < maxPasses; pass++) {
      if (isBudgetExceeded()) break;
      if (!idemHasMore && !rateLimitHasMore && !roomsHasMore && !partnerShareHasMore) {
        break;
      }
      passesExecuted += 1;

      // Task 1: Expired idempotencyKeys
      for (let b = 0; b < maxBatchesPerPass && idemHasMore && !isBudgetExceeded(); b++) {
        const res = await cleanupExpiredIdempotencyKeys({ db, nowMs, batchSize });
        deletedIdempotencyKeys += res.deleted;
        idemHasMore = res.hasMore;
      }

      // Task 2: Stale rateLimitCounters (fair 5+5 split across windowStart & legacy ttlAt)
      if (rateLimitHasMore && !isBudgetExceeded()) {
        const res = await cleanupStaleRateLimitCounters({
          db,
          nowMs,
          batchSize,
          maxBatches: maxBatchesPerPass,
          startedAtMs,
          maxDurationMs,
        });
        deletedRateLimitCounters += res.deleted;
        rateLimitHasMore = res.hasMore;
      }

      // Task 3: Expired togetherRooms
      for (let b = 0; b < maxBatchesPerPass && roomsHasMore && !isBudgetExceeded(); b++) {
        const res = await cleanupExpiredTogetherRooms({ db, nowMs, batchSize });
        deletedTogetherRooms += res.deleted;
        roomsHasMore = res.hasMore;
      }

      // Task 4: Expired orders/{id}/private/partnerShare with durable cursor & 4-segment path validation
      if (partnerShareHasMore && !partnerShareMissingIndex && !isBudgetExceeded()) {
        const res = await cleanupExpiredPartnerSharesPass({
          db,
          stateRef,
          activeLeaseId,
          initialCursor: activePartnerCursor,
          nowMs,
          batchSize,
          maxBatches: maxBatchesPerPass,
          startedAtMs,
          maxDurationMs,
        });
        deletedPartnerShares += res.deleted;
        skippedUnsafePathCount += res.skippedUnsafePathCount;
        activePartnerCursor = res.nextCursor;
        if (res.missingIndex) {
          partnerShareMissingIndex = true;
          partnerShareHasMore = false;
        } else {
          partnerShareHasMore = res.hasMore;
        }
      }
    }

    const anyHasMore =
      idemHasMore || rateLimitHasMore || roomsHasMore || partnerShareHasMore;
    const prevConsecutive = Number(priorState.consecutiveHasMoreRuns ?? 0);
    const consecutiveHasMoreRuns = anyHasMore ? prevConsecutive + 1 : 0;

    await updateCleanupStateIfLeaseOwnedTx(db, stateRef, activeLeaseId, {
      consecutiveHasMoreRuns,
      lastCompletedAtMs: nowMs,
      lastStatus: anyHasMore
        ? "incomplete_backlog"
        : partnerShareMissingIndex
          ? "partial_failure"
          : "ok",
    });

    const warnings: string[] = [];
    if (anyHasMore) {
      warnings.push("CLEANUP_BACKLOG_REMAINING");
      console.warn({
        event: "MAINTENANCE_CLEANUP_BACKLOG_REMAINING",
        consecutiveHasMoreRuns,
        passesExecuted,
        deletedIdempotencyKeys,
        deletedRateLimitCounters,
        deletedTogetherRooms,
        deletedPartnerShares,
        skippedUnsafePathCount,
        hasMoreByTask: {
          idempotencyKeys: idemHasMore,
          rateLimitCounters: rateLimitHasMore,
          togetherRooms: roomsHasMore,
          partnerShares: partnerShareHasMore,
        },
      });

      if (consecutiveHasMoreRuns >= 3) {
        await upsertAlertLockAndIncidentTx(db, {
          dedupKey: CLEANUP_BACKLOG_ALERT_DEDUP_KEY,
          failureId: "PLATFORM_SERVICE_OUTAGE",
          severity: "CRITICAL",
          merchantId: null,
          orderId: null,
          description: `Maintenance cleanup left remaining backlog for ${consecutiveHasMoreRuns} consecutive runs.`,
          nowMs,
        });
      }
    }

    if (partnerShareMissingIndex) {
      warnings.push("PARTNER_SHARE_INDEX_MISSING");
    }

    const partnerShareStatus: MaintenanceCleanupResult["partnerShareStatus"] =
      partnerShareMissingIndex
        ? "skipped_missing_index"
        : partnerShareHasMore
          ? "incomplete_backlog"
          : "ok";

    const status: MaintenanceCleanupStatus = anyHasMore
      ? "incomplete_backlog"
      : partnerShareMissingIndex
        ? "partial_failure"
        : "ok";

    return {
      status,
      deletedIdempotencyKeys,
      deletedRateLimitCounters,
      deletedTogetherRooms,
      deletedPartnerShares,
      skippedUnsafePathCount,
      passesExecuted,
      hasMore: anyHasMore,
      consecutiveHasMoreRuns,
      partnerShareStatus,
      warnings,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const totalDeleted =
      deletedIdempotencyKeys +
      deletedRateLimitCounters +
      deletedTogetherRooms +
      deletedPartnerShares;

    console.error({
      event: "MAINTENANCE_CLEANUP_FAILED",
      error: message,
      passesExecuted,
      deletedIdempotencyKeys,
      deletedRateLimitCounters,
      deletedTogetherRooms,
      deletedPartnerShares,
      skippedUnsafePathCount,
    });

    return {
      status: totalDeleted > 0 ? "partial_failure" : "failed",
      fatalError: true,
      error: message,
      deletedIdempotencyKeys,
      deletedRateLimitCounters,
      deletedTogetherRooms,
      deletedPartnerShares,
      skippedUnsafePathCount,
      passesExecuted,
      hasMore: true,
      consecutiveHasMoreRuns: Number(priorState.consecutiveHasMoreRuns ?? 0),
      partnerShareStatus: partnerShareMissingIndex ? "skipped_missing_index" : "failed",
      warnings: [
        "MAINTENANCE_CLEANUP_FAILED",
        ...(partnerShareMissingIndex ? ["PARTNER_SHARE_INDEX_MISSING"] : []),
      ],
    };
  } finally {
    // Always release run lease cleanly ONLY if still owned by activeLeaseId
    await updateCleanupStateIfLeaseOwnedTx(db, stateRef, activeLeaseId, {
      runLeaseId: null,
      leaseExpiresAtMs: null,
    }).catch((releaseErr: unknown) => {
      console.warn({
        event: "CLEANUP_LEASE_RELEASE_WARNING",
        activeLeaseId,
        error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
      });
    });
  }
}
