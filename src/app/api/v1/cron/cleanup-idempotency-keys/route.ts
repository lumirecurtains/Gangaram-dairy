// ============================================================
// POST /api/v1/cron/cleanup-idempotency-keys — Daily Lifecycle Cleanup
// TWP-004, AUD-02, AUD-05, AUD-08, AUD-10, RT-NEW-04
// Protected by constant-time CRON_SECRET verification
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { verifyCronSecret } from "@/lib/security/cronAuth";
import { runMaintenanceCleanup } from "@/lib/server/cleanupIdempotencyKeys";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function jsonNoStore(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

export async function POST(request: NextRequest) {
  try {
    const auth = verifyCronSecret(request.headers.get("authorization"));
    if (!auth.ok) {
      if (auth.status === 500) {
        console.error("Cleanup cron: CRON_SECRET is not configured");
      }
      return jsonNoStore({ error: auth.error }, auth.status);
    }

    const rateLimitCleanup = request.headers.get("x-rate-limit-cleanup");
    const result = await runMaintenanceCleanup({
      skipRateLimitCleanup: rateLimitCleanup === "skip",
    });

    const payload = {
      ...result,
      timestamp: new Date().toISOString(),
    };

    if (result.status === "skipped_concurrent_run") {
      return jsonNoStore(payload, 409);
    }
    if (result.fatalError) {
      return jsonNoStore(
        { ...payload, error: "Maintenance cleanup failed" },
        500
      );
    }
    if (result.status === "incomplete_backlog" || result.status === "partial_failure") {
      return jsonNoStore(payload, 207);
    }
    return jsonNoStore(payload, 200);
  } catch (err: unknown) {
    console.error("Cleanup cron error:", err);
    return jsonNoStore(
      { status: "failed", error: "Internal server error" },
      500
    );
  }
}
