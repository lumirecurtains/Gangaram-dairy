import { MetadataRoute } from 'next'
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore } from "firebase-admin/firestore";
import { getEligibleSitemapEntries } from "@/lib/seo/sitemapHelper";

export const revalidate = 60; // Revalidate sitemap every 60 seconds (F-002)

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");
  const now = new Date();

  const routes: MetadataRoute.Sitemap = [
    {
      url: siteUrl,
      lastModified: now,
      changeFrequency: 'daily',
      priority: 1,
    },
    {
      url: `${siteUrl}/login`,
      lastModified: now,
      changeFrequency: 'monthly',
      priority: 0.5,
    },
    {
      url: `${siteUrl}/onboarding`,
      lastModified: now,
      changeFrequency: 'monthly',
      priority: 0.8,
    }
  ];

  try {
    getAdminApp();
    const db = getFirestore();

    const eligibleEntries = await getEligibleSitemapEntries(db, now);
    for (const entry of eligibleEntries) {
      routes.push({
        url: `${siteUrl}/h/${entry.slug}`,
        lastModified: entry.updatedAt,
        changeFrequency: 'daily',
        priority: 0.8,
      });
    }
  } catch (err: unknown) {
    console.error("Sitemap generation error:", err);
  }

  return routes;
}
