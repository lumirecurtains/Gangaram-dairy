// ============================================================
// /h/[slug] — Restaurant Detail Page (Server Component)
// Module 11 — generateMetadata for dynamic OG tags + SEO
// ============================================================

import type { Metadata } from "next";
import RestaurantPageClient from "./RestaurantPageClient";
import { getCachedStorefrontBySlug } from "@/lib/storefront/serverStorefrontLoader";

interface PageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Generates dynamic metadata for the restaurant detail page,
 * including OpenGraph tags, canonical URL, and structured schema.
 * Reuses the request-scoped React.cache() loader shared with RestaurantDetailPage.
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const siteUrl =
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : "http://localhost:3000");

  const result = await getCachedStorefrontBySlug(slug);

  if (result.status === "error") {
    return {
      title: "Gangaram - Order Direct, Save on Fees",
      description: "Order food directly from your favourite restaurants.",
    };
  }

  if (result.status === "not_found") {
    return {
      title: "Restaurant Not Found - Gangaram",
      robots: { index: false },
    };
  }

  const { storefront: data, seo } = result;

  const title = seo.metaTitleOverride
    ? seo.metaTitleOverride
    : `${data.name} - Order Direct, Save on Fees`;

  const description = seo.metaDescriptionOverride
    ? seo.metaDescriptionOverride
    : `Order from ${data.name} in ${data.city}. ${data.cuisine ? data.cuisine + "." : ""} Better prices, no aggregator markups.`;

  const canonicalUrl = `${siteUrl}/h/${slug}`;
  const ogImage = seo.ogImageUrl || data.promoBanner || null;

  return {
    title,
    description,
    robots: seo.canIndex ? { index: true, follow: true } : { index: false },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName: "Gangaram",
      images: ogImage
        ? [
            {
              url: ogImage,
              width: 1200,
              height: 630,
              alt: data.name,
            },
          ]
        : [],
      type: "website",
      locale: "en_IN",
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ogImage ? [ogImage] : [],
    },
    alternates: {
      canonical: canonicalUrl,
    },
    other: {
      "application-ld+json": JSON.stringify({
        "@context": "https://schema.org",
        "@type": "Restaurant",
        name: data.name,
        description,
        url: canonicalUrl,
        image: ogImage,
        servesCuisine: data.cuisine || "Indian",
        address: {
          "@type": "PostalAddress",
          addressLocality: data.city,
          addressCountry: "IN",
        },
      }),
    },
  };
}

/**
 * Server component that renders the interactive client component.
 * Initial storefront & strictly allowlisted public menu data are fetched
 * once server-side via React.cache(), then the client component reconciles
 * live online/availability updates.
 */
export default async function RestaurantDetailPage({ params }: PageProps) {
  const { slug } = await params;
  const result = await getCachedStorefrontBySlug(slug);

  const initialStorefront = result.status === "ok" ? result.storefront : null;
  const initialMenuItems = result.status === "ok" ? result.menuItems : undefined;
  const initialError =
    result.status === "not_found"
      ? "Restaurant not found"
      : result.status === "error"
        ? "Failed to load restaurant"
        : null;

  return (
    <RestaurantPageClient
      initialStorefront={initialStorefront}
      initialMenuItems={initialMenuItems}
      initialError={initialError}
      initialPlatformConfig={result.platformConfig}
    />
  );
}
