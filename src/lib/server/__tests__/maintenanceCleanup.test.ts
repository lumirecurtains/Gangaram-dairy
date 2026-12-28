import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { FieldPath, Timestamp, type Firestore } from "firebase-admin/firestore";
import { AuthError } from "@/lib/api/verifyAuth";

// ============================================================
// IN-MEMORY FIRESTORE MOCK SUPPORTING collectionGroup, startAfter,
// orderBy(ttlAt, __name__), batch failures, missing index, and tx
// ============================================================

const mockRequireSuperAdmin = vi.fn();
const mockUpsertAlert = vi.fn();

type DocRecord = Record<string, unknown>;

let mockStore = new Map<string, DocRecord>();
let failBatchCommitOnCall: number | null = null;
let batchCommitCallCount = 0;
let simulatePartnerShareMissingIndex = false;
let simulatePermissionDenied = false;

function toMillis(v: unknown): number {
  if (v instanceof Timestamp) return v.toMillis();
  if (v && typeof v === "object" && typeof (v as { toMillis?: () => number }).toMillis === "function") {
    return (v as { toMillis: () => number }).toMillis();
  }
  if (typeof v === "number") return v;
  return 0;
}

interface MockColRef {
  id: string;
  parent: MockDocRef | null;
}

interface MockDocRef {
  id: string;
  path: string;
  parent: MockColRef;
}

function makeDocRef(fullPath: string): MockDocRef {
  const segments = fullPath.split("/");
  // Build nested parent chain accurately for N segments (col/doc/col/doc...)
  function buildCollectionRef(colSegments: string[]): MockColRef {
    const id = colSegments[colSegments.length - 1];
    if (colSegments.length === 1) {
      return { id, parent: null };
    }
    return {
      id,
      parent: buildDocRefObj(colSegments.slice(0, -1)),
    };
  }
  function buildDocRefObj(docSegments: string[]): MockDocRef {
    return {
      id: docSegments[docSegments.length - 1],
      path: docSegments.join("/"),
      parent: buildCollectionRef(docSegments.slice(0, -1)),
    };
  }
  return buildDocRefObj(segments);
}

interface QueryFilter {
  field: string;
  op: string;
  value: unknown;
}

