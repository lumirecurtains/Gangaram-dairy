import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockEvaluateDispatchBottlenecks = vi.fn();
const mockSweepDispatchOutboxRetries = vi.fn();
const mockResolveAlertLock = vi.fn();
const mockUpsertAlertLockAndIncidentTx = vi.fn();
const mockEvaluateOutboxWorkerHeartbeat = vi.fn();
const mockRequireSuperAdmin = vi.fn();
const mockGetPlatformHealthInsights = vi.fn();

let mockSystemMeta: Record<string, Record<string, unknown>> = {};

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  Timestamp: {
    now: () => ({ _seconds: Math.floor(Date.now() / 1000), _nanoseconds: 0, toMillis: () => Date.now() }),
    fromMillis: (ms: number) => ({ _seconds: Math.floor(ms / 1000), _nanoseconds: 0, toMillis: () => ms }),
  },
  getFirestore: () => ({
    collection: (colName: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const data = colName === "systemMeta" ? mockSystemMeta[id] : undefined;
          return { exists: Boolean(data), id, data: () => data };
        },
        set: async (payload: Record<string, unknown>, opts?: { merge?: boolean }) => {
          if (colName === "systemMeta") {
            mockSystemMeta[id] = opts?.merge
              ? { ...(mockSystemMeta[id] ?? {}), ...payload }
              : { ...payload };
          }
        },
      }),
      where: () => ({
        get: async () => ({ empty: true, size: 0, docs: [] }),
      }),
    }),
    getAll: async () => [],
  }),
}));

vi.mock("@/lib/dispatch/alerts", () => ({
  evaluateDispatchBottlenecks: (...args: unknown[]) => mockEvaluateDispatchBottlenecks(...args),
  resolveAlertLock: (...args: unknown[]) => mockResolveAlertLock(...args),
  upsertAlertLockAndIncidentTx: (...args: unknown[]) => mockUpsertAlertLockAndIncidentTx(...args),
}));

vi.mock("@/lib/dispatch/outbox", () => ({
  WORKER_HEARTBEAT_DEDUP_KEY: "platform:dispatch_worker_heartbeat_stale",
  sweepDispatchOutboxRetries: (...args: unknown[]) => mockSweepDispatchOutboxRetries(...args),
  evaluateOutboxWorkerHeartbeat: (...args: unknown[]) => mockEvaluateOutboxWorkerHeartbeat(...args),
}));

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/firestoreHelpers", () => ({
  getPlatformHealthInsights: (...args: unknown[]) => mockGetPlatformHealthInsights(...args),
}));

import { verifyCronSecret } from "@/lib/security/cronAuth";
import { POST as dispatchAlertsPOST } from "../dispatch-alerts/route";
import { POST as nightlyPOST } from "../nightly/route";
import { GET as platformHealthGET } from "../../admin/analytics/platform-health/route";

