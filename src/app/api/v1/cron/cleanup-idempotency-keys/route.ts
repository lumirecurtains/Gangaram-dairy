// ============================================================
// POST /api/v1/cron/cleanup-idempotency-keys — Daily cleanup
// Module 9 — Security Layer
// Protected by CRON_SECRET header validation
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { runMaintenanceCleanup } from "@/lib/server/cleanupIdempotencyKeys";

export async function POST(request: NextRequest) {
  try {
    // Verify cron secret
    const authHeader = request.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET;
    const rateLimitCleanup = request.headers.get("x-rate-limit-cleanup");

    if (!cronSecret) {
      console.error("Cleanup cron: CRON_SECRET is not configured");
      return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
    }

    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (token !== cronSecret) {
      console.error("Cleanup cron: unauthorized attempt");
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { deletedIdempotencyKeys, deletedRateLimitCounters } =
      await runMaintenanceCleanup({
        skipRateLimitCleanup: rateLimitCleanup === "skip",
      });

    return NextResponse.json({
      status: "ok",
      deletedIdempotencyKeys,
      deletedRateLimitCounters,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Cleanup cron error:", err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
