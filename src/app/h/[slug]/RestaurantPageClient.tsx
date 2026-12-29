"use client";

import Link from "next/link";
import { ArrowLeft, AlertCircle } from "lucide-react";
import { Navbar } from "@/lib/components/layout/Navbar";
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
        <Navbar />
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

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 max-w-7xl 2xl:max-w-[1440px] mx-auto w-full px-4 py-6 pb-24 md:pb-12 focus:outline-none"
      >
        <Link
          href="/"
          className="inline-flex items-center gap-1 min-h-[44px] px-2 -ml-2 rounded-lg text-sm mb-4 hover:opacity-80 active:scale-[0.98]"
          style={{ color: "var(--text-secondary)" }}
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back
        </Link>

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

      <Footer />
      <BottomNav />
      <FloatingCartButton />
    </div>
  );
}
