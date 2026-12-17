import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  BACKLOG_EVAL_LIMIT,
  evaluateDispatchBottlenecks,
  resolveAlertLock,
} from "../alerts";

vi.mock("firebase-admin/firestore", () => ({
  Timestamp: {
    now: () => ({
      _seconds: Math.floor(Date.now() / 1000),
      _nanoseconds: 0,
      toMillis: () => Date.now(),
    }),
    fromMillis: (ms: number) => ({
      _seconds: Math.floor(ms / 1000),
      _nanoseconds: 0,
      toMillis: () => ms,
    }),
  },
}));

type DocMap = Record<string, Record<string, unknown> | undefined>;

function cloneDeep<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function toMs(v: unknown): number {
  if (typeof v === "number") return v;
  if (v && typeof v === "object") {
    const obj = v as { toMillis?: () => number; _seconds?: number };
    if (typeof obj.toMillis === "function") return obj.toMillis();
    if (typeof obj._seconds === "number") return obj._seconds * 1000;
  }
  return 0;
}

describe("Batch 5 alerts.ts — 50/51 backlog truncation, transactional dedup, escalation & auto-resolution", () => {
  let collections: Record<string, DocMap>;
  let autoIdSeq: number;
  let txLock: Promise<void>;

  function makeQuery(
    colName: string,
    filters: Array<[string, unknown]> = [],
    orderField?: string,
    limitCount?: number
  ) {
    return {
      where: (f: string, _op: string, v: unknown) =>
        makeQuery(colName, [...filters, [f, v]], orderField, limitCount),
      orderBy: (f: string) => makeQuery(colName, filters, f, limitCount),
      limit: (n: number) => makeQuery(colName, filters, orderField, n),
      get: async () => {
        const map = collections[colName] ?? {};
        let entries = Object.entries(map).filter(
          ([, d]) => d && filters.every(([f, v]) => d[f] === v)
        );
        if (orderField) {
          entries.sort((a, b) => toMs(a[1]?.[orderField]) - toMs(b[1]?.[orderField]));
        }
        if (typeof limitCount === "number") {
          entries = entries.slice(0, limitCount);
        }
        const docs = entries.map(([id, d]) => ({
          id,
          data: () => cloneDeep(d!),
        }));
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
  }

  function makeDb() {
    return {
      collection: (colName: string) => ({
        doc: (docId?: string) => ({
          __col: colName,
          id: docId ?? `inc_${++autoIdSeq}`,
          get: async () => {
            if (!docId) return { exists: false, id: "", data: () => undefined };
            const d = collections[colName]?.[docId];
            return {
              exists: Boolean(d),
              id: docId,
              data: () => (d ? cloneDeep(d) : undefined),
            };
          },
        }),
        where: (f: string, _op: string, v: unknown) => makeQuery(colName, [[f, v]]),
      }),
      runTransaction: async <T,>(callback: (tx: unknown) => Promise<T>): Promise<T> => {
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
              return {
                exists: Boolean(d),
                id: ref.id,
                data: () => (d ? cloneDeep(d) : undefined),
              };
            },
            set: (
              ref: { __col: string; id: string },
              payload: Record<string, unknown>,
              options?: { merge?: boolean }
            ) => {
              staged.push(() => {
                collections[ref.__col] ??= {};
                const prevDoc = options?.merge ? collections[ref.__col][ref.id] ?? {} : {};
                collections[ref.__col][ref.id] = { ...cloneDeep(prevDoc), ...cloneDeep(payload) };
              });
            },
            update: (ref: { __col: string; id: string }, payload: Record<string, unknown>) => {
              staged.push(() => {
                collections[ref.__col] ??= {};
                const cur = collections[ref.__col][ref.id];
                if (cur) {
                  collections[ref.__col][ref.id] = { ...cur, ...cloneDeep(payload) };
                }
              });
            },
          };

          const result = await callback(tx);
          for (const commit of staged) commit();
          return result;
        } finally {
          release();
        }
      },
    } as unknown as Parameters<typeof evaluateDispatchBottlenecks>[0];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    autoIdSeq = 0;
    txLock = Promise.resolve();
    collections = {
      dispatchConfig: {
        global: {
          heartbeatIntervalSeconds: 60,
          offlineThresholdSeconds: 150,
          staleThresholdSeconds: 30,
          priorityWeights: {
            readyWaitWarnMin: 8,
            readyWaitCritMin: 15,
          },
        },
      },
      orders: {},
      riderStates: {},
      activeAlertLocks: {},
      incidents: {},
    };
  });

  it("1. exactly 50 ready records => backlogTruncated = false and no DISPATCH_BACKLOG_TRUNCATED incident", async () => {
    const nowMs = 1_700_000_000_000;
    for (let i = 1; i <= 50; i += 1) {
      collections.orders[`ready-${String(i).padStart(3, "0")}`] = {
        merchantId: "merchant-1",
        status: "ready",
        riderId: null,
        createdAt: { _seconds: Math.floor((nowMs - (100 - i) * 1000) / 1000) },
        readyAt: { _seconds: Math.floor((nowMs - 2 * 60_000) / 1000) }, // 2m wait (< 8m warn)
      };
    }

    const summary = await evaluateDispatchBottlenecks(makeDb(), nowMs);
    expect(summary.evaluatedReadyCount).toBe(50);
    expect(summary.readyTruncated).toBe(false);
    expect(summary.transitTruncated).toBe(false);
    expect(summary.backlogTruncated).toBe(false);
    expect(summary.alertsTriggered).toBe(0);
    expect(collections.activeAlertLocks["platform:backlog_truncated:ready"]).toBeUndefined();
    expect(Object.keys(collections.incidents)).toHaveLength(0);
  });

  it("2. 51 ready records => backlogTruncated = true (CRITICAL) and only first 50 participate in normal evaluation", async () => {
    const nowMs = 1_700_000_000_000;
    // First 50 orders are fresh (2m ready wait, below warn threshold)
    for (let i = 1; i <= 50; i += 1) {
      collections.orders[`ready-${String(i).padStart(3, "0")}`] = {
        merchantId: "merchant-1",
        status: "ready",
        riderId: null,
        createdAt: { _seconds: Math.floor((nowMs - (500 - i) * 1000) / 1000) },
        readyAt: { _seconds: Math.floor((nowMs - 2 * 60_000) / 1000) },
      };
    }
    // 51st (newest by createdAt) has a 20m readyAt wait — must NOT be evaluated because only first 50 are evaluated!
    collections.orders["ready-051"] = {
      merchantId: "merchant-1",
      status: "ready",
      riderId: null,
      createdAt: { _seconds: Math.floor(nowMs / 1000) },
      readyAt: { _seconds: Math.floor((nowMs - 20 * 60_000) / 1000) },
    };

    const summary = await evaluateDispatchBottlenecks(makeDb(), nowMs);
    expect(summary.evaluatedReadyCount).toBe(BACKLOG_EVAL_LIMIT);
    expect(summary.readyTruncated).toBe(true);
    expect(summary.transitTruncated).toBe(false);
    expect(summary.backlogTruncated).toBe(true);
    expect(summary.alertsTriggered).toBe(1);

    const lock = collections.activeAlertLocks["platform:backlog_truncated:ready"];
    expect(lock?.status).toBe("active");
    expect(lock?.severity).toBe("CRITICAL");
    expect(lock?.failureId).toBe("DISPATCH_BACKLOG_TRUNCATED");
    // 51st record was NOT evaluated for normal per-order alerts
    expect(collections.activeAlertLocks["ready_unclaimed:ready-051"]).toBeUndefined();
    expect(Object.keys(collections.incidents)).toHaveLength(1);
    expect(Object.values(collections.incidents)[0]?.severity).toBe("CRITICAL");
  });

  it("3. more than 51 records (60 ready orders) => backlogTruncated = true and evaluatedReadyCount = 50", async () => {
    const nowMs = 1_700_000_000_000;
    for (let i = 1; i <= 60; i += 1) {
      collections.orders[`ready-${String(i).padStart(3, "0")}`] = {
        merchantId: "merchant-1",
        status: "ready",
        riderId: null,
        createdAt: { _seconds: Math.floor((nowMs - (1000 - i) * 1000) / 1000) },
        readyAt: { _seconds: Math.floor((nowMs - 1 * 60_000) / 1000) },
      };
    }

    const summary = await evaluateDispatchBottlenecks(makeDb(), nowMs);
    expect(summary.evaluatedReadyCount).toBe(50);
    expect(summary.readyTruncated).toBe(true);
    expect(summary.backlogTruncated).toBe(true);
    expect(collections.activeAlertLocks["platform:backlog_truncated:ready"]?.status).toBe("active");
  });

  it("4. independent truncation of out_for_delivery query (5 ready + 51 transit) and auto-resolve when dropping to 50", async () => {
    const nowMs = 1_700_000_000_000;
    collections.riderStates["rider-online"] = {
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: { _seconds: Math.floor((nowMs - 10_000) / 1000) },
    };

    for (let i = 1; i <= 5; i += 1) {
      collections.orders[`ready-${i}`] = {
        merchantId: "merchant-1",
        status: "ready",
        riderId: null,
        createdAt: { _seconds: Math.floor((nowMs - (100 - i) * 1000) / 1000) },
        readyAt: { _seconds: Math.floor((nowMs - 60_000) / 1000) },
      };
    }
    for (let i = 1; i <= 51; i += 1) {
      collections.orders[`transit-${String(i).padStart(3, "0")}`] = {
        merchantId: "merchant-1",
        status: "out_for_delivery",
        riderId: "rider-online",
        createdAt: { _seconds: Math.floor((nowMs - (500 - i) * 1000) / 1000) },
      };
    }

    const db = makeDb();
    const first = await evaluateDispatchBottlenecks(db, nowMs);
    expect(first.readyTruncated).toBe(false);
    expect(first.transitTruncated).toBe(true);
    expect(first.backlogTruncated).toBe(true);
    expect(first.evaluatedTransitCount).toBe(50);
    expect(collections.activeAlertLocks["platform:backlog_truncated:ready"]).toBeUndefined();
    expect(collections.activeAlertLocks["platform:backlog_truncated:out_for_delivery"]?.severity).toBe(
      "CRITICAL"
    );

    // Drop transit count from 51 to 50 -> truncation lock & incident must auto-resolve!
    delete collections.orders["transit-051"];
    const second = await evaluateDispatchBottlenecks(db, nowMs + 60_000);
    expect(second.transitTruncated).toBe(false);
    expect(second.backlogTruncated).toBe(false);
    expect(second.locksResolved).toBe(1);
    const resolvedLock = collections.activeAlertLocks["platform:backlog_truncated:out_for_delivery"];
    expect(resolvedLock?.status).toBe("resolved");
    const incId = String(resolvedLock?.incidentId);
    expect(collections.incidents[incId]?.status).toBe("resolved");
  });

  it("5. concurrent evaluator calls do not create duplicate incidents under activeAlertLocks dedup", async () => {
    const nowMs = 1_700_000_000_000;
    collections.orders["ord-slow"] = {
      merchantId: "merchant-1",
      status: "ready",
      riderId: null,
      createdAt: { _seconds: Math.floor((nowMs - 20 * 60_000) / 1000) },
      readyAt: { _seconds: Math.floor((nowMs - 10 * 60_000) / 1000) }, // 10m -> WARN
    };

    const db = makeDb();
    const [r1, r2, r3] = await Promise.all([
      evaluateDispatchBottlenecks(db, nowMs),
      evaluateDispatchBottlenecks(db, nowMs),
      evaluateDispatchBottlenecks(db, nowMs),
    ]);

    expect(r1.alertsTriggered + r2.alertsTriggered + r3.alertsTriggered).toBe(1);
    expect(Object.keys(collections.incidents)).toHaveLength(1);
    expect(Object.values(collections.incidents)[0]?.severity).toBe("WARN");
  });

  it("6. escalates WARN -> CRITICAL during cooldown without creating a duplicate incident, and auto-resolves linked incident", async () => {
    const baseMs = 1_700_000_000_000;
    collections.orders["ord-esc"] = {
      merchantId: "merchant-1",
      status: "ready",
      riderId: null,
      createdAt: { _seconds: Math.floor((baseMs - 15 * 60_000) / 1000) },
      readyAt: { _seconds: Math.floor((baseMs - 10 * 60_000) / 1000) }, // 10m -> WARN
    };

    const db = makeDb();
    const run1 = await evaluateDispatchBottlenecks(db, baseMs);
    expect(run1.alertsTriggered).toBe(1);
    expect(Object.keys(collections.incidents)).toHaveLength(1);
    const incId = String(collections.activeAlertLocks["ready_unclaimed:ord-esc"]?.incidentId);
    expect(collections.incidents[incId]?.severity).toBe("WARN");

    // 2 minutes later (12m wait, still WARN, still within 15m cooldown) -> deduplicated
    const run2 = await evaluateDispatchBottlenecks(db, baseMs + 2 * 60_000);
    expect(run2.alertsTriggered).toBe(0);
    expect(Object.keys(collections.incidents)).toHaveLength(1);

    // 6 minutes after baseMs (16m wait >= 15m critMin, still inside 15m cooldown!) -> MUST escalate WARN -> CRITICAL
    const run3 = await evaluateDispatchBottlenecks(db, baseMs + 6 * 60_000);
    expect(run3.alertsTriggered).toBe(1);
    expect(Object.keys(collections.incidents)).toHaveLength(1);
    expect(collections.incidents[incId]?.severity).toBe("CRITICAL");
    expect(collections.activeAlertLocks["ready_unclaimed:ord-esc"]?.severity).toBe("CRITICAL");

    // Auto-resolution closes both lock and linked incident
    const resolved = await resolveAlertLock(
      db,
      "ready_unclaimed:ord-esc",
      "hotel-admin-1",
      "Assigned to rider"
    );
    expect(resolved).toBe(true);
    expect(collections.activeAlertLocks["ready_unclaimed:ord-esc"]?.status).toBe("resolved");
    expect(collections.incidents[incId]?.status).toBe("resolved");
    expect(collections.incidents[incId]?.resolutionReason).toBe("Assigned to rider");
  });
});
