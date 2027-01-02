"use client";

// ============================================================
// CLEAN-SLATE VIDEO_1.MP4 BRANCH MENU EXPERIENCE
// Consumed by BOTH Unified Homepage (/) and Direct Storefront (/h/[slug]).
// - Exact video_1.mp4 editorial calm: 1-line headline, Search + obsidian Veg filter,
//   rounded-square category tiles, pure white 2-col cards (ZERO "+" / "-" clutter).
// - Gear 1 ("light"): Inline 0-ms QuickAddSheet (0 KB extra lazy JS).
// - Gear 2–4 ("signature"/"cinema"/"flagship"): Lazy 6-Beat PlateStudioComposer.
//
// Security: NEVER reads private merchants/{id} or deliveryZones via Client SDK.
// ============================================================

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import { Check, Package } from "lucide-react";
import { getFirebaseFirestore } from "@/lib/firebase";
import {
  collection,
  doc,
  query,
  where,
  onSnapshot,
} from "firebase/firestore";
import { useAdaptiveTierControl } from "@/lib/hooks/useAdaptiveTier";
import { useNetworkDelivery } from "@/lib/hooks/useNetworkDelivery";
import { hasRenderableFoodImage } from "@/lib/components/common/SafeFoodImage";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import { CategoryTabs } from "@/lib/components/menu/CategoryTabs";
import { ReviewsSection } from "@/lib/components/review/ReviewsSection";
import { MenuItemSkeleton } from "@/lib/components/common/Skeleton";
import { RestaurantSearch, type DietaryFilter, type MenuSortOption } from "@/lib/components/storefront/RestaurantSearch";
import { QuickAddSheet } from "@/lib/components/storefront/QuickAddSheet";
import {
  fetchPublicBranchMenu,
  PublicMenuFetchError,
} from "@/lib/storefront/publicMenuClient";
import type { PublicMenuItemDTO } from "@/lib/storefront/serverStorefrontLoader";
import {
  mergeLiveStorefrontSnapshot,
  mergeStorefrontLayoutConfig,
  sortMenuItemsByOrder,
  type PlatformLayoutDefaults,
} from "@/lib/storefront/storefrontHelpers";
import { type PackingZone } from "@/lib/storefront/culinaryMetadata";
import { clearBranchPlateDrafts } from "@/lib/storefront/plateComposerHelpers";
import type { PlateSealConfirmPayload } from "@/lib/components/storefront/PlateStudioComposer";

function CalmPorcelainLoadingOverlay() {
  return (
    <div
      role="status"
      aria-label="Preparing plate view"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-6"
    >
      <div className="w-40 h-40 rounded-full plate-rim flex items-center justify-center shadow-2xl">
        <span
          className="text-xs font-semibold"
          style={{ color: "var(--text-secondary)" }}
        >
          Preparing plate...
        </span>
      </div>
    </div>
  );
}

const PlateStudioComposer = dynamic(
  () =>
    import("@/lib/components/storefront/PlateStudioComposer").then(
      (m) => m.PlateStudioComposer
    ),
  {
    ssr: false,
    loading: () => <CalmPorcelainLoadingOverlay />,
  }
);

export interface StorefrontExperienceData {
  id?: string;
  merchantId: string;
  name: string;
  slug: string;
  city: string;
  isOnline?: boolean;
  brandColor: string | null;
  cuisine: string | null;
  openingHours: string | null;
  priceForTwo: number | null;
  promoBanner: string | null;
  onboardingStatus: string;
  averageRating?: number;
  reviewCount?: number;
  layoutConfig?: {
    showHeroBanner?: boolean;
    showSearch?: boolean;
    showCouponSlot?: boolean;
    showFeaturedSection?: boolean;
    showCategories?: boolean;
    showMenu?: boolean;
    showReviews?: boolean;
  };
}

export interface BranchMenuItemData {
  id: string;
  name: string;
  description: string;
  ourPrice: number;
  isAvailable: boolean;
  aggregatorPrice: number | null;
  category: string;
  imageUrl: string;
  veg: boolean;
  sortOrder: number;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
}

const MENU_REFRESH_DEDUPE_MS = 1500;

export interface BranchMenuExperienceProps {
  merchantId: string;
  slug?: string;
  initialStorefront?: StorefrontExperienceData | null;
  initialMenuItems?: PublicMenuItemDTO[];
  initialPlatformConfig?: PlatformLayoutDefaults | null;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
  fallbackBranchName?: string;
  fallbackCity?: string;
}

