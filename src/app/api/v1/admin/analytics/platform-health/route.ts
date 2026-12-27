import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { getPlatformHealthInsights } from "@/lib/firestoreHelpers";
import { evaluateOutboxWorkerHeartbeat } from "@/lib/dispatch/outbox";

export const dynamic = "force-dynamic";

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(request: NextRequest) {
  try {
    await requireSuperAdmin(request);

    const { searchParams } = new URL(request.url);
    const daysParam = searchParams.get("days");
    const days = daysParam ? parseInt(daysParam, 10) : 30;

    getAdminApp();
    const db = getFirestore();

    const [insights, heartbeat] = await Promise.all([
      getPlatformHealthInsights(days),
      evaluateOutboxWorkerHeartbeat(db),
    ]);

    return jsonNoStore({
      success: true,
      insights,
      outboxWorkerHealthy: heartbeat.outboxWorkerHealthy,
      heartbeatAgeMs: heartbeat.heartbeatAgeMs,
    });
  } catch (error: unknown) {
    console.error("Error in Platform Health Analytics API:", error);
    const status = getAuthErrorStatus(error);
    const message = error instanceof Error ? error.message : "Internal server error";
    return jsonNoStore({ error: message }, { status });
  }
}