describe("F-003 Cron Auth (RT-NEW-04), Heartbeat & Outbox Telemetry (AUD-07)", () => {
  const originalCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSystemMeta = {};
    process.env.CRON_SECRET = "test-super-secret-cron-token";
    mockEvaluateDispatchBottlenecks.mockResolvedValue({
      evaluatedReadyCount: 4,
      evaluatedTransitCount: 2,
      readyTruncated: false,
      transitTruncated: false,
      backlogTruncated: false,
      alertsTriggered: 1,
      locksResolved: 0,
    });
    mockSweepDispatchOutboxRetries.mockResolvedValue({
      scannedCount: 2,
      attemptedCount: 1,
      sentCount: 1,
      failedCount: 0,
      deadLetteredCount: 0,
      staleLeaseFencedCount: 0,
      passesExecuted: 1,
      hasMore: false,
      stalePendingCount: 0,
      remainingStalePendingCount: 0,
      oldestPendingAgeMs: 0,
      slaBreached: false,
    });
    mockResolveAlertLock.mockResolvedValue(true);
    mockUpsertAlertLockAndIncidentTx.mockResolvedValue(true);
    mockEvaluateOutboxWorkerHeartbeat.mockResolvedValue({
      outboxWorkerHealthy: true,
      heartbeatAgeMs: 30_000,
      lastSuccessAtMs: Date.now() - 30_000,
      reason: null,
    });
    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    mockGetPlatformHealthInsights.mockResolvedValue({ uptime: 99.9 });
  });

  afterEach(() => {
    if (originalCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalCronSecret;
    }
  });

  it("verifyCronSecret enforces constant-time 500/401/200 without RangeError on arbitrary token lengths", () => {
    delete process.env.CRON_SECRET;
    expect(verifyCronSecret("Bearer x")).toEqual({
      ok: false,
      status: 500,
      error: "Server configuration error",
    });

    process.env.CRON_SECRET = "   ";
    expect(verifyCronSecret("Bearer x")).toEqual({
      ok: false,
      status: 500,
      error: "Server configuration error",
    });

    process.env.CRON_SECRET = "test-super-secret-cron-token";
    expect(verifyCronSecret(null)).toEqual({ ok: false, status: 401, error: "Unauthorized" });
    expect(verifyCronSecret("Basic abc")).toEqual({ ok: false, status: 401, error: "Unauthorized" });
    expect(verifyCronSecret("Bearer ")).toEqual({ ok: false, status: 401, error: "Unauthorized" });
    expect(verifyCronSecret("Bearer short")).toEqual({ ok: false, status: 401, error: "Unauthorized" });
    expect(verifyCronSecret("Bearer " + "x".repeat(200))).toEqual({
      ok: false,
      status: 401,
      error: "Unauthorized",
    });
    expect(verifyCronSecret("Bearer test-super-secret-cron-token")).toEqual({ ok: true });
  });

  it("returns HTTP 500 with private, no-store when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    const req = new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
      method: "POST",
      headers: { Authorization: "Bearer anything" },
    });

    const res = await dispatchAlertsPOST(req);
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mockEvaluateDispatchBottlenecks).not.toHaveBeenCalled();
    expect(mockSweepDispatchOutboxRetries).not.toHaveBeenCalled();
  });

  it("returns HTTP 401 with private, no-store on missing or invalid Bearer token", async () => {
    const noAuth = await dispatchAlertsPOST(
      new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", { method: "POST" })
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("cache-control")).toBe("private, no-store");

    const wrongToken = await dispatchAlertsPOST(
      new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      })
    );
    expect(wrongToken.status).toBe(401);
    expect(mockEvaluateDispatchBottlenecks).not.toHaveBeenCalled();
    expect(mockSweepDispatchOutboxRetries).not.toHaveBeenCalled();
  });

  it("updates systemMeta/dispatchWorkerHeartbeat and resolves stale lock on successful sweep", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
      method: "POST",
      headers: { Authorization: "Bearer test-super-secret-cron-token" },
    });

    const res = await dispatchAlertsPOST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.alerts.alertsTriggered).toBe(1);
    expect(json.outbox.sentCount).toBe(1);
    expect(mockSystemMeta.dispatchWorkerHeartbeat?.lastSuccessAt).toBeDefined();
    expect(mockResolveAlertLock).toHaveBeenCalledWith(
      expect.anything(),
      "platform:dispatch_worker_heartbeat_stale",
      "system:cron",
      expect.any(String)
    );
  });

  it("propagates sweep/Firestore failure as HTTP 500 and leaves dispatchWorkerHeartbeat unchanged", async () => {
    const priorHeartbeat = { lastSuccessAt: { _seconds: 1_700_000_000 } };
    mockSystemMeta.dispatchWorkerHeartbeat = priorHeartbeat;
    mockSweepDispatchOutboxRetries.mockRejectedValueOnce(new Error("Simulated Firestore outage"));

    const req = new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
      method: "POST",
      headers: { Authorization: "Bearer test-super-secret-cron-token" },
    });

    const res = await dispatchAlertsPOST(req);
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const text = await res.text();
    expect(text).toContain("Simulated Firestore outage");
    expect(text).not.toContain("test-super-secret-cron-token");
    expect(mockSystemMeta.dispatchWorkerHeartbeat).toEqual(priorHeartbeat);
  });

  it("nightly cron checks heartbeat staleness, raises deduplicated alert when stale, and runs backstop sweep", async () => {
    mockEvaluateOutboxWorkerHeartbeat.mockResolvedValueOnce({
      outboxWorkerHealthy: false,
      heartbeatAgeMs: 25 * 60_000,
      lastSuccessAtMs: Date.now() - 25 * 60_000,
      reason: "HEARTBEAT_STALE",
    });

    const req = new NextRequest("http://localhost:3000/api/v1/cron/nightly", {
      method: "POST",
      headers: { Authorization: "Bearer test-super-secret-cron-token" },
    });

    const res = await nightlyPOST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mockUpsertAlertLockAndIncidentTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        dedupKey: "platform:dispatch_worker_heartbeat_stale",
        severity: "CRITICAL",
      })
    );
    expect(mockSweepDispatchOutboxRetries).toHaveBeenCalledTimes(1);
  });

  it("platform-health exposes read-only outboxWorkerHealthy & heartbeatAgeMs with private, no-store", async () => {
    mockEvaluateOutboxWorkerHeartbeat.mockResolvedValueOnce({
      outboxWorkerHealthy: false,
      heartbeatAgeMs: 1_200_000,
      lastSuccessAtMs: Date.now() - 1_200_000,
      reason: "HEARTBEAT_STALE",
    });

    const req = new NextRequest("http://localhost:3000/api/v1/admin/analytics/platform-health", {
      method: "GET",
      headers: { Authorization: "Bearer super-token" },
    });

    const res = await platformHealthGET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const json = await res.json();
    expect(json.outboxWorkerHealthy).toBe(false);
    expect(json.heartbeatAgeMs).toBe(1_200_000);
  });
});
