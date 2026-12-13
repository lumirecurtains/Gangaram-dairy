import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/api/verifyAuth";
import { runMaintenanceCleanup } from "@/lib/server/cleanupIdempotencyKeys";

export async function POST(request: NextRequest) {
  try {
    await requireSuperAdmin(request);

    const { deletedIdempotencyKeys, deletedRateLimitCounters } =
      await runMaintenanceCleanup();

    return NextResponse.json({
      status: "ok",
      deletedIdempotencyKeys,
      deletedRateLimitCounters,
      timestamp: new Date().toISOString(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    if (message.includes("Forbidden")) {
      return NextResponse.json({ error: message }, { status: 403 });
    }
    if (
      message.includes("Authorization") ||
      message.includes("Unauthorized") ||
      message.includes("token")
    ) {
      return NextResponse.json({ error: message }, { status: 401 });
    }
    console.error("Admin maintenance cleanup error:", err);
    return NextResponse.json({ error: "Failed to run maintenance cleanup" }, { status: 500 });
  }
}
