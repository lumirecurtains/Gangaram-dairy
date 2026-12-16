import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { evaluateDispatchBottlenecks } from "@/lib/dispatch/alerts";
import { sweepDispatchOutboxRetries } from "@/lib/dispatch/outbox";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret) {
      console.error("Dispatch alerts cron: CRON_SECRET is not configured");
      return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
    }

    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token || token !== cronSecret) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    getAdminApp();
    const db = getFirestore();
    const nowMs = Date.now();

    const [alerts, outbox] = await Promise.all([
      evaluateDispatchBottlenecks(db, nowMs),
      sweepDispatchOutboxRetries(db, nowMs),
    ]);

    return NextResponse.json({
      success: true,
      timestamp: new Date(nowMs).toISOString(),
      alerts,
      outbox,
    });
  } catch (err: unknown) {
    console.error("Dispatch alerts cron error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Internal server error" },
      { status: 500 }
    );
  }
}
