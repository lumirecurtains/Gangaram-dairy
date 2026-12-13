// ============================================================
// POST /api/v1/admin/backups/restore
// Module 6 — Super Admin Platform (Disabled until GCS configured)
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, getAuthErrorStatus } from "@/lib/api/verifyAuth";

export async function POST(request: NextRequest) {
  try {
    await requireSuperAdmin(request);

    return NextResponse.json(
      {
        error: "Automated GCS backup restore is not configured on this deployment.",
        code: "BACKUP_NOT_CONFIGURED",
      },
      { status: 503 }
    );
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message =
      status === 401 || status === 403
        ? err instanceof Error
          ? err.message
          : "Unauthorized"
        : "Restore service unavailable";
    return NextResponse.json({ error: message }, { status });
  }
}
