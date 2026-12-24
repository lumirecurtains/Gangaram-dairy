// ============================================================
// GET /api/v1/location/preview-branch — D3 Browse-Only Preview API
// Step 2 — Batch 2: Returns default LIVE/online storefront summary
// Strictly returns public-safe fields only (never private merchant info
// and never marks the preview branch as serviceable for checkout).
// ============================================================

import { NextResponse } from "next/server";
import { getPreviewBranchSummary } from "@/lib/location/zoneServer";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const branch = await getPreviewBranchSummary();
    return NextResponse.json({
      branch,
      browseOnly: true,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("Preview branch error:", message);
    return NextResponse.json(
      { error: "Unable to load menu preview right now", code: "INTERNAL_ERROR" },
      { status: 500 }
    );
  }
}
