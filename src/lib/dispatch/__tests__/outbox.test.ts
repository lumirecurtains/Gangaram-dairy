import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCreateNotification = vi.fn();
const mockCreateNotificationOrThrow = vi.fn();

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
  createNotificationOrThrow: (...args: unknown[]) => mockCreateNotificationOrThrow(...args),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
    increment: (n: number) => ({ __inc: n }),
  },
  Timestamp: {
    now: () => {
      const ms = Date.now();
      return { _seconds: Math.floor(ms / 1000), _nanoseconds: 0, toMillis: () => ms };
    },
    fromMillis: (ms: number) => ({
      _seconds: Math.floor(ms / 1000),
      _nanoseconds: 0,
      toMillis: () => ms,
    }),
  },
  getFirestore: () => ({}),
}));

import {
  MAX_OUTBOX_ATTEMPTS,
  OUTBOX_SLA_DEDUP_KEY,
  OUTBOX_SWEEP_BATCH_LIMIT,
  MAX_SWEEP_PASSES,
  completeOutboxJobTx,
  evaluateOutboxWorkerHeartbeat,
  failOutboxJobTx,
  markOutboxJobDeadLetterTx,
  processOutboxJobWithLease,
  sweepDispatchOutboxRetries,
} from "../outbox";

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function toSortableMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === "object" && "_seconds" in (val as Record<string, unknown>)) {
    return Number((val as { _seconds: number })._seconds) * 1000;
  }
  return 0;
}

function applyUpdate(doc: Record<string, unknown>, payload: Record<string, unknown>) {
  for (const [k, v] of Object.entries(payload)) {
    if (v && typeof v === "object" && "__inc" in (v as Record<string, unknown>)) {
      doc[k] = Number(doc[k] ?? 0) + Number((v as { __inc: number }).__inc);
    } else {
      doc[k] = cloneDeep(v);
    }
  }
}

