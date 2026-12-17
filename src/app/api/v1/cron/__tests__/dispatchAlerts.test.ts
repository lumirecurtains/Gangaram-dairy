import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockEvaluateDispatchBottlenecks = vi.fn();
const mockSweepDispatchOutboxRetries = vi.fn();

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  getFirestore: () => ({ __mockDb: true }),
}));

vi.mock("@/lib/dispatch/alerts", () => ({
  evaluateDispatchBottlenecks: (...args: unknown[]) => mockEvaluateDispatchBottlenecks(...args),
}));

vi.mock("@/lib/dispatch/outbox", () => ({
  sweepDispatchOutboxRetries: (...args: unknown[]) => mockSweepDispatchOutboxRetries(...args),
}));

import { POST } from "../dispatch-alerts/route";

describe("POST /api/v1/cron/dispatch-alerts — Cron auth and execution", () => {
  const originalCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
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
    });
  });

  afterEach(() => {
    if (originalCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalCronSecret;
    }
  });

  it("returns HTTP 500 when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    const req = new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
      method: "POST",
      headers: { Authorization: "Bearer anything" },
    });

    const res = await POST(req);
    expect(res.status).toBe(500);
    expect(mockEvaluateDispatchBottlenecks).not.toHaveBeenCalled();
    expect(mockSweepDispatchOutboxRetries).not.toHaveBeenCalled();
  });

  it("returns HTTP 401 on missing or invalid Bearer token", async () => {
    const noAuth = await POST(
      new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", { method: "POST" })
    );
    expect(noAuth.status).toBe(401);

    const wrongToken = await POST(
      new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      })
    );
    expect(wrongToken.status).toBe(401);
    expect(mockEvaluateDispatchBottlenecks).not.toHaveBeenCalled();
    expect(mockSweepDispatchOutboxRetries).not.toHaveBeenCalled();
  });

  it("authenticates with valid CRON_SECRET and invokes both alert evaluation and outbox retry sweep", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
      method: "POST",
      headers: { Authorization: "Bearer test-super-secret-cron-token" },
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.alerts.alertsTriggered).toBe(1);
    expect(json.outbox.sentCount).toBe(1);
    expect(mockEvaluateDispatchBottlenecks).toHaveBeenCalledTimes(1);
    expect(mockSweepDispatchOutboxRetries).toHaveBeenCalledTimes(1);
  });

  it("handles internal errors cleanly with HTTP 500 without leaking CRON_SECRET", async () => {
    mockEvaluateDispatchBottlenecks.mockRejectedValueOnce(new Error("Simulated Firestore outage"));
    const req = new NextRequest("http://localhost:3000/api/v1/cron/dispatch-alerts", {
      method: "POST",
      headers: { Authorization: "Bearer test-super-secret-cron-token" },
    });

    const res = await POST(req);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain("Simulated Firestore outage");
    expect(text).not.toContain("test-super-secret-cron-token");
  });
});
