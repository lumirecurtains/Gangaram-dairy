import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCreateNotification = vi.fn();

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TIMESTAMP__",
    increment: (n: number) => ({ __inc: n }),
  },
  Timestamp: {
    fromMillis: (ms: number) => ({
      _seconds: Math.floor(ms / 1000),
      _nanoseconds: 0,
      toMillis: () => ms,
    }),
  },
  getFirestore: () => ({}),
}));

import { MAX_OUTBOX_ATTEMPTS, sweepDispatchOutboxRetries } from "../outbox";

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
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

describe("Batch 5 outbox.ts — sweepDispatchOutboxRetries", () => {
  let outboxDocs: Record<string, Record<string, unknown>>;
  let txLock: Promise<void>;

  function makeDb() {
    return {
      collection: () => ({
        doc: (id: string) => ({
          id,
          update: async (payload: Record<string, unknown>) => {
            if (outboxDocs[id]) {
              applyUpdate(outboxDocs[id], payload);
            }
          },
        }),
        where: (_f: string, _op: string, statusVal: unknown) => ({
          orderBy: () => ({
            limit: (n: number) => ({
              get: async () => {
                const matched = Object.entries(outboxDocs)
                  .filter(([, d]) => d.status === statusVal)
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
            get: async (ref: { id: string }) => {
              await Promise.resolve();
              const d = outboxDocs[ref.id];
              return { exists: Boolean(d), id: ref.id, data: () => (d ? cloneDeep(d) : undefined) };
            },
            update: (ref: { id: string }, payload: Record<string, unknown>) => {
              staged.push(() => {
                if (outboxDocs[ref.id]) {
                  applyUpdate(outboxDocs[ref.id], payload);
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
    txLock = Promise.resolve();
    outboxDocs = {};
  });

  it("skips items whose nextRetryAt has not elapsed yet", async () => {
    const nowMs = 1_700_000_000_000;
    outboxDocs["evt-future"] = {
      status: "pending",
      attempts: 1,
      nextRetryAt: { _seconds: Math.floor((nowMs + 120_000) / 1000) },
      notificationPayload: {
        userId: "user-1",
        type: "rider.assigned",
        title: "Assigned",
        body: "Test",
        link: "/track/1",
      },
    };

    const summary = await sweepDispatchOutboxRetries(makeDb(), nowMs);
    expect(summary.scannedCount).toBe(1);
    expect(summary.attemptedCount).toBe(0);
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });

  it("uses processingUntil lease to prevent concurrent double-sends", async () => {
    const nowMs = 1_700_000_000_000;
    outboxDocs["evt-race"] = {
      status: "pending",
      attempts: 0,
      nextRetryAt: null,
      processingUntil: null,
      notificationPayload: {
        userId: "user-1",
        type: "rider.assigned",
        title: "Assigned",
        body: "Race test",
        link: "/track/1",
      },
    };

    mockCreateNotification.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 25))
    );

    const db = makeDb();
    const [s1, s2] = await Promise.all([
      sweepDispatchOutboxRetries(db, nowMs),
      sweepDispatchOutboxRetries(db, nowMs),
    ]);

    expect(s1.sentCount + s2.sentCount).toBe(1);
    expect(s1.attemptedCount + s2.attemptedCount).toBe(1);
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    expect(outboxDocs["evt-race"].status).toBe("sent");
    expect(outboxDocs["evt-race"].attempts).toBe(1);
    expect(outboxDocs["evt-race"].processingUntil).toBeNull();
  });

  it("applies exponential backoff on failures and moves exhausted items to dead_letter at 5 attempts", async () => {
    const baseMs = 1_700_000_000_000;
    outboxDocs["evt-fail"] = {
      status: "pending",
      attempts: 0,
      nextRetryAt: null,
      processingUntil: null,
      notificationPayload: {
        userId: "user-1",
        type: "rider.assigned",
        title: "Assigned",
        body: "Retry test",
        link: "/track/1",
      },
    };
    mockCreateNotification.mockRejectedValue(new Error("Downstream timeout"));

    const db = makeDb();
    const expectedBackoffMin = [1, 2, 4, 8];

    let curMs = baseMs;
    for (let attempt = 0; attempt < MAX_OUTBOX_ATTEMPTS; attempt += 1) {
      const res = await sweepDispatchOutboxRetries(db, curMs);
      expect(res.attemptedCount).toBe(1);
      expect(res.failedCount).toBe(1);

      if (attempt < MAX_OUTBOX_ATTEMPTS - 1) {
        expect(outboxDocs["evt-fail"].status).toBe("pending");
        expect(outboxDocs["evt-fail"].attempts).toBe(attempt + 1);
        const nextRetrySec = (outboxDocs["evt-fail"].nextRetryAt as { _seconds: number })._seconds;
        const expectedSec = Math.floor((curMs + expectedBackoffMin[attempt] * 60_000) / 1000);
        expect(nextRetrySec).toBe(expectedSec);
        curMs = (nextRetrySec + 1) * 1000;
      } else {
        expect(outboxDocs["evt-fail"].status).toBe("dead_letter");
        expect(outboxDocs["evt-fail"].attempts).toBe(MAX_OUTBOX_ATTEMPTS);
        expect(outboxDocs["evt-fail"].nextRetryAt).toBeNull();
        expect(res.deadLetteredCount).toBe(1);
      }
    }

    // Subsequent sweep ignores dead_letter item
    const finalSweep = await sweepDispatchOutboxRetries(db, curMs + 3_600_000);
    expect(finalSweep.scannedCount).toBe(0);
    expect(mockCreateNotification).toHaveBeenCalledTimes(MAX_OUTBOX_ATTEMPTS);
  });

  it("immediately moves items already at attempts >= 5 to dead_letter without sending", async () => {
    const nowMs = 1_700_000_000_000;
    outboxDocs["evt-exhausted"] = {
      status: "pending",
      attempts: 5,
      nextRetryAt: null,
      notificationPayload: {
        userId: "user-1",
        type: "rider.assigned",
        title: "Assigned",
        body: "Exhausted",
        link: "/track/1",
      },
    };

    const res = await sweepDispatchOutboxRetries(makeDb(), nowMs);
    expect(res.deadLetteredCount).toBe(1);
    expect(res.attemptedCount).toBe(0);
    expect(mockCreateNotification).not.toHaveBeenCalled();
    expect(outboxDocs["evt-exhausted"].status).toBe("dead_letter");
  });
});