function createQuery(
  source: { kind: "collection"; colName: string } | { kind: "collectionGroup"; groupId: string },
  filters: QueryFilter[] = [],
  orderBys: Array<{ field: string | FieldPath; dir: string }> = [],
  startAfterValues: unknown[] | null = null,
  limitCount?: number
) {
  return {
    where: (field: string, op: string, value: unknown) =>
      createQuery(source, [...filters, { field, op, value }], orderBys, startAfterValues, limitCount),
    orderBy: (field: string | FieldPath, dir = "asc") =>
      createQuery(source, filters, [...orderBys, { field, dir }], startAfterValues, limitCount),
    startAfter: (...vals: unknown[]) =>
      createQuery(source, filters, orderBys, vals, limitCount),
    limit: (n: number) =>
      createQuery(source, filters, orderBys, startAfterValues, n),
    get: async () => {
      if (simulatePermissionDenied) {
        throw Object.assign(new Error("7 PERMISSION_DENIED: Missing permissions"), { code: 7 });
      }
      if (source.kind === "collectionGroup" && source.groupId === "private" && simulatePartnerShareMissingIndex) {
        throw Object.assign(
          new Error("9 FAILED_PRECONDITION: The query requires an index"),
          { code: 9 }
        );
      }

      let entries = Array.from(mockStore.entries()).filter(([docPath]) => {
        const segs = docPath.split("/");
        if (source.kind === "collection") {
          return segs.length === 2 && segs[0] === source.colName;
        }
        // collectionGroup: parent collection segment (segs[segs.length - 2]) === groupId
        return segs.length >= 2 && segs[segs.length - 2] === source.groupId;
      });

      entries = entries.filter(([, data]) =>
        filters.every((f) => {
          const val = data[f.field];
          if (f.op === "==") return val === f.value;
          if (f.op === "<") {
            if (val === undefined || val === null) return false;
            return toMillis(val) < toMillis(f.value);
          }
          return true;
        })
      );

      // Sort by orderBys (supporting Timestamp fields and FieldPath.documentId())
      if (orderBys.length > 0) {
        entries.sort(([pathA, dataA], [pathB, dataB]) => {
          for (const ob of orderBys) {
            let cmp = 0;
            if (typeof ob.field !== "string") {
              cmp = pathA.localeCompare(pathB);
            } else {
              cmp = toMillis(dataA[ob.field]) - toMillis(dataB[ob.field]);
            }
            if (cmp !== 0) return ob.dir === "desc" ? -cmp : cmp;
          }
          return 0;
        });
      }

      // Apply startAfter(ttlAtTs, docRef)
      if (startAfterValues && startAfterValues.length >= 2) {
        const cursorTtlMs = toMillis(startAfterValues[0]);
        const cursorPath = (startAfterValues[1] as { path: string }).path;
        entries = entries.filter(([docPath, data]) => {
          const docTtlMs = toMillis(data.ttlAt);
          if (docTtlMs > cursorTtlMs) return true;
          if (docTtlMs === cursorTtlMs && docPath.localeCompare(cursorPath) > 0) return true;
          return false;
        });
      }

      if (typeof limitCount === "number") {
        entries = entries.slice(0, limitCount);
      }

      const docs = entries.map(([docPath, data]) => ({
        id: docPath.split("/").pop()!,
        ref: makeDocRef(docPath),
        data: () => ({ ...data }),
      }));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  };
}

function createMockDb(): Firestore {
  const db = {
    collection: (colName: string) => ({
      doc: (docId: string) => makeDocRef(`${colName}/${docId}`),
      where: (field: string, op: string, value: unknown) =>
        createQuery({ kind: "collection", colName }, [{ field, op, value }]),
    }),
    collectionGroup: (groupId: string) => ({
      where: (field: string, op: string, value: unknown) =>
        createQuery({ kind: "collectionGroup", groupId }, [{ field, op, value }]),
    }),
    doc: (fullPath: string) => makeDocRef(fullPath),
    batch: () => {
      const deletions: string[] = [];
      return {
        delete: (ref: { path: string }) => {
          deletions.push(ref.path);
        },
        commit: async () => {
          batchCommitCallCount += 1;
          if (failBatchCommitOnCall !== null && batchCommitCallCount === failBatchCommitOnCall) {
            throw new Error("Simulated mid-batch commit failure");
          }
          for (const p of deletions) {
            mockStore.delete(p);
          }
        },
      };
    },
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (ref: { path: string; id: string }) => {
          const data = mockStore.get(ref.path);
          return {
            exists: data !== undefined,
            id: ref.id,
            data: () => (data ? { ...data } : undefined),
          };
        },
        set: (
          ref: { path: string },
          data: DocRecord,
          opts?: { merge?: boolean }
        ) => {
          staged.push(() => {
            const prev = mockStore.get(ref.path);
            mockStore.set(ref.path, opts?.merge && prev ? { ...prev, ...data } : { ...data });
          });
        },
      };
      const result = await fn(tx);
      for (const apply of staged) apply();
      return result;
    },
  };
  return db as unknown as Firestore;
}

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", async () => {
  const actual = await vi.importActual<typeof import("firebase-admin/firestore")>(
    "firebase-admin/firestore"
  );
  return {
    ...actual,
    getFirestore: () => createMockDb(),
  };
});

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/dispatch/alerts", () => ({
  upsertAlertLockAndIncidentTx: (...args: unknown[]) => mockUpsertAlert(...args),
}));

import {
  CLEANUP_BACKLOG_ALERT_DEDUP_KEY,
  CLEANUP_STATE_DOC_PATH,
  isValidOrderPartnerSharePath,
  runMaintenanceCleanup,
} from "@/lib/server/cleanupIdempotencyKeys";
import { POST as cronCleanupPOST } from "@/app/api/v1/cron/cleanup-idempotency-keys/route";
import { POST as adminCleanupPOST } from "@/app/api/v1/admin/maintenance/cleanup/route";