export function BranchMenuExperience({
  merchantId,
  slug,
  initialStorefront = null,
  initialMenuItems,
  initialPlatformConfig = null,
  orderingDisabled = false,
  onBlockedAdd,
  fallbackBranchName,
  fallbackCity,
}: BranchMenuExperienceProps) {
  const { tier: activeAdaptiveTier } = useAdaptiveTierControl();
  const { isOnline, reconnectEpoch } = useNetworkDelivery();

  const [storefront, setStorefront] = useState<StorefrontExperienceData | null>(
    initialStorefront
  );
  const [menuItems, setMenuItems] = useState<BranchMenuItemData[]>(() =>
    initialMenuItems !== undefined ? sortMenuItemsByOrder(initialMenuItems) : []
  );
  const [menuLoading, setMenuLoading] = useState<boolean>(
    initialMenuItems === undefined
  );
  const [menuError, setMenuError] = useState<string | null>(null);
  const [menuReloadSeq, setMenuReloadSeq] = useState<number>(0);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [dietaryFilter, setDietaryFilter] = useState<DietaryFilter>("all");
  const [sortBy, setSortBy] = useState<MenuSortOption>("recommended");
  const [activePlateSession, setActivePlateSession] = useState<{
    item: BranchMenuItemData;
    lockedMode: "quick" | "studio";
  } | null>(null);
  const [topIslandToast, setTopIslandToast] =
    useState<PlateSealConfirmPayload | null>(null);

  const hydratedInitialMerchantRef = useRef<string | null>(
    initialMenuItems !== undefined
      ? initialStorefront?.merchantId || merchantId
      : null
  );
  const hasLoadedMenuForMerchantRef = useRef<string | null>(
    initialMenuItems !== undefined
      ? initialStorefront?.merchantId || merchantId
      : null
  );
  const activeMerchantRef = useRef<string>(
    initialStorefront?.merchantId || merchantId
  );
  const menuRequestSeqRef = useRef<number>(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const inFlightMerchantRef = useRef<string | null>(null);
  const lastRefreshAttemptAtRef = useRef<number>(0);
  const lastReconnectEpochRef = useRef<number>(reconnectEpoch);
  const topIslandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInspectItemIdRef = useRef<string | null>(null);
  const prevBranchMerchantIdRef = useRef<string>(merchantId);

  useEffect(() => {
    return () => {
      if (topIslandTimerRef.current !== null) clearTimeout(topIslandTimerRef.current);
      activeAbortRef.current?.abort();
    };
  }, []);

  // Reset UI filters and clear ONLY outgoing branch plate drafts cleanly when switching branch
  useEffect(() => {
    const prevMerchantId = prevBranchMerchantIdRef.current;
    if (prevMerchantId && prevMerchantId !== merchantId) {
      clearBranchPlateDrafts(prevMerchantId);
    }
    prevBranchMerchantIdRef.current = merchantId;

    setSelectedCategory(null);
    setSearchQuery("");
    setDietaryFilter("all");
    setSortBy("recommended");
    setActivePlateSession(null);
    setMenuError(null);
    if (initialStorefront && initialStorefront.merchantId === merchantId) {
      setStorefront(initialStorefront);
    } else if (!initialStorefront) {
      setStorefront(null);
    }
    if (
      initialMenuItems !== undefined &&
      (initialStorefront?.merchantId || merchantId) === merchantId
    ) {
      hydratedInitialMerchantRef.current = merchantId;
      hasLoadedMenuForMerchantRef.current = merchantId;
      setMenuItems(sortMenuItemsByOrder(initialMenuItems));
      setMenuLoading(false);
    } else if (hydratedInitialMerchantRef.current !== merchantId) {
      hydratedInitialMerchantRef.current = null;
      hasLoadedMenuForMerchantRef.current = null;
      setMenuItems([]);
      setMenuLoading(true);
    }
  }, [merchantId, initialStorefront, initialMenuItems]);

  // Real-time public storefront listener (strictly public `storefronts` collection)
  useEffect(() => {
    if (!merchantId && !slug) return;
    const db = getFirebaseFirestore();

    if (slug) {
      const q = query(
        collection(db, "storefronts"),
        where("slug", "==", slug),
        where("onboardingStatus", "==", "LIVE")
      );
      const unsub = onSnapshot(q, (snap) => {
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          setStorefront((prev) =>
            mergeLiveStorefrontSnapshot(
              prev,
              docSnap.id,
              docSnap.data() as Record<string, unknown>,
              initialPlatformConfig
            )
          );
        }
      });
      return unsub;
    }

    const unsub = onSnapshot(doc(db, "storefronts", merchantId), (docSnap) => {
      if (docSnap.exists()) {
        setStorefront((prev) =>
          mergeLiveStorefrontSnapshot(
            prev,
            docSnap.id,
            docSnap.data() as Record<string, unknown>,
            initialPlatformConfig
          )
        );
      }
    });
    return unsub;
  }, [merchantId, slug, initialPlatformConfig]);

  const effectiveMerchantId = storefront?.merchantId || merchantId;
  activeMerchantRef.current = effectiveMerchantId;
  const effectiveBranchName =
    storefront?.name || fallbackBranchName || "Gangaram Dairy";

  const loadPublicMenu = useCallback(
    async (
      targetMerchantId: string,
      options: { background: boolean }
    ): Promise<void> => {
      if (!targetMerchantId) return;

      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      inFlightMerchantRef.current = targetMerchantId;
      const mySeq = ++menuRequestSeqRef.current;

      if (!options.background) {
        setMenuError(null);
        if (hasLoadedMenuForMerchantRef.current !== targetMerchantId) {
          setMenuLoading(true);
        }
      }

      try {
        const items = await fetchPublicBranchMenu(targetMerchantId, {
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          mySeq !== menuRequestSeqRef.current ||
          activeMerchantRef.current !== targetMerchantId
        ) {
          return;
        }
        hasLoadedMenuForMerchantRef.current = targetMerchantId;
        setMenuItems(sortMenuItemsByOrder(items));
        setMenuError(null);
        setMenuLoading(false);
      } catch (err: unknown) {
        if (
          controller.signal.aborted ||
          (err instanceof PublicMenuFetchError && err.code === "ABORTED")
        ) {
          return;
        }
        if (
          mySeq !== menuRequestSeqRef.current ||
          activeMerchantRef.current !== targetMerchantId
        ) {
          return;
        }
        console.error("Failed to fetch public branch menu:", err);
        if (
          !options.background &&
          hasLoadedMenuForMerchantRef.current !== targetMerchantId
        ) {
          setMenuError("Unable to load menu right now. Please try again.");
        }
        setMenuLoading(false);
      } finally {
        if (
          activeAbortRef.current === controller &&
          inFlightMerchantRef.current === targetMerchantId
        ) {
          inFlightMerchantRef.current = null;
        }
      }
    },
    []
  );

  // Public Menu API loader (preserves SSR initialMenuItems without Client SDK menu reads)
  useEffect(() => {
    if (!effectiveMerchantId) return;
    if (
      hydratedInitialMerchantRef.current === effectiveMerchantId &&
      menuReloadSeq === 0
    ) {
      hasLoadedMenuForMerchantRef.current = effectiveMerchantId;
      return;
    }

    void loadPublicMenu(effectiveMerchantId, { background: false });
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [effectiveMerchantId, menuReloadSeq, loadPublicMenu]);

  // Deduplicated stale-menu refresh on tab focus or visibility return (skipped while offline)
  useEffect(() => {
    if (!effectiveMerchantId || typeof window === "undefined") return;

    const triggerRefresh = () => {
      if (!isOnline) {
        return;
      }
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastRefreshAttemptAtRef.current < MENU_REFRESH_DEDUPE_MS) {
        return;
      }
      if (inFlightMerchantRef.current === effectiveMerchantId) {
        return;
      }
      lastRefreshAttemptAtRef.current = now;
      void loadPublicMenu(effectiveMerchantId, { background: true });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerRefresh();
      }
    };

    window.addEventListener("focus", triggerRefresh);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", triggerRefresh);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [effectiveMerchantId, isOnline, loadPublicMenu]);

  // Single deduplicated background refresh when browser connectivity transitions offline -> online
  useEffect(() => {
    if (reconnectEpoch === lastReconnectEpochRef.current) return;
    lastReconnectEpochRef.current = reconnectEpoch;
    if (!effectiveMerchantId || !isOnline) return;
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      return;
    }
    const now = Date.now();
    if (now - lastRefreshAttemptAtRef.current < MENU_REFRESH_DEDUPE_MS) {
      return;
    }
    if (inFlightMerchantRef.current === effectiveMerchantId) {
      return;
    }
    lastRefreshAttemptAtRef.current = now;
    void loadPublicMenu(effectiveMerchantId, { background: true });
  }, [effectiveMerchantId, isOnline, loadPublicMenu, reconnectEpoch]);

  const categories = useMemo(
    () => [...new Set(menuItems.map((item) => item.category).filter(Boolean))],
    [menuItems]
  );

  const categoryPreviews = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of menuItems) {
      if (
        item.category &&
        !map[item.category] &&
        hasRenderableFoodImage(item.imageUrl)
      ) {
        map[item.category] = item.imageUrl.trim();
      }
    }
    return map;
  }, [menuItems]);

  const filteredItems = useMemo(() => {
    let items = menuItems;
    if (dietaryFilter === "veg") {
      items = items.filter((item) => item.veg === true);
    } else if (dietaryFilter === "non_veg") {
      items = items.filter((item) => item.veg === false);
    }
    if (searchQuery.trim()) {
      const lowerQuery = searchQuery.toLowerCase();
      items = items.filter(
        (item) =>
          item.name.toLowerCase().includes(lowerQuery) ||
          item.category.toLowerCase().includes(lowerQuery)
      );
    } else if (selectedCategory) {
      items = items.filter((item) => item.category === selectedCategory);
    }
    if (sortBy === "price_asc") {
      return [...items].sort((a, b) => a.ourPrice - b.ourPrice);
    }
    if (sortBy === "price_desc") {
      return [...items].sort((a, b) => b.ourPrice - a.ourPrice);
    }
    return items;
  }, [menuItems, dietaryFilter, searchQuery, selectedCategory, sortBy]);

  const handleOpenItemStage = useCallback(
    (item: BranchMenuItemData) => {
      lastInspectItemIdRef.current = item.id;
      setActivePlateSession({
        item,
        lockedMode: activeAdaptiveTier === "light" ? "quick" : "studio",
      });
    },
    [activeAdaptiveTier]
  );

  const handleCloseItemStage = useCallback(() => {
    const returnId = lastInspectItemIdRef.current;
    setActivePlateSession(null);
    if (returnId && typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        const cardEl = document.getElementById(`product-${returnId}`);
        const triggerBtn = cardEl?.querySelector<HTMLButtonElement>("button");
        triggerBtn?.focus();
      });
    }
  }, []);

  const handleSealedConfirm = useCallback((payload: PlateSealConfirmPayload) => {
    setTopIslandToast(payload);
    if (topIslandTimerRef.current !== null) {
      clearTimeout(topIslandTimerRef.current);
    }
    topIslandTimerRef.current = setTimeout(() => {
      setTopIslandToast(null);
      topIslandTimerRef.current = null;
    }, 2600);
  }, []);

  const layoutConfig = mergeStorefrontLayoutConfig(
    storefront?.layoutConfig,
    initialPlatformConfig
  );

  const cityLabel = storefront?.city || fallbackCity || "";

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Transient Top Obsidian Dynamic Island Confirmation Pill (exact video_1.mp4 00:23) */}
      {topIslandToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 left-1/2 -translate-x-1/2 z-[70] max-w-[calc(100vw-24px)] overflow-hidden rounded-full bg-[#181512] text-white border border-white/15 shadow-2xl px-3 py-2 flex items-center gap-3 top-island-enter"
        >
          <span
            className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[#CCA777]/25 border border-[#CCA777]/45 text-[#F7F1E3] flex-shrink-0"
            aria-hidden="true"
          >
            <Package className="w-4 h-4" />
          </span>
          <div className="min-w-0 flex flex-col">
            <span className="text-xs sm:text-sm font-bold leading-tight truncate">
              Added to your bag
            </span>
            <span className="text-[11px] text-white/75 leading-tight truncate">
              {topIslandToast.heroName}
              {topIslandToast.extraCount > 0
                ? ` + ${topIslandToast.extraCount} extra${topIslandToast.extraCount === 1 ? "" : "s"}`
                : ""}
            </span>
          </div>
          <span
            className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-[#146C32] text-white flex-shrink-0"
            aria-hidden="true"
          >
            <Check className="w-4 h-4" />
          </span>
        </div>
      )}

      {/* Exact video_1.mp4 1-Line Editorial Headline (Zero double hero / zero banner clutter) */}
      <div className="pt-1">
        <h1 className="text-[26px] sm:text-3xl font-bold leading-tight heading-tight">
          <span style={{ color: "var(--text)" }}>Good food, </span>
          <span
            className="font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            made fresh
          </span>
        </h1>
        {cityLabel && (
          <span className="sr-only">
            {effectiveBranchName}, {cityLabel}
          </span>
        )}
      </div>

      {/* Rounded-full Search Pill + Solid Obsidian Filter & Sort Button */}
      {layoutConfig.showSearch && (
        <RestaurantSearch
          value={searchQuery}
          onSearch={setSearchQuery}
          dietaryFilter={dietaryFilter}
          onChangeDietary={setDietaryFilter}
          sortBy={sortBy}
          onChangeSort={setSortBy}
        />
      )}

      {/* Rounded-Square Category Icon/Thumbnail Rail */}
      {layoutConfig.showCategories && categories.length > 0 && !searchQuery.trim() && (
        <CategoryTabs
          categories={categories}
          selected={selectedCategory}
          onSelect={setSelectedCategory}
          categoryPreviews={categoryPreviews}
        />
      )}

      {/* Clean 2-Col Pure White Dish Cards (Zero "+" / "-" buttons on card face) */}
      {layoutConfig.showMenu && (
        <div>
          {menuLoading ? (
            <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5 sm:gap-5">
              {Array.from({ length: 6 }).map((_, i) => (
                <MenuItemSkeleton key={i} variant="minimal" />
              ))}
            </div>
          ) : menuError && menuItems.length === 0 ? (
            <div
              role="alert"
              className="text-center py-12 px-4 rounded-3xl border space-y-3"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <p className="font-semibold text-sm">{menuError}</p>
              <button
                type="button"
                onClick={() => setMenuReloadSeq((n) => n + 1)}
                className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-full text-xs sm:text-sm font-semibold bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
              >
                Retry
              </button>
            </div>
          ) : filteredItems.length === 0 ? (
            <div
              className="text-center py-12 rounded-3xl border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <p className="font-semibold text-sm">No items found</p>
              {(searchQuery || dietaryFilter !== "all" || sortBy !== "recommended" || selectedCategory) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setDietaryFilter("all");
                    setSortBy("recommended");
                    setSelectedCategory(null);
                  }}
                  className="inline-flex items-center justify-center min-h-[44px] px-4 text-sm mt-2 font-semibold hover:underline"
                  style={{ color: "var(--primary)" }}
                >
                  Show all dishes
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5 sm:gap-5">
              {filteredItems.map((item, idx) => (
                <MenuItemCard
                  key={item.id}
                  itemId={item.id}
                  name={item.name}
                  description={item.description}
                  ourPrice={item.ourPrice}
                  aggregatorPrice={item.aggregatorPrice}
                  category={item.category}
                  imageUrl={item.imageUrl}
                  veg={item.veg}
                  merchantId={effectiveMerchantId}
                  merchantName={effectiveBranchName}
                  isAvailable={item.isAvailable === true}
                  cardStyle="video_minimal"
                  priority={idx < 4}
                  orderingDisabled={orderingDisabled}
                  onBlockedAdd={onBlockedAdd}
                  measureUnit={item.measureUnit}
                  packingZone={item.packingZone}
                  onInspect={() => handleOpenItemStage(item)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Quiet Customer Reviews Section Below Menu */}
      {layoutConfig.showReviews && (
        <div className="pt-6">
          <ReviewsSection
            merchantId={effectiveMerchantId}
            averageRating={storefront?.averageRating}
            reviewCount={storefront?.reviewCount}
          />
        </div>
      )}

      {/* Dual-Speed Card Tap: Gear 1 = 0-ms inline QuickAddSheet; Gear 2–4 = Lazy 6-Beat PlateStudioComposer */}
      {activePlateSession &&
        (activePlateSession.lockedMode === "quick" ? (
          <QuickAddSheet
            item={activePlateSession.item}
            merchantId={effectiveMerchantId}
            merchantName={effectiveBranchName}
            orderingDisabled={orderingDisabled}
            onBlockedAdd={onBlockedAdd}
            onClose={handleCloseItemStage}
            onConfirmAdded={handleSealedConfirm}
          />
        ) : (
          <PlateStudioComposer
            heroItem={activePlateSession.item}
            allMenuItems={menuItems}
            merchantId={effectiveMerchantId}
            merchantName={effectiveBranchName}
            sessionTier={activeAdaptiveTier}
            orderingDisabled={orderingDisabled}
            onBlockedAdd={onBlockedAdd}
            onClose={handleCloseItemStage}
            onSealedConfirm={handleSealedConfirm}
          />
        ))}
    </div>
  );
}
