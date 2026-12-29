// ============================================================
// RATE LIMITER — Gangaram Security Layer
// Module 9 — Tracks per-user, per-endpoint rate limits
// Module 10 Scalability — Uses FieldValue.increment() to avoid lock contention
// ============================================================

import * as crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  getFirestore,
  Timestamp,
  FieldValue,
  type Firestore,
} from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { extractTrustedClientIp, hashClientIpKey } from "@/lib/security/clientIp";

export interface RateLimitConfig {
  maxRequests: number;
  windowMinutes: number;
}

const DEFAULT_LIMITS: Record<string, RateLimitConfig> = {
  "orders:create": { maxRequests: 10, windowMinutes: 60 },
  "orders:status-update": { maxRequests: 60, windowMinutes: 60 },
  "onboarding:draft": { maxRequests: 3, windowMinutes: 60 },
  "reviews:submit": { maxRequests: 5, windowMinutes: 60 },
  "ai:recommendations": { maxRequests: 50, windowMinutes: 60 },
  "ai:chat": { maxRequests: 10, windowMinutes: 60 },
  "payments:create-order": { maxRequests: 5, windowMinutes: 60 },
  "search:menus:ip": { maxRequests: 100, windowMinutes: 60 },
  "location:resolve:ip": { maxRequests: 120, windowMinutes: 60 },
  "location:reverse-geocode:ip": { maxRequests: 30, windowMinutes: 60 },
  "location:pincode:ip": { maxRequests: 60, windowMinutes: 60 },
  "admin:role-change": { maxRequests: 1, windowMinutes: 60 },
};

export async function checkRateLimit(
  uid: string,
  endpointKey: string
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  getAdminApp();
  const db = getFirestore();

  const config = DEFAULT_LIMITS[endpointKey];
  if (!config) {
    return { allowed: true, remaining: Infinity, resetAt: 0 };
  }

  const counterId = `${uid}_${endpointKey}`;
  const counterRef = db.collection("rateLimitCounters").doc(counterId);
  const now = Timestamp.now();
  const nowMs = Date.now();
  const windowMs = config.windowMinutes * 60 * 1000;

  try {
    // Read the current state first (fast read)
    const snap = await counterRef.get();

    if (!snap.exists) {
      await counterRef.set({
        count: 1,
        windowStart: now,
        uid,
        endpoint: endpointKey,
      });
      return { allowed: true, remaining: config.maxRequests - 1, resetAt: nowMs + windowMs };
    }

    const data = snap.data()!;
    const windowStartMs = data.windowStart?.toMillis?.() || nowMs;
    const elapsed = nowMs - windowStartMs;

    if (elapsed > windowMs) {
      // Window expired — reset
      await counterRef.set({
        count: 1,
        windowStart: now,
        uid,
        endpoint: endpointKey,
      });
      return { allowed: true, remaining: config.maxRequests - 1, resetAt: nowMs + windowMs };
    }

    const currentCount = (data.count as number) || 0;

    if (currentCount >= config.maxRequests) {
      // Exceeded limit (no write needed)
      return {
        allowed: false,
        remaining: 0,
        resetAt: windowStartMs + windowMs,
      };
    }

    // Atomic increment without a transaction read-lock (highly scalable)
    await counterRef.update({ count: FieldValue.increment(1) });
    
    return {
      allowed: true,
      remaining: config.maxRequests - currentCount - 1,
      resetAt: windowStartMs + windowMs,
    };
  } catch (err) {
    const isFinancial = endpointKey === "orders:create" || endpointKey === "payments:create-order";
    if (isFinancial) {
      console.error(`Rate limit check failed for financial endpoint ${endpointKey}, failing closed:`, err);
      return { allowed: false, remaining: 0, resetAt: 0 };
    }
    // Fail open for non-critical
    console.error(`Rate limit check failed for normal endpoint ${endpointKey}, allowing through:`, err);
    return { allowed: true, remaining: 1, resetAt: 0 };
  }
}

