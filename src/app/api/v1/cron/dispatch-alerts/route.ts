import { NextRequest, NextResponse } from "next/server";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { evaluateDispatchBottlenecks, resolveAlertLock } from "@/lib/dispatch/alerts";
import {
  sweepDispatchOutboxRetries,
  WORKER_HEARTBEAT_DEDUP_KEY,
} from "@/lib/dispatch/outbox";
import { verifyCronSecret } from "@/lib/security/cronAuth";

export const dynamic = "force-dynamic";

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const auth = verifyCronSecret(request.headers.get("authorization"));
    if (!auth.ok) {
      if (auth.status === 500) {
        console.error("Dispatch alerts cron: CRON_SECRET is not configured");
      }
      return jsonNoStore({ error: auth.error }, { status: auth.status });
    }

    getAdminApp();
    const db = getFirestore();
    const nowMs = Date.now();

    const [alerts, outbox] = await Promise.all([
      evaluateDispatchBottlenecks(db, nowMs),
      sweepDispatchOutboxRetries(db, nowMs),
    ]);

    const nowTs = Timestamp.fromMillis(nowMs);
    await db
      .collection("systemMeta")
      .doc("dispatchWorkerHeartbeat")
      .set(
        {
          lastSuccessAt: nowTs,
          lastSweepSummary: {
            scannedCount: outbox.scannedCount,
            sentCount: outbox.sentCount,
            failedCount: outbox.failedCount,
            deadLetteredCount: outbox.deadLetteredCount,
            passesExecuted: outbox.passesExecuted,
            hasMore: outbox.hasMore,
            slaBreached: outbox.slaBreached,
          },
          updatedAt: nowTs,
        },
        { merge: true }
      );

    await resolveAlertLock(
      db,
      WORKER_HEARTBEAT_DEDUP_KEY,
      "system:cron",
      "Dispatch worker heartbeat recovered"
    ).catch(() => false);

    return jsonNoStore({
      success: true,
      timestamp: new Date(nowMs).toISOString(),
      alerts,
      outbox,
    });
  } catch (err: unknown) {
    console.error("Dispatch alerts cron error:", err);
    return jsonNoStore(
      { error: err instanceof Error ? err.message : "Internal server error" },
      { status: 500 }
    );
  }
}
