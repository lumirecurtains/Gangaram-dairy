"use client";

import { useState, useEffect } from "react";
import { getFirebaseFirestore } from "@/lib/firebase";
import { collection, query, where, getDocs, orderBy } from "firebase/firestore";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import {
  getFeaturedBadgeLabel,
  type FeaturedSectionRecord,
} from "@/lib/storefront/storefrontHelpers";
import {
  formatFreshBatchBadge,
  toTimestampMs,
} from "@/lib/storefront/culinaryMetadata";
import { Sparkles, TrendingUp, Flame, ChefHat, Star } from "lucide-react";

interface FeaturedSectionProps {
  merchantId: string;
  merchantName: string;
  menuItems: any[]; // The full loaded menu catalogue
  sections?: FeaturedSectionRecord[];
  loading?: boolean;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
  nowMs?: number | null;
  onInspectItem?: (item: any) => void;
}

export function FeaturedSection({
  merchantId,
  merchantName,
  menuItems,
  sections: providedSections,
  loading: providedLoading,
  orderingDisabled = false,
  onBlockedAdd,
  nowMs = null,
  onInspectItem,
}: FeaturedSectionProps) {
  const [fetchedSections, setFetchedSections] = useState<FeaturedSectionRecord[]>([]);
  const [fetchedLoading, setFetchedLoading] = useState(providedSections === undefined);

  useEffect(() => {
    // Avoid duplicate Firestore reads whenever parent supplies preloaded sections
    if (providedSections !== undefined) {
      return;
    }

    let active = true;
    async function loadSections() {
      if (!merchantId) {
        if (active) setFetchedLoading(false);
        return;
      }
      try {
        const db = getFirebaseFirestore();
        const q = query(
          collection(db, `merchants/${merchantId}/featuredSections`),
          where("isActive", "==", true),
          orderBy("priority", "desc")
        );
        const snap = await getDocs(q);
        if (!active) return;
        const fetched = snap.docs.map(
          (doc) => ({ id: doc.id, ...doc.data() }) as FeaturedSectionRecord
        );
        setFetchedSections(fetched);
      } catch (err) {
        console.error("Failed to load featured sections", err);
      } finally {
        if (active) setFetchedLoading(false);
      }
    }
    void loadSections();
    return () => {
      active = false;
    };
  }, [merchantId, providedSections]);

  const sections = providedSections ?? fetchedSections;
  const loading = providedSections !== undefined ? Boolean(providedLoading) : fetchedLoading;

  if (loading || sections.length === 0 || menuItems.length === 0) return null;

  const getSectionIcon = (type: string) => {
    switch (type) {
      case "best_seller":
        return <Star className="w-5 h-5 text-yellow-500 fill-yellow-500" aria-hidden="true" />;
      case "trending":
        return <TrendingUp className="w-5 h-5 text-blue-500" aria-hidden="true" />;
      case "todays_special":
        return <Flame className="w-5 h-5 text-orange-500" aria-hidden="true" />;
      case "chefs_recommendation":
        return <ChefHat className="w-5 h-5 text-purple-500" aria-hidden="true" />;
      default:
        return <Sparkles className="w-5 h-5 text-green-500" aria-hidden="true" />;
    }
  };

  return (
    <div className="space-y-8 pb-4">
      {sections.map((section, sectionIdx) => {
        if (section.isActive === false || !Array.isArray(section.itemIds)) return null;

        const populatedItems = section.itemIds
          .map((id) => menuItems.find((m) => m.id === id))
          .filter((item) => item && item.isAvailable);

        if (populatedItems.length === 0) return null;

        const badgeLabel = getFeaturedBadgeLabel(section.sectionType);

        return (
          <section key={section.id} className="pt-2" aria-label={section.name}>
            <h2 className="text-xl font-bold flex items-center gap-2 mb-4 heading-tight">
              {getSectionIcon(section.sectionType)}
              {section.name}
            </h2>

            {/* Horizontal scroll snapping carousel for featured items */}
            <div className="flex overflow-x-auto gap-4 pb-4 scrollbar-none snap-x snap-mandatory">
              {populatedItems.map((item, itemIdx) => (
                <div
                  key={item.id}
                  className="w-[280px] sm:w-[300px] snap-start flex-shrink-0"
                >
                  <MenuItemCard
                    itemId={item.id}
                    name={item.name}
                    description={item.description}
                    ourPrice={item.ourPrice}
                    aggregatorPrice={item.aggregatorPrice}
                    category={item.category}
                    imageUrl={item.imageUrl}
                    veg={item.veg}
                    merchantId={merchantId}
                    merchantName={merchantName}
                    baseCost={item.baseCost}
                    hotelProfit={item.hotelProfit}
                    isAvailable={item.isAvailable}
                    badgeLabel={badgeLabel}
                    variant="vertical"
                    priority={sectionIdx === 0 && itemIdx < 2}
                    imageSizes="(max-width: 640px) 280px, 300px"
                    orderingDisabled={orderingDisabled}
                    onBlockedAdd={onBlockedAdd}
                    measureUnit={item.measureUnit}
                    packingZone={item.packingZone}
                    purityNote={item.purityNote}
                    freshBatchLabel={formatFreshBatchBadge(
                      typeof item.freshBatchAtMs === "number"
                        ? item.freshBatchAtMs
                        : toTimestampMs(item.freshBatchAt),
                      nowMs
                    )}
                    onInspect={onInspectItem ? () => onInspectItem(item) : undefined}
                  />
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