export async function resetRateLimit(uid: string, endpointKey: string): Promise<void> {
  getAdminApp();
  const db = getFirestore();
  const counterId = `${uid}_${endpointKey}`;
  await db.collection("rateLimitCounters").doc(counterId).delete();
}

// ============================================================
// GLOBALLY AUTHORITATIVE ATOMIC RATE LIMITER & 16 KiB BODY GUARD
// TWP-005, AUD-03, AUD-09, AUD-12, AUD-14, AUD-18b
// ============================================================

export const MAX_JSON_BODY_BYTES = 16_384;

const RATE_LIMIT_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export type RateLimitReasonCode =
  | "BURST_RATE_LIMITED"
  | "IP_RATE_LIMITED"
  | "ANON_GLOBAL_RATE_LIMITED"
  | "GUEST_RATE_LIMITED"
  | "UID_RATE_LIMITED"
  | "GLOBAL_CAP_REACHED"
  | "RATE_LIMIT_CONTENTION"
  | "QUOTA_CHECK_FAILED";

export type AtomicRateLimitScope =
  | "orders:partner-share:uid"
  | "together:partner-track:ip"
  | "together:rooms:create"
  | "together:rooms:join"
  | "together:rooms:read"
  | "together:rooms:actions"
  | "together:room-read:guest";

export interface AtomicScopePreset {
  subjectKind: "uid" | "ip" | "guest";
  globalLimit: number;
  subjectLimit: number;
  anonGlobalLimit?: number;
  burstLimit: number;
  shards: 0 | 1 | 4;
}

export const ATOMIC_RATE_LIMIT_SCOPES: Record<AtomicRateLimitScope, AtomicScopePreset> = {
  "orders:partner-share:uid": {
    subjectKind: "uid",
    globalLimit: 300,
    subjectLimit: 20,
    burstLimit: 0,
    shards: 1,
  },
  "together:partner-track:ip": {
    subjectKind: "ip",
    globalLimit: 1_000,
    anonGlobalLimit: 30,
    subjectLimit: 120,
    burstLimit: 15,
    shards: 4,
  },
  "together:rooms:create": {
    subjectKind: "ip",
    globalLimit: 60,
    anonGlobalLimit: 5,
    subjectLimit: 5,
    burstLimit: 0,
    shards: 1,
  },
  "together:rooms:join": {
    subjectKind: "ip",
    globalLimit: 400,
    anonGlobalLimit: 20,
    subjectLimit: 30,
    burstLimit: 10,
    shards: 1,
  },
  "together:rooms:read": {
    subjectKind: "ip",
    globalLimit: 2_000,
    anonGlobalLimit: 60,
    subjectLimit: 300,
    burstLimit: 30,
    shards: 4,
  },
  "together:rooms:actions": {
    subjectKind: "ip",
    globalLimit: 1_500,
    anonGlobalLimit: 40,
    subjectLimit: 240,
    burstLimit: 20,
    shards: 4,
  },
  "together:room-read:guest": {
    subjectKind: "guest",
    globalLimit: 0,
    subjectLimit: 120,
    burstLimit: 15,
    shards: 0,
  },
};

export interface AtomicRateLimitParams {
  request?: NextRequest | Request;
  scope: AtomicRateLimitScope;
  uid?: string;
  guestId?: string;
  globalLimit?: number;
  subjectLimit?: number;
  anonGlobalLimit?: number;
  burstLimit?: number;
  shards?: 0 | 1 | 4;
  nowMs?: number;
  db?: Firestore;
  maxAttempts?: number;
  budgetMs?: number;
  selectStartShard?: () => number;
}

export type AtomicRateLimitResult =
  | {
      allowed: true;
      status: 200;
      headers: Record<string, string>;
      attempts: number;
    }
  | {
      allowed: false;
      status: 429 | 503;
      code: RateLimitReasonCode;
      error: string;
      retryAfterSeconds: number | null;
      headers: Record<string, string>;
      attempts: number;
      response: NextResponse;
    };

interface L1BurstEntry {
  count: number;
  expiresAtMs: number;
}