describe("Part 2B — TWP-004 Bounded Resumable Lifecycle Cleanup (AUD-02/05/08/10)", () => {
  const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);

  beforeEach(() => {
    vi.clearAllMocks();
    mockStore = new Map();
    failBatchCommitOnCall = null;
    batchCommitCallCount = 0;
    simulatePartnerShareMissingIndex = false;
    simulatePermissionDenied = false;
    process.env.CRON_SECRET = "cleanup-cron-secret-999";
    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    mockUpsertAlert.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("validates exact 4-segment orders/{id}/private/partnerShare path (AUD-05)", () => {
    expect(isValidOrderPartnerSharePath(makeDocRef("orders/ord-1/private/partnerShare"))).toBe(true);
    expect(isValidOrderPartnerSharePath(makeDocRef("orders/ord-1/private/secrets"))).toBe(false);
    expect(isValidOrderPartnerSharePath(makeDocRef("orders/ord-1/private/customerContact"))).toBe(false);
    expect(isValidOrderPartnerSharePath(makeDocRef("merchants/m-1/private/partnerShare"))).toBe(false);
    expect(isValidOrderPartnerSharePath(makeDocRef("users/u-1/private/partnerShare"))).toBe(false);
    expect(
      isValidOrderPartnerSharePath(makeDocRef("tenants/t-1/orders/ord-1/private/partnerShare"))
    ).toBe(false);
  });

  it("deletes expired docs across all 4 collections while strictly preserving secrets, customerContact, active shares, and unsafe paths (AUD-02, AUD-05)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Expired eligible docs
    mockStore.set("idempotencyKeys/idem-old", { ttl: Timestamp.fromMillis(NOW - 60_000) });
    mockStore.set("idempotencyKeys/idem-live", { ttl: Timestamp.fromMillis(NOW + 60_000) });

    mockStore.set("rateLimitCounters/together_old_ws", {
      windowStart: Timestamp.fromMillis(NOW - 25 * 3_600_000),
    });
    mockStore.set("rateLimitCounters/legacy_old_ttl", {
      ttlAt: Timestamp.fromMillis(NOW - 60_000),
    });
    mockStore.set("rateLimitCounters/active_counter", {
      windowStart: Timestamp.fromMillis(NOW - 10 * 60_000),
      ttlAt: Timestamp.fromMillis(NOW + 86_400_000),
    });

    mockStore.set("togetherRooms/room-old", { expiresAt: Timestamp.fromMillis(NOW - 5_000) });
    mockStore.set("togetherRooms/room-live", { expiresAt: Timestamp.fromMillis(NOW + 60_000) });

    mockStore.set("orders/ord-1/private/partnerShare", {
      docType: "partnerShare",
      ttlAt: Timestamp.fromMillis(NOW - 10_000),
    });

    // Survival proofs (AUD-02)
    mockStore.set("orders/ord-1/private/secrets", {
      deliveryPin: "1234",
      ttlAt: Timestamp.fromMillis(NOW - 10_000),
    });
    mockStore.set("orders/ord-1/private/customerContact", {
      customerPhone: "+919999999999",
      ttlAt: Timestamp.fromMillis(NOW - 10_000),
    });
    mockStore.set("orders/ord-1/private/unknownPrivate", {
      ttlAt: Timestamp.fromMillis(NOW - 10_000),
    });
    mockStore.set("orders/ord-2/private/partnerShare", {
      docType: "partnerShare",
      ttlAt: Timestamp.fromMillis(NOW + 60_000),
    });

    // Unsafe paths with spoofed docType="partnerShare" & expired ttlAt (AUD-05)
    mockStore.set("merchants/m-1/private/partnerShare", {
      docType: "partnerShare",
      ttlAt: Timestamp.fromMillis(NOW - 20_000),
    });
    mockStore.set("users/u-1/private/partnerShare", {
      docType: "partnerShare",
      ttlAt: Timestamp.fromMillis(NOW - 19_000),
    });
    mockStore.set("tenants/t-1/orders/ord-9/private/partnerShare", {
      docType: "partnerShare",
      ttlAt: Timestamp.fromMillis(NOW - 18_000),
    });

    const result = await runMaintenanceCleanup({ db: createMockDb(), nowMs: NOW });

    expect(result.status).toBe("ok");
    expect(result.hasMore).toBe(false);
    expect(result.deletedIdempotencyKeys).toBe(1);
    expect(result.deletedRateLimitCounters).toBe(2);
    expect(result.deletedTogetherRooms).toBe(1);
    expect(result.deletedPartnerShares).toBe(1);
    expect(result.skippedUnsafePathCount).toBe(3);

    // Deleted
    expect(mockStore.has("idempotencyKeys/idem-old")).toBe(false);
    expect(mockStore.has("rateLimitCounters/together_old_ws")).toBe(false);
    expect(mockStore.has("rateLimitCounters/legacy_old_ttl")).toBe(false);
    expect(mockStore.has("togetherRooms/room-old")).toBe(false);
    expect(mockStore.has("orders/ord-1/private/partnerShare")).toBe(false);

    // Survived untouched
    expect(mockStore.has("idempotencyKeys/idem-live")).toBe(true);
    expect(mockStore.has("rateLimitCounters/active_counter")).toBe(true);
    expect(mockStore.has("togetherRooms/room-live")).toBe(true);
    expect(mockStore.has("orders/ord-1/private/secrets")).toBe(true);
    expect(mockStore.has("orders/ord-1/private/customerContact")).toBe(true);
    expect(mockStore.has("orders/ord-1/private/unknownPrivate")).toBe(true);
    expect(mockStore.has("orders/ord-2/private/partnerShare")).toBe(true);
    expect(mockStore.has("merchants/m-1/private/partnerShare")).toBe(true);
    expect(mockStore.has("users/u-1/private/partnerShare")).toBe(true);
    expect(mockStore.has("tenants/t-1/orders/ord-9/private/partnerShare")).toBe(true);

    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "CLEANUP_SKIPPED_UNEXPECTED_PATH",
        docPath: "merchants/m-1/private/partnerShare",
      })
    );
    // Lease released cleanly
    expect(mockStore.get(CLEANUP_STATE_DOC_PATH)?.runLeaseId).toBeNull();
  });

  it("non-starving cursor scans past 550 older unsafe docs (100% unsafe page) and deletes all 300 valid expired partnerShare docs (AUD-08)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // 550 older unsafe docs (ttlAt: NOW - 1_000_000 + i)
    for (let i = 0; i < 550; i++) {
      mockStore.set(`merchants/m-${String(i).padStart(4, "0")}/private/partnerShare`, {
        docType: "partnerShare",
        ttlAt: Timestamp.fromMillis(NOW - 1_000_000 + i),
      });
    }
    // 300 newer valid expired order partnerShare docs (ttlAt: NOW - 100_000 + i)
    for (let i = 0; i < 300; i++) {
      mockStore.set(`orders/ord-${String(i).padStart(4, "0")}/private/partnerShare`, {
        docType: "partnerShare",
        ttlAt: Timestamp.fromMillis(NOW - 100_000 + i),
      });
    }

    const result = await runMaintenanceCleanup({ db: createMockDb(), nowMs: NOW });

    expect(result.status).toBe("ok");
    expect(result.hasMore).toBe(false);
    expect(result.deletedPartnerShares).toBe(300);
    expect(result.skippedUnsafePathCount).toBe(550);
    // All 550 unsafe docs survived; all 300 valid order docs deleted; cursor reset at end of stream
    expect(mockStore.get(CLEANUP_STATE_DOC_PATH)?.partnerShareCursor).toBeNull();
    const remainingOrders = [...mockStore.keys()].filter((k) => k.startsWith("orders/"));
    expect(remainingOrders).toHaveLength(0);
    const remainingMerchants = [...mockStore.keys()].filter((k) => k.startsWith("merchants/"));
    expect(remainingMerchants).toHaveLength(550);

    warnSpy.mockRestore();
  });

  it("preserves prior cursor on mid-batch commit failure and auto-resets expired (>24h) or malformed cursors (AUD-08)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // 1. Mid-batch commit failure preserves prior cursor and returns fatalError
    const priorCursor = {
      ttlAtMillis: NOW - 500_000,
      docPath: "orders/ord-0000/private/partnerShare",
      updatedAtMs: NOW - 60_000,
    };
    mockStore.set(CLEANUP_STATE_DOC_PATH, { partnerShareCursor: priorCursor });
    mockStore.set("orders/ord-0001/private/partnerShare", {
      docType: "partnerShare",
      ttlAt: Timestamp.fromMillis(NOW - 100_000),
    });
    failBatchCommitOnCall = 1;

    const failed = await runMaintenanceCleanup({ db: createMockDb(), nowMs: NOW });
    expect(failed.fatalError).toBe(true);
    expect(failed.status).toBe("failed");
    expect(mockStore.get(CLEANUP_STATE_DOC_PATH)?.partnerShareCursor).toEqual(priorCursor);

    // 2. Expired (> 24h) cursor resets cleanly and logs CLEANUP_CURSOR_RESET
    failBatchCommitOnCall = null;
    mockStore.set(CLEANUP_STATE_DOC_PATH, {
      partnerShareCursor: {
        ttlAtMillis: NOW - 500_000,
        docPath: "orders/ord-0000/private/partnerShare",
        updatedAtMs: NOW - 25 * 3_600_000, // > 24h old
      },
    });
    const recovered = await runMaintenanceCleanup({ db: createMockDb(), nowMs: NOW });
    expect(recovered.status).toBe("ok");
    expect(recovered.deletedPartnerShares).toBe(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "CLEANUP_CURSOR_RESET",
        reason: "cursor_expired_over_24h",
      })
    );

    // 3. Corrupted odd-segment partnerShareCursor.docPath auto-resets via CLEANUP_CURSOR_RESET without throwing
    warnSpy.mockClear();
    mockStore.set("orders/ord-0002/private/partnerShare", {
      docType: "partnerShare",
      ttlAt: Timestamp.fromMillis(NOW - 50_000),
    });
    mockStore.set(CLEANUP_STATE_DOC_PATH, {
      partnerShareCursor: {
        ttlAtMillis: NOW - 100_000,
        docPath: "orders/ord_1/private", // odd-segment collection path!
        updatedAtMs: NOW - 1_000,
      },
    });
    const recoveredOdd = await runMaintenanceCleanup({ db: createMockDb(), nowMs: NOW });
    expect(recoveredOdd.status).toBe("ok");
    expect(recoveredOdd.deletedPartnerShares).toBe(1);
    expect(mockStore.get(CLEANUP_STATE_DOC_PATH)?.partnerShareCursor).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "CLEANUP_CURSOR_RESET",
        reason: "invalid_docPath_segments",
      })
    );

    warnSpy.mockRestore();
    errSpy.mockRestore();
  });

  it("enforces 409 concurrent run lease, honest incomplete_backlog (202 admin / 207 cron) with CRITICAL incident at >=3 runs, 207 missing index, 500 on permission denied, and private no-store headers (AUD-10)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // 1. Concurrent active lease -> 409 CLEANUP_ALREADY_RUNNING (zero scans)
    mockStore.set(CLEANUP_STATE_DOC_PATH, {
      runLeaseId: "other-worker-lease",
      leaseExpiresAtMs: Date.now() + 60_000,
    });
    const r409Cron = await cronCleanupPOST(
      new NextRequest("http://localhost/api/v1/cron/cleanup-idempotency-keys", {
        method: "POST",
        headers: { Authorization: "Bearer cleanup-cron-secret-999" },
      })
    );
    expect(r409Cron.status).toBe(409);
    expect(r409Cron.headers.get("cache-control")).toBe("private, no-store");
    expect((await r409Cron.json()).code).toBe("CLEANUP_ALREADY_RUNNING");

    const r409Admin = await adminCleanupPOST(
      new NextRequest("http://localhost/api/v1/admin/maintenance/cleanup", { method: "POST" })
    );
    expect(r409Admin.status).toBe(409);
    expect(r409Admin.headers.get("cache-control")).toBe("private, no-store");

    // 2. Remaining backlog -> incomplete_backlog & CRITICAL alert at consecutiveHasMoreRuns >= 3
    mockStore.clear();
    mockStore.set(CLEANUP_STATE_DOC_PATH, { consecutiveHasMoreRuns: 2 });
    for (let i = 0; i < 5; i++) {
      mockStore.set(`togetherRooms/r-${i}`, { expiresAt: Timestamp.fromMillis(NOW - 10_000) });
    }
    const backlogRes = await runMaintenanceCleanup({
      db: createMockDb(),
      nowMs: NOW,
      batchSize: 1,
      maxBatchesPerPass: 1,
      maxPasses: 1,
    });
    expect(backlogRes.status).toBe("incomplete_backlog");
    expect(backlogRes.hasMore).toBe(true);
    expect(backlogRes.consecutiveHasMoreRuns).toBe(3);
    expect(backlogRes.warnings).toContain("CLEANUP_BACKLOG_REMAINING");
    expect(mockUpsertAlert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        dedupKey: CLEANUP_BACKLOG_ALERT_DEDUP_KEY,
        severity: "CRITICAL",
      })
    );

    // 3. Missing partnerShare index -> 207 partial_failure + PARTNER_SHARE_INDEX_MISSING while other tasks run
    mockStore.clear();
    mockStore.set("togetherRooms/room-clean", { expiresAt: Timestamp.fromMillis(Date.now() - 5_000) });
    simulatePartnerShareMissingIndex = true;
    const missingIdxCron = await cronCleanupPOST(
      new NextRequest("http://localhost/api/v1/cron/cleanup-idempotency-keys", {
        method: "POST",
        headers: { Authorization: "Bearer cleanup-cron-secret-999" },
      })
    );
    expect(missingIdxCron.status).toBe(207);
    expect(missingIdxCron.headers.get("cache-control")).toBe("private, no-store");
    const missingIdxJson = await missingIdxCron.json();
    expect(missingIdxJson.status).toBe("partial_failure");
    expect(missingIdxJson.deletedTogetherRooms).toBe(1);
    expect(missingIdxJson.warnings).toContain("PARTNER_SHARE_INDEX_MISSING");

    // 4. PERMISSION_DENIED -> HTTP 500 (never 200 ok)
    simulatePartnerShareMissingIndex = false;
    simulatePermissionDenied = true;
    const permDeniedAdmin = await adminCleanupPOST(
      new NextRequest("http://localhost/api/v1/admin/maintenance/cleanup", { method: "POST" })
    );
    expect(permDeniedAdmin.status).toBe(500);
    expect(permDeniedAdmin.headers.get("cache-control")).toBe("private, no-store");
    const permJson = await permDeniedAdmin.json();
    expect(permJson.status).toBe("failed");

    // 5. Auth guards on both routes (401 + private, no-store)
    simulatePermissionDenied = false;
    const badCron = await cronCleanupPOST(
      new NextRequest("http://localhost/api/v1/cron/cleanup-idempotency-keys", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-secret" },
      })
    );
    expect(badCron.status).toBe(401);
    expect(badCron.headers.get("cache-control")).toBe("private, no-store");

    mockRequireSuperAdmin.mockRejectedValueOnce(new AuthError("Unauthorized", 401));
    const badAdmin = await adminCleanupPOST(
      new NextRequest("http://localhost/api/v1/admin/maintenance/cleanup", { method: "POST" })
    );
    expect(badAdmin.status).toBe(401);
    expect(badAdmin.headers.get("cache-control")).toBe("private, no-store");

    warnSpy.mockRestore();
    errSpy.mockRestore();
  });
});