describe("F-003 outbox.ts — Regression, Multipass (AUD-11), Lease Fencing (AUD-13) & Heartbeat (AUD-07)", () => {
  let collections: Record<string, Record<string, Record<string, unknown>>>;
  let txLock: Promise<void>;
  let autoSeq: number;

  function makeDb() {
    return {
      collection: (colName: string) => ({
        doc: (id?: string) => {
          const docId = id ?? `auto_${++autoSeq}`;
          return {
            __col: colName,
            id: docId,
            get: async () => {
              const d = collections[colName]?.[docId];
              return { exists: Boolean(d), id: docId, data: () => (d ? cloneDeep(d) : undefined) };
            },
            update: async (payload: Record<string, unknown>) => {
              if (collections[colName]?.[docId]) {
                applyUpdate(collections[colName][docId], payload);
              }
            },
            set: async (payload: Record<string, unknown>, opts?: { merge?: boolean }) => {
              collections[colName] ??= {};
              if (opts?.merge && collections[colName][docId]) {
                applyUpdate(collections[colName][docId], payload);
              } else {
                collections[colName][docId] = cloneDeep(payload);
              }
            },
          };
        },
        where: (_f: string, _op: string, statusVal: unknown) => ({
          orderBy: (orderField: string) => ({
            limit: (n: number) => ({
              get: async () => {
                const map = collections[colName] ?? {};
                const matched = Object.entries(map)
                  .filter(([, d]) => d.status === statusVal)
                  .sort(([, a], [, b]) => toSortableMs(a[orderField]) - toSortableMs(b[orderField]))
                  .slice(0, n)
                  .map(([id, d]) => ({ id, data: () => cloneDeep(d) }));
                return { empty: matched.length === 0, size: matched.length, docs: matched };
              },
            }),
          }),
        }),
      }),
      runTransaction: async <T,>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
        const prev = txLock;
        let release!: () => void;
        txLock = new Promise<void>((res) => {
          release = res;
        });
        await prev;

        try {
          const staged: Array<() => void> = [];
          const tx = {
            get: async (ref: { __col: string; id: string }) => {
              await Promise.resolve();
              const d = collections[ref.__col]?.[ref.id];
              return { exists: Boolean(d), id: ref.id, data: () => (d ? cloneDeep(d) : undefined) };
            },
            update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
              staged.push(() => {
                if (collections[ref.__col]?.[ref.id]) {
                  applyUpdate(collections[ref.__col][ref.id], payload);
                }
              });
            },
            set: (
              ref: { __col: string; id: string },
              payload: Record<string, unknown>,
              opts?: { merge?: boolean }
            ) => {
              staged.push(() => {
                collections[ref.__col] ??= {};
                if (opts?.merge && collections[ref.__col][ref.id]) {
                  applyUpdate(collections[ref.__col][ref.id], payload);
                } else {
                  collections[ref.__col][ref.id] = cloneDeep(payload);
                }
              });
            },
          };
          const res = await cb(tx);
          for (const fn of staged) fn();
          return res;
        } finally {
          release();
        }
      },
    } as unknown as Parameters<typeof sweepDispatchOutboxRetries>[0];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateNotification.mockReset();
    mockCreateNotification.mockResolvedValue(undefined);
    mockCreateNotificationOrThrow.mockReset();
    mockCreateNotificationOrThrow.mockResolvedValue(undefined);
    txLock = Promise.resolve();
    autoSeq = 0;
    collections = {
      dispatchOutbox: {},
      activeAlertLocks: {},
      incidents: {},
      auditLogs: {},
      systemMeta: {},
    };
  });

  function seedPendingJob(id: string, nowMs: number, overrides: Record<string, unknown> = {}) {
    collections.dispatchOutbox[id] = {
      eventId: id,
      type: "notification",
      status: "pending",
      attempts: 0,
      leaseId: null,
      leaseVersion: 0,
      nextRetryAt: null,
      processingUntil: null,
      createdAt: { _seconds: Math.floor((nowMs - 60_000) / 1000) },
      notificationPayload: {
        userId: "user-1",
        type: "refund.completed",
        title: "Refund Completed",
        body: "Test",
        link: "/order/1",
      },
      ...overrides,
    };
  }

  it("skips items whose nextRetryAt has not elapsed yet", async () => {
    const nowMs = 1_700_000_000_000;
    seedPendingJob("evt-future", nowMs, {
      attempts: 1,
      nextRetryAt: { _seconds: Math.floor((nowMs + 120_000) / 1000) },
    });

    const summary = await sweepDispatchOutboxRetries(makeDb(), nowMs);
    expect(summary.scannedCount).toBe(1);
    expect(summary.attemptedCount).toBe(0);
    expect(mockCreateNotificationOrThrow).not.toHaveBeenCalled();
  });

  it("uses processingUntil lease to prevent concurrent two-worker double-sends", async () => {
    const nowMs = 1_700_000_000_000;
    seedPendingJob("evt-race", nowMs);

    mockCreateNotificationOrThrow.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 25))
    );

    const db = makeDb();
    const [s1, s2] = await Promise.all([
      sweepDispatchOutboxRetries(db, nowMs),
      sweepDispatchOutboxRetries(db, nowMs),
    ]);

    expect(s1.sentCount + s2.sentCount).toBe(1);
    expect(s1.attemptedCount + s2.attemptedCount).toBe(1);
    expect(mockCreateNotificationOrThrow).toHaveBeenCalledTimes(1);
    expect(collections.dispatchOutbox["evt-race"].status).toBe("sent");
    expect(collections.dispatchOutbox["evt-race"].attempts).toBe(1);
    expect(collections.dispatchOutbox["evt-race"].processingUntil).toBeNull();
  });

  it("applies exponential backoff (1, 2, 4, 8 min) on failures and moves exhausted items to dead_letter at 5 attempts", async () => {
    const baseMs = 1_700_000_000_000;
    seedPendingJob("evt-fail", baseMs);
    mockCreateNotificationOrThrow.mockRejectedValue(new Error("Downstream timeout"));

    const db = makeDb();
    const expectedBackoffMin = [1, 2, 4, 8];

    let curMs = baseMs;
    for (let attempt = 0; attempt < MAX_OUTBOX_ATTEMPTS; attempt += 1) {
      const res = await sweepDispatchOutboxRetries(db, curMs);
      expect(res.attemptedCount).toBe(1);
      expect(res.failedCount).toBe(1);

      if (attempt < MAX_OUTBOX_ATTEMPTS - 1) {
        expect(collections.dispatchOutbox["evt-fail"].status).toBe("pending");
        expect(collections.dispatchOutbox["evt-fail"].attempts).toBe(attempt + 1);
        const nextRetrySec = (
          collections.dispatchOutbox["evt-fail"].nextRetryAt as { _seconds: number }
        )._seconds;
        const expectedSec = Math.floor((curMs + expectedBackoffMin[attempt] * 60_000) / 1000);
        expect(nextRetrySec).toBe(expectedSec);
        curMs = (nextRetrySec + 1) * 1000;
      } else {
        expect(collections.dispatchOutbox["evt-fail"].status).toBe("dead_letter");
        expect(collections.dispatchOutbox["evt-fail"].attempts).toBe(MAX_OUTBOX_ATTEMPTS);
        expect(collections.dispatchOutbox["evt-fail"].nextRetryAt).toBeNull();
        expect(res.deadLetteredCount).toBe(1);
      }
    }

    const finalSweep = await sweepDispatchOutboxRetries(db, curMs + 3_600_000);
    expect(finalSweep.scannedCount).toBe(0);
    expect(mockCreateNotificationOrThrow).toHaveBeenCalledTimes(MAX_OUTBOX_ATTEMPTS);
  });

  it("requeues notification job (status: pending, attempts: 1, nextRetryAt set) when createNotificationOrThrow fails instead of false sent", async () => {
    const nowMs = 1_700_000_000_000;
    seedPendingJob("evt-write-err", nowMs);
    mockCreateNotificationOrThrow.mockRejectedValueOnce(new Error("Firestore unavailable"));

    const outcome = await processOutboxJobWithLease(makeDb(), "evt-write-err", nowMs);
    expect(outcome).toEqual({ kind: "failed" });
    expect(collections.dispatchOutbox["evt-write-err"].status).toBe("pending");
    expect(collections.dispatchOutbox["evt-write-err"].attempts).toBe(1);
    expect(collections.dispatchOutbox["evt-write-err"].nextRetryAt).toBeDefined();
    expect(collections.dispatchOutbox["evt-write-err"].lastError).toBe("Firestore unavailable");
  });

  it("AUD-11: drains 60 due jobs in 3 bounded passes (hasMore: false) and caps 80 due jobs at 75 (3x25, hasMore: true)", async () => {
    expect(OUTBOX_SWEEP_BATCH_LIMIT).toBe(25);
    expect(MAX_SWEEP_PASSES).toBe(3);

    const nowMs = 1_700_000_000_000;
    for (let i = 0; i < 60; i++) {
      seedPendingJob(`job60_${String(i).padStart(2, "0")}`, nowMs);
    }

    const res60 = await sweepDispatchOutboxRetries(makeDb(), nowMs);
    expect(res60.sentCount).toBe(60);
    expect(res60.passesExecuted).toBe(3);
    expect(res60.hasMore).toBe(false);

    collections.dispatchOutbox = {};
    for (let i = 0; i < 80; i++) {
      seedPendingJob(`job80_${String(i).padStart(2, "0")}`, nowMs);
    }

    const res80 = await sweepDispatchOutboxRetries(makeDb(), nowMs);
    expect(res80.sentCount).toBe(75);
    expect(res80.passesExecuted).toBe(3);
    expect(res80.hasMore).toBe(true);
  });

  it("AUD-11 false-clear guard: raises 15m SLA breach and NEVER clears lock while hasMore or backed-off >15m job remains", async () => {
    const nowMs = 1_700_000_000_000;
    seedPendingJob("job-stale-backoff", nowMs, {
      createdAt: { _seconds: Math.floor((nowMs - 20 * 60_000) / 1000) },
      nextRetryAt: { _seconds: Math.floor((nowMs + 5 * 60_000) / 1000) },
    });

    const db = makeDb();
    const res1 = await sweepDispatchOutboxRetries(db, nowMs);
    expect(res1.slaBreached).toBe(true);
    expect(res1.remainingStalePendingCount).toBe(1);
    expect(res1.oldestPendingAgeMs).toBeGreaterThanOrEqual(20 * 60_000);
    expect(collections.activeAlertLocks[OUTBOX_SLA_DEDUP_KEY]?.status).toBe("active");

    const res2 = await sweepDispatchOutboxRetries(db, nowMs + 10_000);
    expect(res2.slaBreached).toBe(true);
    expect(collections.activeAlertLocks[OUTBOX_SLA_DEDUP_KEY]?.status).toBe("active");

    collections.dispatchOutbox = {};
    for (let i = 0; i < 80; i++) {
      seedPendingJob(`fresh_${i}`, nowMs);
    }
    const res3 = await sweepDispatchOutboxRetries(db, nowMs);
    expect(res3.hasMore).toBe(true);
    expect(collections.activeAlertLocks[OUTBOX_SLA_DEDUP_KEY]?.status).toBe("active");

    const res4 = await sweepDispatchOutboxRetries(db, nowMs);
    expect(res4.hasMore).toBe(false);
    expect(res4.remainingStalePendingCount).toBe(0);
    expect(collections.activeAlertLocks[OUTBOX_SLA_DEDUP_KEY]?.status).toBe("resolved");
  });

  it("AUD-13: Worker A (L1, v1) expires, Worker B reclaims (L2, v2) and completes sent; Worker A late complete/fail/dead-letter are all fenced with Worker B untouched", async () => {
    const t0 = 1_700_000_000_000;
    // Worker A holds (L1, v1) which expires before t1
    seedPendingJob("evt-lease", t0, {
      leaseId: "L1",
      leaseVersion: 1,
      processingUntil: { _seconds: Math.floor((t0 + 60_000) / 1000) },
    });

    const db = makeDb();
    const t1 = t0 + 65_000; // L1 is now expired

    // Worker B reclaims (L2, v2) and completes "sent"
    const workerBRes = await processOutboxJobWithLease(db, "evt-lease", t1);
    expect(workerBRes).toEqual({ kind: "sent" });
    expect(collections.dispatchOutbox["evt-lease"].status).toBe("sent");
    expect(collections.dispatchOutbox["evt-lease"].leaseVersion).toBe(2);
    expect(collections.dispatchOutbox["evt-lease"].attempts).toBe(1);

    // Worker A wakes up late and tries complete / fail / dead-letter with stale (L1, v1)
    expect(
      await completeOutboxJobTx(db, {
        jobId: "evt-lease",
        leaseId: "L1",
        leaseVersion: 1,
        nowMs: t1 + 1_000,
      })
    ).toEqual({ kind: "stale_lease_fenced" });

    expect(
      await failOutboxJobTx(db, {
        jobId: "evt-lease",
        leaseId: "L1",
        leaseVersion: 1,
        errorMessage: "late err from A",
        nowMs: t1 + 1_000,
      })
    ).toEqual({ kind: "stale_lease_fenced" });

    expect(
      await markOutboxJobDeadLetterTx(db, {
        jobId: "evt-lease",
        leaseId: "L1",
        leaseVersion: 1,
        reason: "late dlq from A",
        nowMs: t1 + 1_000,
      })
    ).toEqual({ kind: "stale_lease_fenced" });

    // Worker B's committed state remains completely untouched
    expect(collections.dispatchOutbox["evt-lease"].status).toBe("sent");
    expect(collections.dispatchOutbox["evt-lease"].leaseVersion).toBe(2);
    expect(collections.dispatchOutbox["evt-lease"].attempts).toBe(1);
    expect(collections.auditLogs["outbox_dead_letter_evt-lease"]).toBeUndefined();
    expect(collections.incidents["outbox_dead_letter_evt-lease"]).toBeUndefined();
  });

  it("atomically writes dead_letter + auditLogs + incidents on exhaustion and dispatches alert_lock_resolution jobs", async () => {
    const baseMs = 1_700_000_000_000;
    seedPendingJob("evt-exhaust", baseMs, { attempts: MAX_OUTBOX_ATTEMPTS - 1 });
    mockCreateNotificationOrThrow.mockRejectedValueOnce(new Error("Permanent failure"));

    const db = makeDb();
    const failRes = await sweepDispatchOutboxRetries(db, baseMs);
    expect(failRes.deadLetteredCount).toBe(1);
    expect(collections.dispatchOutbox["evt-exhaust"].status).toBe("dead_letter");
    expect(collections.dispatchOutbox["evt-exhaust"].deadLetteredAt).toBeDefined();
    expect(collections.auditLogs["outbox_dead_letter_evt-exhaust"]).toBeDefined();
    expect(collections.incidents["outbox_dead_letter_evt-exhaust"]).toMatchObject({
      failureId: "OUTBOX_DELIVERY_DEGRADED",
      severity: "CRITICAL",
      status: "open",
    });

    collections.activeAlertLocks["rider_offline:ord-9"] = {
      status: "active",
      dedupKey: "rider_offline:ord-9",
      incidentId: "inc-9",
    };
    collections.incidents["inc-9"] = { status: "open" };
    collections.dispatchOutbox["refund_alerts_ord-9_rfnd1"] = {
      eventId: "refund_alerts_ord-9_rfnd1",
      type: "alert_lock_resolution",
      status: "pending",
      attempts: 0,
      leaseId: null,
      leaseVersion: 0,
      nextRetryAt: null,
      processingUntil: null,
      createdAt: { _seconds: Math.floor(baseMs / 1000) },
      alertResolutionPayload: {
        orderId: "ord-9",
        actorUid: "super-1",
        prefixes: ["ready_unclaimed", "rider_offline", "handoff_stuck"],
        reason: "Order refunded",
      },
    };

    const alertRes = await sweepDispatchOutboxRetries(db, baseMs);
    expect(alertRes.sentCount).toBe(1);
    expect(collections.dispatchOutbox["refund_alerts_ord-9_rfnd1"].status).toBe("sent");
    expect(collections.activeAlertLocks["rider_offline:ord-9"].status).toBe("resolved");
    expect(collections.incidents["inc-9"].status).toBe("resolved");
  });

  it("AUD-07: evaluateOutboxWorkerHeartbeat reports missing, stale (>15m), and healthy (<=15m)", async () => {
    const nowMs = 1_700_000_000_000;
    const db = makeDb();

    expect(await evaluateOutboxWorkerHeartbeat(db, nowMs)).toMatchObject({
      outboxWorkerHealthy: false,
      heartbeatAgeMs: null,
      reason: "MISSING_HEARTBEAT",
    });

    collections.systemMeta.dispatchWorkerHeartbeat = {
      lastSuccessAt: { _seconds: Math.floor((nowMs - 20 * 60_000) / 1000) },
    };
    expect(await evaluateOutboxWorkerHeartbeat(db, nowMs)).toMatchObject({
      outboxWorkerHealthy: false,
      reason: "HEARTBEAT_STALE",
    });

    collections.systemMeta.dispatchWorkerHeartbeat = {
      lastSuccessAt: { _seconds: Math.floor((nowMs - 5 * 60_000) / 1000) },
    };
    expect(await evaluateOutboxWorkerHeartbeat(db, nowMs)).toMatchObject({
      outboxWorkerHealthy: true,
      reason: null,
    });
  });
});
