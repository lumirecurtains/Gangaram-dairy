// ============================================================
// POST /api/v1/cron/nightly — Nightly Cron Job
// Module 6 + Module 11 — Metrics rollup + Sitemap generation
// CRON_SECRET must match vercel.json config
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { buildSitemapEntry } from "@/lib/seo/ogTagBuilder";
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

    // ---- 4. Generate sitemap.xml and cache in Firestore (Module 11) ----
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");
    const urls: string[] = [];
    const currentDate = new Date();

    urls.push(buildSitemapEntry("/", currentDate, 1.0));
    urls.push(buildSitemapEntry("/login", currentDate, 0.3));

    // Batch-read merchant docs for seoIndexable check
    const merchantRefs = merchantsSnap.docs.map((doc) =>
      db.collection("merchants").doc(doc.id)
    );

    let merchantDocs: Array<FirebaseFirestore.DocumentSnapshot | null> = [];
    if (merchantRefs.length > 0) {
      merchantDocs = await db.getAll(...merchantRefs);
    }

    const merchantIndexableMap = new Map<string, boolean>();
    merchantDocs.forEach((snap) => {
      if (snap?.exists) {
        const data = snap.data()!;
        merchantIndexableMap.set(snap.id, data.seoIndexable !== false);
      }
    });

    for (const doc of merchantsSnap.docs) {
      const data = doc.data();
      const slug = data.slug;
      if (!slug) continue;
      if (!(merchantIndexableMap.get(doc.id) ?? true)) continue;

      const updatedAt = data.updatedAt?.toMillis
        ? new Date(data.updatedAt.toMillis())
        : currentDate;

      urls.push(buildSitemapEntry(`/h/${slug}`, updatedAt, 0.8));
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>`;

    await db.collection("systemMeta").doc("sitemapCache").set({
      xml,
      urlCount: urls.length,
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
        urlCount: urls.length,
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
