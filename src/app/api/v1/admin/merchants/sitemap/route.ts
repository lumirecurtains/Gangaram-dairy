// ============================================================
// GET /api/v1/admin/merchants/sitemap — XML Sitemap Generator
// Module 11 — SEO & Discovery
// Returns XML sitemap of all LIVE, indexable storefronts
// Caches result in Firestore for performance
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { buildSitemapXml, getEligibleSitemapEntries } from "@/lib/seo/sitemapHelper";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  try {
    await requireSuperAdmin(request);

    getAdminApp();
    const db = getFirestore();

    // Check for cached sitemap in Firestore (updated by nightly cron)
    const cachedDoc = await db.collection("systemMeta").doc("sitemapCache").get();
    if (cachedDoc.exists) {
      const data = cachedDoc.data()!;
      const cachedAt = data.cachedAt?.toMillis?.() || 0;
      const cacheAge = Date.now() - cachedAt;

      // Use cache if less than 6 hours old
      if (cacheAge < 6 * 60 * 60 * 1000 && data.xml) {
        return new NextResponse(data.xml, {
          headers: {
            "Content-Type": "application/xml",
            ...NO_STORE_HEADERS,
            "X-Cache": "HIT",
          },
        });
      }
    }

    // Fetch strictly LIVE, non-frozen, non-deleted, indexable merchants (F-002)
    const now = new Date();
    const eligibleEntries = await getEligibleSitemapEntries(db, now);
    const { xml, urlCount } = buildSitemapXml(eligibleEntries, now);

    // Cache in Firestore
    await db.collection("systemMeta").doc("sitemapCache").set({
      xml,
      urlCount,
      cachedAt: Timestamp.now(),
    });

    return new NextResponse(xml, {
      headers: {
        "Content-Type": "application/xml",
        ...NO_STORE_HEADERS,
        "X-Cache": "MISS",
      },
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message =
      status === 500
        ? "Internal server error"
        : err instanceof Error
          ? err.message
          : "Unauthorized";
    if (status === 500) {
      console.error("Admin sitemap error:", err);
    }
    return NextResponse.json(
      { error: message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}
