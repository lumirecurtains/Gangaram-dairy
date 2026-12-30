"use client";

import { Clock, MapPin, IndianRupee, Star, Flame } from "lucide-react";
import {
  SafeFoodImage,
  getSafeHttpsImageUrl,
} from "@/lib/components/common/SafeFoodImage";

interface HeroBannerProps {
  name: string;
  cuisine: string | null;
  isOnline?: boolean;
  openingHours: string | null;
  priceForTwo: number | null;
  averageRating?: number;
  reviewCount?: number;
  city: string;
  brandColor: string | null;
  promoBanner: string | null;
  freshBatchCount?: number;
}

export function HeroBanner({
  name,
  cuisine,
  isOnline,
  openingHours,
  priceForTwo,
  averageRating,
  reviewCount,
  city,
  brandColor,
  promoBanner,
  freshBatchCount,
}: HeroBannerProps) {
  const safePromoBanner = getSafeHttpsImageUrl(promoBanner);
  const showFreshCount =
    typeof freshBatchCount === "number" && freshBatchCount > 0;

  return (
    <div
      className="rounded-2xl p-6 relative overflow-hidden hero-mood-surface"
      style={{
        background: brandColor || "#1E1916",
      }}
    >
      {/* Subtle 1px specular top edge (visible on Gear 3/4 via CSS) */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px z-20 hero-specular-edge"
      />

      {safePromoBanner && (
        <div className="absolute inset-0 pointer-events-none">
          <SafeFoodImage
            src={safePromoBanner}
            alt=""
            priority
            sizes="100vw"
            fallbackVariant="neutral"
            className="object-cover"
          />
        </div>
      )}

      {/* Extra solid dark scrim when a banner photo is rendered */}
      {safePromoBanner && (
        <div
          className="absolute inset-0 bg-black/65 pointer-events-none"
          aria-hidden="true"
        />
      )}

      {/* Unconditional WCAG AA dark gradient scrim over ANY custom brandColor (>= 4.95:1 even on #FFFFFF) */}
      <div
        className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/65 to-black/60 pointer-events-none"
        aria-hidden="true"
      />

      <div className="relative flex items-start justify-between gap-3 z-10">
        <div>
          <h1 className="text-2xl md:text-3xl font-extrabold text-white mb-2 heading-tight">
            {name}
          </h1>
          <div className="flex flex-wrap items-center gap-2.5 text-sm text-white/90">
            {cuisine && <span>{cuisine}</span>}
            {isOnline !== undefined && (
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                  isOnline
                    ? "bg-[#146C32] text-white"
                    : "bg-[#B91C1C] text-white"
                }`}
              >
                {isOnline ? "Open" : "Closed"}
              </span>
            )}
            {showFreshCount && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#146C32] text-white">
                <Flame className="w-3 h-3" aria-hidden="true" />
                {freshBatchCount === 1
                  ? "1 Fresh Out"
                  : `${freshBatchCount} Fresh Out`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4 mt-3 text-sm text-white/90">
            {openingHours && (
              <span className="flex items-center gap-1">
                <Clock className="w-4 h-4" aria-hidden="true" /> {openingHours}
              </span>
            )}
            {priceForTwo && (
              <span className="flex items-center gap-1">
                <IndianRupee className="w-4 h-4" aria-hidden="true" /> {priceForTwo} for two
              </span>
            )}
            {averageRating && averageRating > 0 && (
              <span className="flex items-center gap-1">
                <Star className="w-4 h-4 fill-yellow-400 text-yellow-400" aria-hidden="true" />
                {averageRating.toFixed(1)} ({reviewCount || 0})
              </span>
            )}
          </div>
        </div>
        {city && (
          <span className="flex items-center gap-1 text-white/90 text-xs flex-shrink-0">
            <MapPin className="w-3 h-3" aria-hidden="true" /> {city}
          </span>
        )}
      </div>
    </div>
  );
}
