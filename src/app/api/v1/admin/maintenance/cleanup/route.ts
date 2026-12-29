// ============================================================
// POST /api/v1/admin/maintenance/cleanup — Super Admin Lifecycle Cleanup
// TWP-004, AUD-02, AUD-05, AUD-08, AUD-10, RT-NEW-04
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { runMaintenanceCleanup } from "@/lib/server/cleanupIdempotencyKeys";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function jsonNoStore(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

export async function POST(request: NextRequest) {
  try {
    await requireSuperAdmin(request);

    const result = await runMaintenanceCleanup();
    const payload = {
      ...result,
      timestamp: new Date().toISOString(),
    };

    if (result.status === "skipped_concurrent_run") {
      return jsonNoStore(payload, 409);
    }
    if (result.fatalError) {
      return jsonNoStore(
        { ...payload, error: "Failed to run maintenance cleanup" },
        500
      );
    }
    if (result.status === "incomplete_backlog") {
      return jsonNoStore(payload, 202);
    }
    if (result.status === "partial_failure") {
      return jsonNoStore(payload, 207);
    }
    return jsonNoStore(payload, 200);
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message =
      status === 500
        ? "Failed to run maintenance cleanup"
        : err instanceof Error
          ? err.message
          : "Unauthorized";
    if (status === 500) {
      console.error("Admin maintenance cleanup error:", err);
    }
    return jsonNoStore({ error: message }, status);
  }
}
