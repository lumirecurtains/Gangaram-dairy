"use client";

import Link from "next/link";
import { AlertCircle } from "lucide-react";
import { StorefrontTopBar } from "@/lib/components/storefront/StorefrontTopBar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { FloatingCartButton } from "@/lib/components/cart/FloatingCartButton";
import {
  BranchMenuExperience,
  type StorefrontExperienceData,
} from "@/lib/components/storefront/BranchMenuExperience";
import type { PublicMenuItemDTO } from "@/lib/storefront/serverStorefrontLoader";
import type { PlatformLayoutDefaults } from "@/lib/storefront/storefrontHelpers";

interface RestaurantPageClientProps {
  initialStorefront: StorefrontExperienceData | null;
  initialMenuItems?: PublicMenuItemDTO[];
  initialError: string | null;
  initialPlatformConfig?: PlatformLayoutDefaults | null;
}

export default function RestaurantPageClient({
  initialStorefront,
  initialMenuItems,
  initialError,
  initialPlatformConfig = null,
}: RestaurantPageClientProps) {
  if (initialError) {
    return (
      <div className="min-h-screen flex flex-col">
        <StorefrontTopBar backHref="/" branchSubtitle="Storefront" />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 flex items-center justify-center px-4 focus:outline-none"
        >
          <div className="text-center">
            <AlertCircle
              className="w-16 h-16 mx-auto mb-4 opacity-30"
              style={{ color: "var(--text-secondary)" }}
            />
            <h2 className="text-xl font-bold mb-2 heading-tight">Restaurant not found</h2>
            <Link href="/" className="text-sm font-medium" style={{ color: "var(--primary)" }}>
              Go home
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const branchSubtitle = initialStorefront
    ? `${initialStorefront.name}${initialStorefront.city ? ` · ${initialStorefront.city}` : ""}`
    : "Fresh Kitchen";

  return (
    <div className="min-h-screen flex flex-col">
      <StorefrontTopBar backHref="/" branchSubtitle={branchSubtitle} />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 max-w-5xl 2xl:max-w-6xl mx-auto w-full px-4 pt-2 pb-28 md:pb-12 focus:outline-none"
      >
        {initialStorefront && (
          <BranchMenuExperience
            merchantId={initialStorefront.merchantId}
            slug={initialStorefront.slug}
            initialStorefront={initialStorefront}
            initialMenuItems={initialMenuItems}
            initialPlatformConfig={initialPlatformConfig}
          />
        )}
      </main>

      <Footer hasFloatingCart />
      <BottomNav />
      <FloatingCartButton />
    </div>
  );
}