const L1_BURST_CACHE = new Map<string, L1BurstEntry>();
const LOCAL_FULL_SHARD_CACHE = new Map<string, number>();
const LOCAL_SHARD_FULL_TTL_MS = 5_000;
const L1_MAX_ENTRIES = 5_000;
const DEFAULT_TX_MAX_ATTEMPTS = 4;
const DEFAULT_TX_BUDGET_MS = 1_500;
const COUNTER_TTL_AFTER_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Resets per-instance L1 burst cache and local full-shard hints.
 * Exported exclusively for deterministic unit tests.
 */
export function resetAtomicL1CacheForTests(): void {
  L1_BURST_CACHE.clear();
  LOCAL_FULL_SHARD_CACHE.clear();
}

export function formatUtcHourBucket(nowMs: number): string {
  const d = new Date(nowMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${yyyy}${mm}${dd}${hh}`;
}

export function getUtcHourEndMs(nowMs: number): number {
  return Math.floor(nowMs / 3_600_000) * 3_600_000 + 3_600_000;
}

/**
 * Clamps Retry-After to an integer >= 1 second (AUD-12).
 */
export function computeRetryAfterSeconds(resetAtMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
}

/**
 * Exact integer shard cap partition so sum(shardCap(0..3)) === globalLimit.
 */
export function computeShardCap(globalLimit: number, shardIndex: number, shardCount = 4): number {
  const base = Math.floor(globalLimit / shardCount);
  const rem = globalLimit % shardCount;
  return base + (shardIndex < rem ? 1 : 0);
}

function sanitizeScopeForDocId(scope: string): string {
  return scope.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function isGrpcAbortedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; message?: unknown };
  if (record.code === 10 || record.code === "ABORTED" || record.code === "aborted") {
    return true;
  }
  const msg = typeof record.message === "string" ? record.message : "";
  return /\bABORTED\b|10 ABORTED|cross-transaction contention|too much contention/i.test(msg);
}

function pruneL1CacheIfNeeded(nowMs: number): void {
  if (L1_BURST_CACHE.size <= L1_MAX_ENTRIES) return;
  for (const [k, v] of L1_BURST_CACHE.entries()) {
    if (v.expiresAtMs <= nowMs) {
      L1_BURST_CACHE.delete(k);
    }
  }
}

function checkAndIncrementL1Burst(
  key: string,
  burstLimit: number,
  nowMs: number
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  if (burstLimit <= 0) return { allowed: true };
  pruneL1CacheIfNeeded(nowMs);

  const minuteBucket = Math.floor(nowMs / 60_000);
  const minuteEndMs = (minuteBucket + 1) * 60_000;
  const cacheKey = `${key}:${minuteBucket}`;
  const existing = L1_BURST_CACHE.get(cacheKey);

  if (existing && existing.expiresAtMs > nowMs) {
    if (existing.count >= burstLimit) {
      const retryAfterSeconds = Math.min(60, computeRetryAfterSeconds(existing.expiresAtMs, nowMs));
      return { allowed: false, retryAfterSeconds };
    }
    existing.count += 1;
    return { allowed: true };
  }

  L1_BURST_CACHE.set(cacheKey, { count: 1, expiresAtMs: minuteEndMs });
  return { allowed: true };
}

function buildRejectResult(params: {
  status: 429 | 503;
  code: RateLimitReasonCode;
  error: string;
  retryAfterSeconds: number | null;
  attempts: number;
}): AtomicRateLimitResult {
  const headers: Record<string, string> = {
    ...RATE_LIMIT_NO_STORE_HEADERS,
    ...(params.retryAfterSeconds !== null
      ? { "Retry-After": String(Math.max(1, Math.trunc(params.retryAfterSeconds))) }
      : {}),
  };

  const response = NextResponse.json(
    {
      error: params.error,
      code: params.code,
      ...(params.retryAfterSeconds !== null
        ? { retryAfterSeconds: Math.max(1, Math.trunc(params.retryAfterSeconds)) }
        : {}),
    },
    { status: params.status, headers }
  );

  return {
    allowed: false,
    status: params.status,
    code: params.code,
    error: params.error,
    retryAfterSeconds: params.retryAfterSeconds,
    headers,
    attempts: params.attempts,
    response,
  };
}

class RateLimitBudgetExceededError extends Error {
  readonly code = 10;
  constructor(message: string) {
    super(message);
    this.name = "RateLimitBudgetExceededError";
  }
}

/**
 * Globally authoritative atomic rate limiter with:
 * - Non-authoritative L1 1-minute burst pre-filter
 * - Authoritative L2 Firestore UTC hourly buckets with bounded OCC retries & 1,500ms budget
 * - K=1 single global doc for low-cap scopes (<= 400/hr)
 * - K=4 skew-immune random-start sharded global cap with 5s local-full spillover for high-cap scopes (>= 1,000/hr)
 * - [guestRef]-only verified-guest mode (K=0, zero global doc contention)
 * - Missing-IP fallback to shared anon_global bucket (AUD-03 / AUD-09)
 * - Fail-closed 429 RATE_LIMIT_CONTENTION (Retry-After: 2) on gRPC ABORTED & 503 QUOTA_CHECK_FAILED on storage failures (AUD-14)
 */
export async function enforceAtomicRateLimit(
  params: AtomicRateLimitParams
): Promise<AtomicRateLimitResult> {
  const preset = ATOMIC_RATE_LIMIT_SCOPES[params.scope];
  const nowMs = params.nowMs ?? Date.now();
  const hourBucket = formatUtcHourBucket(nowMs);
  const hourEndMs = getUtcHourEndMs(nowMs);
  const hourRetryAfter = computeRetryAfterSeconds(hourEndMs, nowMs);
  const safeScope = sanitizeScopeForDocId(params.scope);

  const globalLimit = params.globalLimit ?? preset.globalLimit;
  const burstLimit = params.burstLimit ?? preset.burstLimit;
  const shards = params.shards ?? preset.shards;
  const maxAttempts = params.maxAttempts ?? DEFAULT_TX_MAX_ATTEMPTS;
  const budgetMs = params.budgetMs ?? DEFAULT_TX_BUDGET_MS;

  let subjectDocId: string;
  let subjectLimit: number;
  let subjectRejectCode: RateLimitReasonCode;
  let l1Key: string | null = null;

  if (preset.subjectKind === "uid") {
    const cleanUid = params.uid?.trim();
    if (!cleanUid) {
      return buildRejectResult({
        status: 503,
        code: "QUOTA_CHECK_FAILED",
        error: "Rate limit subject is missing.",
        retryAfterSeconds: null,
        attempts: 0,
      });
    }
    subjectDocId = `${safeScope}_uid_${cleanUid}_${hourBucket}`;
    subjectLimit = params.subjectLimit ?? preset.subjectLimit;
    subjectRejectCode = "UID_RATE_LIMITED";
    l1Key = burstLimit > 0 ? `${safeScope}:uid:${cleanUid}` : null;
  } else if (preset.subjectKind === "guest") {
    const cleanGuest = params.guestId?.trim();
    if (!cleanGuest) {
      return buildRejectResult({
        status: 503,
        code: "QUOTA_CHECK_FAILED",
        error: "Rate limit guest subject is missing.",
        retryAfterSeconds: null,
        attempts: 0,
      });
    }
    subjectDocId = `${safeScope}_guest_${cleanGuest}_${hourBucket}`;
    subjectLimit = params.subjectLimit ?? preset.subjectLimit;
    subjectRejectCode = "GUEST_RATE_LIMITED";
    l1Key = burstLimit > 0 ? `${safeScope}:guest:${cleanGuest}` : null;
  } else {
    const ipRes = params.request
      ? extractTrustedClientIp(params.request, { endpoint: params.scope })
      : { kind: "missing" as const };
    if (ipRes.kind === "ip") {
      const ipHash = hashClientIpKey(ipRes.ip, params.scope);
      subjectDocId = `${safeScope}_ip_${ipHash}_${hourBucket}`;
      subjectLimit = params.subjectLimit ?? preset.subjectLimit;
      subjectRejectCode = "IP_RATE_LIMITED";
      l1Key = burstLimit > 0 ? `${safeScope}:ip:${ipHash}` : null;
    } else {
      // Missing trusted IP: skip per-IP L1 and enforce shared authoritative anon_global L2 cap
      subjectDocId = `${safeScope}_anon_global_${hourBucket}`;
      subjectLimit = params.anonGlobalLimit ?? preset.anonGlobalLimit ?? 30;
      subjectRejectCode = "ANON_GLOBAL_RATE_LIMITED";
      l1Key = null;
    }
  }

  // Step 1: Non-authoritative per-instance L1 1-minute burst pre-filter
  if (l1Key && burstLimit > 0) {
    const l1 = checkAndIncrementL1Burst(l1Key, burstLimit, nowMs);
    if (!l1.allowed) {
      return buildRejectResult({
        status: 429,
        code: "BURST_RATE_LIMITED",
        error: "Too many requests in a short burst. Please wait a moment and try again.",
        retryAfterSeconds: l1.retryAfterSeconds,
        attempts: 0,
      });
    }
  }

  // Step 2: Globally authoritative L2 Firestore transaction
  const startedAtMs = Date.now();
  let totalTxAttempts = 0;

  try {
    let db = params.db;
    if (!db) {
      getAdminApp();
      db = getFirestore();
    }

    const countersCol = db.collection("rateLimitCounters");
    const subjectRef = countersCol.doc(subjectDocId);
    const nowTs = Timestamp.fromMillis(nowMs);
    const ttlAt = Timestamp.fromMillis(hourEndMs + COUNTER_TTL_AFTER_WINDOW_MS);

    const runBoundedTx = async <T>(
      fn: (tx: FirebaseFirestore.Transaction) => Promise<T>
    ): Promise<T> => {
      if (Date.now() - startedAtMs > budgetMs) {
        throw new RateLimitBudgetExceededError("Rate limit wall-clock budget exceeded");
      }
      const txRunner = db!.runTransaction.bind(db!);
      return txRunner(
        async (tx: FirebaseFirestore.Transaction) => {
          totalTxAttempts += 1;
          if (Date.now() - startedAtMs > budgetMs) {
            throw new RateLimitBudgetExceededError("Rate limit wall-clock budget exceeded");
          }
          return fn(tx);
        },
        { maxAttempts }
      );
    };

    // Mode 0: Guest-only verified subject bucket (no global doc contention)
    if (shards === 0 || globalLimit <= 0) {
      const outcome = await runBoundedTx(async (tx) => {
        const subjectSnap = await tx.get(subjectRef);
        const subjectCount = Number(subjectSnap.data()?.count ?? 0);
        if (subjectCount >= subjectLimit) {
          return { kind: "subject_limited" as const };
        }
        tx.set(
          subjectRef,
          {
            count: subjectCount + 1,
            scope: params.scope,
            bucket: hourBucket,
            windowStart: nowTs,
            ttlAt,
            updatedAt: nowTs,
          },
          { merge: true }
        );
        return { kind: "allowed" as const };
      });

      if (outcome.kind === "subject_limited") {
        return buildRejectResult({
          status: 429,
          code: subjectRejectCode,
          error: "Hourly rate limit exceeded. Please try again later.",
          retryAfterSeconds: hourRetryAfter,
          attempts: totalTxAttempts,
        });
      }

      return {
        allowed: true,
        status: 200,
        headers: { ...RATE_LIMIT_NO_STORE_HEADERS },
        attempts: totalTxAttempts,
      };
    }

    // Mode 1: Low-cap endpoints (<= 400/hr) -> K = 1 single global doc
    if (shards === 1) {
      const globalRef = countersCol.doc(`${safeScope}_global_${hourBucket}`);
      const outcome = await runBoundedTx(async (tx) => {
        const [subjectSnap, globalSnap] = await Promise.all([
          tx.get(subjectRef),
          tx.get(globalRef),
        ]);
        const subjectCount = Number(subjectSnap.data()?.count ?? 0);
        // Evaluate subject BEFORE global — 0 writes on reject
        if (subjectCount >= subjectLimit) {
          return { kind: "subject_limited" as const };
        }
        const globalCount = Number(globalSnap.data()?.count ?? 0);
        if (globalCount >= globalLimit) {
          return { kind: "global_limited" as const };
        }

        tx.set(
          subjectRef,
          {
            count: subjectCount + 1,
            scope: params.scope,
            bucket: hourBucket,
            windowStart: nowTs,
            ttlAt,
            updatedAt: nowTs,
          },
          { merge: true }
        );
        tx.set(
          globalRef,
          {
            count: globalCount + 1,
            scope: params.scope,
            bucket: hourBucket,
            windowStart: nowTs,
            ttlAt,
            updatedAt: nowTs,
          },
          { merge: true }
        );
        return { kind: "allowed" as const };
      });

      if (outcome.kind === "subject_limited") {
        return buildRejectResult({
          status: 429,
          code: subjectRejectCode,
          error: "Hourly rate limit exceeded. Please try again later.",
          retryAfterSeconds: hourRetryAfter,
          attempts: totalTxAttempts,
        });
      }
      if (outcome.kind === "global_limited") {
        return buildRejectResult({
          status: 429,
          code: "GLOBAL_CAP_REACHED",
          error: "Service is currently at capacity. Please try again shortly.",
          retryAfterSeconds: hourRetryAfter,
          attempts: totalTxAttempts,
        });
      }

      return {
        allowed: true,
        status: 200,
        headers: { ...RATE_LIMIT_NO_STORE_HEADERS },
        attempts: totalTxAttempts,
      };
    }

    // Mode 2: High-cap endpoints (>= 1,000/hr) -> K = 4 skew-immune random-start shards with spillover
    const rawStart = params.selectStartShard
      ? params.selectStartShard()
      : crypto.randomInt(0, 4);
    const startShard = ((rawStart % 4) + 4) % 4;
    const shardOrder = [0, 1, 2, 3].map((offset) => (startShard + offset) % 4);

    for (const shardIdx of shardOrder) {
      const shardDocId = `${safeScope}_global_${hourBucket}_s${shardIdx}`;
      const localFullUntil = LOCAL_FULL_SHARD_CACHE.get(shardDocId) ?? 0;
      if (localFullUntil > nowMs) {
        continue;
      }

      const shardCap = computeShardCap(globalLimit, shardIdx, 4);
      const shardRef = countersCol.doc(shardDocId);

      const outcome = await runBoundedTx(async (tx) => {
        const [subjectSnap, shardSnap] = await Promise.all([
          tx.get(subjectRef),
          tx.get(shardRef),
        ]);
        const subjectCount = Number(subjectSnap.data()?.count ?? 0);
        // If subject exceeds cap, reject immediately with 0 spillover retries and 0 writes
        if (subjectCount >= subjectLimit) {
          return { kind: "subject_limited" as const };
        }
        const shardCount = Number(shardSnap.data()?.count ?? 0);
        if (shardCount >= shardCap) {
          return { kind: "shard_full" as const };
        }

        tx.set(
          subjectRef,
          {
            count: subjectCount + 1,
            scope: params.scope,
            bucket: hourBucket,
            windowStart: nowTs,
            ttlAt,
            updatedAt: nowTs,
          },
          { merge: true }
        );
        tx.set(
          shardRef,
          {
            count: shardCount + 1,
            scope: params.scope,
            bucket: hourBucket,
            shardIndex: shardIdx,
            windowStart: nowTs,
            ttlAt,
            updatedAt: nowTs,
          },
          { merge: true }
        );
        return { kind: "allowed" as const };
      });

      if (outcome.kind === "subject_limited") {
        return buildRejectResult({
          status: 429,
          code: subjectRejectCode,
          error: "Hourly rate limit exceeded. Please try again later.",
          retryAfterSeconds: hourRetryAfter,
          attempts: totalTxAttempts,
        });
      }

      if (outcome.kind === "shard_full") {
        LOCAL_FULL_SHARD_CACHE.set(shardDocId, nowMs + LOCAL_SHARD_FULL_TTL_MS);
        continue;
      }

      return {
        allowed: true,
        status: 200,
        headers: { ...RATE_LIMIT_NO_STORE_HEADERS },
        attempts: totalTxAttempts,
      };
    }

    // All 4 shards saturated -> GLOBAL_CAP_REACHED
    return buildRejectResult({
      status: 429,
      code: "GLOBAL_CAP_REACHED",
      error: "Service is currently at capacity. Please try again shortly.",
      retryAfterSeconds: hourRetryAfter,
      attempts: totalTxAttempts,
    });
  } catch (err: unknown) {
    const elapsedMs = Date.now() - startedAtMs;
    const message = err instanceof Error ? err.message : String(err);

    if (isGrpcAbortedError(err)) {
      console.warn({
        event: "RATE_LIMIT_TX_CONTENTION",
        scope: params.scope,
        elapsedMs,
        attempts: totalTxAttempts,
        error: message,
      });
      return buildRejectResult({
        status: 429,
        code: "RATE_LIMIT_CONTENTION",
        error: "Rate limiter busy under high concurrency. Please retry shortly.",
        retryAfterSeconds: 2,
        attempts: totalTxAttempts,
      });
    }

    console.error({
      event: "RATE_LIMIT_STORAGE_FAILURE",
      scope: params.scope,
      elapsedMs,
      attempts: totalTxAttempts,
      error: message,
    });
    return buildRejectResult({
      status: 503,
      code: "QUOTA_CHECK_FAILED",
      error: "Service temporarily unable to verify request quota.",
      retryAfterSeconds: null,
      attempts: totalTxAttempts,
    });
  }
}

export type BoundedJsonBodyResult =
  | { ok: true; body: Record<string, unknown>; rawByteLength: number }
  | {
      ok: false;
      status: 413 | 400;
      code: "PAYLOAD_TOO_LARGE" | "INVALID_JSON";
      error: string;
      response: NextResponse;
    };

/**
 * Reads and parses a JSON request body while strictly enforcing a byte limit
 * (default 16 KiB) across both Content-Length and chunked transfer encoding (AUD-18b).
 */
export async function readBoundedJsonBody(
  request: NextRequest | Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
  options?: { allowEmpty?: boolean }
): Promise<BoundedJsonBodyResult> {
  const payloadTooLarge = (): BoundedJsonBodyResult => ({
    ok: false,
    status: 413,
    code: "PAYLOAD_TOO_LARGE",
    error: "Payload too large",
    response: NextResponse.json(
      { error: "Payload too large", code: "PAYLOAD_TOO_LARGE" },
      { status: 413, headers: RATE_LIMIT_NO_STORE_HEADERS }
    ),
  });

  const invalidJson = (): BoundedJsonBodyResult => ({
    ok: false,
    status: 400,
    code: "INVALID_JSON",
    error: "Invalid JSON body",
    response: NextResponse.json(
      { error: "Invalid JSON body", code: "INVALID_JSON" },
      { status: 400, headers: RATE_LIMIT_NO_STORE_HEADERS }
    ),
  });

  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const parsedLength = Number.parseInt(rawContentLength.trim(), 10);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return payloadTooLarge();
    }
  }

  let bytes: Uint8Array;
  try {
    if (request.body && typeof request.body.getReader === "function") {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return payloadTooLarge();
          }
          chunks.push(value);
        }
      }

      bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      const text = await request.text();
      const buf = Buffer.from(text, "utf8");
      if (buf.byteLength > maxBytes) {
        return payloadTooLarge();
      }
      bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  } catch {
    return invalidJson();
  }

  if (bytes.byteLength > maxBytes) {
    return payloadTooLarge();
  }

  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (!text.trim()) {
    if (options?.allowEmpty) {
      return { ok: true, body: {}, rawByteLength: bytes.byteLength };
    }
    return invalidJson();
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return invalidJson();
    }
    return {
      ok: true,
      body: parsed as Record<string, unknown>,
      rawByteLength: bytes.byteLength,
    };
  } catch {
    return invalidJson();
  }
}
