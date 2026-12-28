// ============================================================
// SITEMAP & PUBLIC STOREFRONT ELIGIBILITY HELPER
// F-002 + AUD-16a/c — Single source of truth across:
//   - src/app/sitemap.ts
//   - src/app/h/[slug]/page.tsx
//   - src/app/api/v1/admin/merchants/sitemap/route.ts
//   - src/app/api/v1/cron/nightly/route.ts
// ============================================================

import type { Firestore } from "firebase-admin/firestore";
import { buildSitemapEntry } from "@/lib/seo/ogTagBuilder";

export interface SitemapStorefrontLike {
  onboardingStatus?: unknown;
  slug?: unknown;
  updatedAt?: unknown;
}

export interface SitemapMerchantLike {
  onboardingStatus?: unknown;
  isFrozen?: unknown;
  deletedAt?: unknown;
  seoIndexable?: unknown;
}

export interface EligibleSitemapEntry {
  merchantId: string;
  slug: string;
  updatedAt: Date;
}

/**
 * Checks whether a storefront + corresponding merchant document should be
 * publicly visible at `/h/[slug]`.
 * Fail-closed: requires BOTH storefront and merchant to exist and be LIVE,
 * with `isFrozen !== true` and no `deletedAt`.
 */
export function isMerchantPubliclyVisible(
  storefront: SitemapStorefrontLike | null | undefined,
  merchant: SitemapMerchantLike | null | undefined
): boolean {
  if (!storefront || !merchant) return false;
  if (storefront.onboardingStatus !== "LIVE") return false;
  if (merchant.onboardingStatus !== "LIVE") return false;
  if (merchant.isFrozen === true) return false;
  if (Boolean(merchant.deletedAt)) return false;
  return true;
}

/**
 * Checks whether a storefront + corresponding merchant document is eligible
 * for inclusion in `/sitemap.xml` and cached sitemaps.
 * Requires public visibility AND `merchant.seoIndexable !== false`.
 */
export function isMerchantSitemapEligible(
  storefront: SitemapStorefrontLike | null | undefined,
  merchant: SitemapMerchantLike | null | undefined
): boolean {
  if (!isMerchantPubliclyVisible(storefront, merchant)) return false;
  if (merchant!.seoIndexable === false) return false;
  return true;
}

function resolveUpdatedAtDate(updatedAt: unknown, fallback: Date): Date {
  if (updatedAt instanceof Date && !Number.isNaN(updatedAt.getTime())) {
    return updatedAt;
  }
  if (updatedAt && typeof updatedAt === "object") {
    const ts = updatedAt as {
      toDate?: () => Date;
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof ts.toDate === "function") {
      const d = ts.toDate();
      if (d instanceof Date && !Number.isNaN(d.getTime())) return d;
    }
    if (typeof ts.toMillis === "function") {
      const ms = ts.toMillis();
      if (typeof ms === "number" && Number.isFinite(ms)) return new Date(ms);
    }
    if (typeof ts.seconds === "number" && Number.isFinite(ts.seconds)) {
      return new Date(ts.seconds * 1000);
    }
    if (typeof ts._seconds === "number" && Number.isFinite(ts._seconds)) {
      return new Date(ts._seconds * 1000);
    }
  }
  return fallback;
}

/**
 * Loads all LIVE storefronts and cross-checks each against `merchants/{id}`
 * using `isMerchantSitemapEligible`. Missing, suspended, frozen, deleted, or
 * `seoIndexable === false` merchants are strictly excluded.
 */
export async function getEligibleSitemapEntries(
  db: Firestore,
  now: Date = new Date()
): Promise<EligibleSitemapEntry[]> {
  const storefrontsSnap = await db
    .collection("storefronts")
    .where("onboardingStatus", "==", "LIVE")
    .get();

  if (storefrontsSnap.docs.length === 0) {
    return [];
  }

  const merchantRefs = storefrontsSnap.docs.map((d) =>
    db.collection("merchants").doc(d.id)
  );

  const merchantDocs =
    typeof db.getAll === "function"
      ? await db.getAll(...merchantRefs)
      : await Promise.all(merchantRefs.map((ref) => ref.get()));

  const merchantMap = new Map<string, SitemapMerchantLike>();
  for (const snap of merchantDocs) {
    if (snap && snap.exists) {
      const data = snap.data();
      if (data) {
        merchantMap.set(snap.id, data as SitemapMerchantLike);
      }
    }
  }

  const entries: EligibleSitemapEntry[] = [];
  for (const sfDoc of storefrontsSnap.docs) {
    const sfData = sfDoc.data() as SitemapStorefrontLike;
    const rawSlug = sfData?.slug;
    const slug = typeof rawSlug === "string" ? rawSlug.trim() : "";
    if (!slug) continue;

    const merchantData = merchantMap.get(sfDoc.id) ?? null;
    if (!isMerchantSitemapEligible(sfData, merchantData)) {
      continue;
    }

    entries.push({
      merchantId: sfDoc.id,
      slug,
      updatedAt: resolveUpdatedAtDate(sfData.updatedAt, now),
    });
  }

  return entries;
}

/**
 * Builds the canonical XML sitemap string shared by the admin sitemap route
 * and nightly cron sitemap cache generator.
 */
export function buildSitemapXml(
  entries: ReadonlyArray<EligibleSitemapEntry>,
  now: Date = new Date()
): { xml: string; urlCount: number } {
  const urls: string[] = [
    buildSitemapEntry("/", now, 1.0),
    buildSitemapEntry("/login", now, 0.3),
  ];

  for (const entry of entries) {
    urls.push(buildSitemapEntry(`/h/${entry.slug}`, entry.updatedAt, 0.8));
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>`;

  return { xml, urlCount: urls.length };
}
