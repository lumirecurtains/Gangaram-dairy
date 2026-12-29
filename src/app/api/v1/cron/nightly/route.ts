// ============================================================
// POST /api/v1/cron/nightly — Nightly Cron Job
// Module 6 + Module 11 — Metrics rollup + Sitemap generation
// CRON_SECRET must match vercel.json config
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { buildSitemapXml, getEligibleSitemapEntries } from "@/lib/seo/sitemapHelper";
import { verifyCronSecret } from "@/lib/security/cronAuth";
import { resolveAlertLock, upsertAlertLockAndIncidentTx } from "@/lib/dispatch/alerts";
import {
  evaluateOutboxWorkerHeartbeat,
  sweepDispatchOutboxRetries,
  WORKER_HEARTBEAT_DEDUP_KEY,
} from "@/lib/dispatch/outbox";

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: NextRequest) {
  try {
    // Constant-time cron secret verification (RT-NEW-04)
    const auth = verifyCronSecret(request.headers.get("authorization"));
    if (!auth.ok) {
      if (auth.status === 500) {
        console.error("Nightly cron: CRON_SECRET is not configured");
      }
      return jsonNoStore({ error: auth.error }, { status: auth.status });
    }

    getAdminApp();
    const db = getFirestore();
    const today = new Date().toISOString().split("T")[0];
    const now = Timestamp.now();

    // ---- 1. Aggregate platform metrics for today ----
    const ordersSnap = await db
      .collection("orders")
      .where("status", "in", ["delivered", "paid", "preparing", "ready", "out_for_delivery"])
      .get();

    const todayOrders = ordersSnap.docs.filter((doc) => {
      const createdAt = doc.data()?.createdAt?.toMillis?.();
      if (!createdAt) return false;
      const orderDate = new Date(createdAt).toISOString().split("T")[0];
      return orderDate === today;
    });

    let totalOrders = 0;
    let totalGMV = 0;

    for (const doc of todayOrders) {
      const data = doc.data();
      totalOrders++;
      if (data.grandTotal) {
        totalGMV += data.grandTotal;
      }
    }

    // ---- 2. Count active merchants and riders ----
    const merchantsSnap = await db
      .collection("storefronts")
      .where("onboardingStatus", "==", "LIVE")
      .get();
    const activeMerchants = merchantsSnap.size;

    const roleAssignmentsSnap = await db
      .collection("roleAssignments")
      .where("rider", "==", true)
      .get();
    const activeRiders = roleAssignmentsSnap.size;

    // ---- 3. Write platform metrics ----
    await db.collection("platformMetrics").doc(today).set(
      {
        totalOrders,
        totalGMV: Math.round(totalGMV * 100) / 100,
        activeMerchants,
        activeRiders,
        updatedAt: now,
      },
      { merge: true }
    );

    // ---- 4. Generate sitemap.xml and cache in Firestore (Module 11 / F-002) ----
    const currentDate = new Date();
    const eligibleEntries = await getEligibleSitemapEntries(db, currentDate);
    const { xml, urlCount } = buildSitemapXml(eligibleEntries, currentDate);

    await db.collection("systemMeta").doc("sitemapCache").set({
      xml,
      urlCount,
      cachedAt: Timestamp.now(),
    });

    // ---- 5. Outbox worker heartbeat staleness check & 24h secondary backstop sweep (AUD-07, AUD-11) ----
    const nowMs = Date.now();
    const heartbeat = await evaluateOutboxWorkerHeartbeat(db, nowMs);
    if (!heartbeat.outboxWorkerHealthy) {
      await upsertAlertLockAndIncidentTx(db, {
        dedupKey: WORKER_HEARTBEAT_DEDUP_KEY,
        failureId: "OUTBOX_DELIVERY_DEGRADED",
        severity: "CRITICAL",
        merchantId: null,
        orderId: null,
        description:
          heartbeat.heartbeatAgeMs === null
            ? "Dispatch outbox worker heartbeat is missing."
            : `Dispatch outbox worker heartbeat is stale (${Math.round(heartbeat.heartbeatAgeMs / 60_000)}m old).`,
        nowMs,
      });
    } else {
      await resolveAlertLock(
        db,
        WORKER_HEARTBEAT_DEDUP_KEY,
        "system:cron:nightly",
        "Dispatch worker heartbeat is healthy"
      ).catch(() => false);
    }

    const outboxBackstop = await sweepDispatchOutboxRetries(db, nowMs);

    return jsonNoStore({
      status: "ok",
      date: today,
      metrics: {
        totalOrders,
        totalGMV: Math.round(totalGMV * 100) / 100,
        activeMerchants,
        activeRiders,
      },
      sitemap: {
        generated: true,
        urlCount,
      },
      heartbeat,
      outboxBackstop,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Nightly cron error:", err);
    return jsonNoStore({ error: message }, { status: 500 });
  }
}
