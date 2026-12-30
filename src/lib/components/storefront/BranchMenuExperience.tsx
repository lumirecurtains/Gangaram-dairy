"use client";

// ============================================================
// SHARED BRANCH MENU EXPERIENCE (Step 2 — Batch 5)
// Consumed by BOTH Unified Homepage (/) and Direct Storefront (/h/[slug]).
// Reuses HeroBanner, PriceComparison, CustomerBanners, RestaurantSearch,
// CouponSlot, FeaturedSection, CategoryTabs, MenuItemCard/DishCardShell,
// ReviewsSection, and storefrontHelpers without duplication.
//
// Security: NEVER reads private merchants/{id} or deliveryZones via Client SDK.
// ============================================================

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import { Check, Compass } from "lucide-react";
import { getFirebaseFirestore } from "@/lib/firebase";
import {
  collection,
  doc,
  query,
  where,
  onSnapshot,
  getDocs,
  orderBy,
} from "firebase/firestore";
import { useAuth, useCart } from "@/lib/contexts";
import { useAdaptiveTierControl } from "@/lib/hooks/useAdaptiveTier";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import { CategoryTabs } from "@/lib/components/menu/CategoryTabs";
import { PriceComparison } from "@/lib/components/menu/PriceComparison";
import { ReviewsSection } from "@/lib/components/review/ReviewsSection";
import { MenuItemSkeleton } from "@/lib/components/common/Skeleton";
import { showToast } from "@/lib/components/common/Toast";
import { HeroBanner } from "@/lib/components/storefront/HeroBanner";
import { CouponSlot, type StorefrontCoupon } from "@/lib/components/storefront/CouponSlot";
import { FeaturedSection } from "@/lib/components/storefront/FeaturedSection";
import type { PublicMenuItemDTO } from "@/lib/storefront/serverStorefrontLoader";
import { RestaurantSearch } from "@/lib/components/storefront/RestaurantSearch";
import {
  CustomerBanners,
  type StorefrontBanner,
} from "@/lib/components/storefront/CustomerBanners";
import { resolveCouponEligibility } from "@/lib/promotions/resolvers/couponResolver";
import {
  mergeLiveStorefrontSnapshot,
  mergeStorefrontLayoutConfig,
  resolveDishBadgeMap,
  sortMenuItemsByOrder,
  type FeaturedSectionRecord,
  type PlatformLayoutDefaults,
} from "@/lib/storefront/storefrontHelpers";
import {
  formatFreshBatchBadge,
  rankMenuByCompass,
  toTimestampMs,
  type PackingZone,
  type TasteProfile,
} from "@/lib/storefront/culinaryMetadata";
import type { PlateSealConfirmPayload } from "@/lib/components/storefront/PlateStudioComposer";

const PlateStudioComposer = dynamic(
  () =>
    import("@/lib/components/storefront/PlateStudioComposer").then(
      (m) => m.PlateStudioComposer
    ),
  { ssr: false }
);

const TasteCompassSheet = dynamic(
  () =>
    import("@/lib/components/storefront/TasteCompassSheet").then(
      (m) => m.TasteCompassSheet
    ),
  { ssr: false }
);

const INLINE_CRAVING_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  target: TasteProfile;
}> = [
  { id: "sweet_light", label: "Sweet & Light", target: { sweetSpicy: 18, lightFeast: 25 } },
  { id: "sweet_feast", label: "Sweet Box", target: { sweetSpicy: 16, lightFeast: 80 } },
  { id: "spicy_snack", label: "Spicy Snack", target: { sweetSpicy: 82, lightFeast: 28 } },
  { id: "hearty_feast", label: "Hearty Feast", target: { sweetSpicy: 76, lightFeast: 82 } },
];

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
  baseCost?: number;
  hotelProfit?: number;
  isAvailable: boolean;
  aggregatorPrice: number | null;
  category: string;
  imageUrl: string;
  veg: boolean;
  sortOrder: number;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
  tasteProfile?: TasteProfile | null;
  purityNote?: string | null;
  freshBatchAtMs?: number | null;
  freshBatchAt?: unknown;
}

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

function resolveItemFreshBatchAtMs(item: {
  freshBatchAtMs?: number | null;
  freshBatchAt?: unknown;
}): number | null {
  if (typeof item.freshBatchAtMs === "number" && Number.isFinite(item.freshBatchAtMs)) {
    return item.freshBatchAtMs;
  }
  return toTimestampMs(item.freshBatchAt);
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
  const { user } = useAuth();
  const { items: cartItems } = useCart();
  const { tier } = useAdaptiveTierControl();

  const [storefront, setStorefront] = useState<StorefrontExperienceData | null>(
    initialStorefront
  );
  const [menuItems, setMenuItems] = useState<BranchMenuItemData[]>(() =>
    initialMenuItems !== undefined ? sortMenuItemsByOrder(initialMenuItems) : []
  );
  const [menuLoading, setMenuLoading] = useState<boolean>(
    initialMenuItems === undefined
  );
  const [featuredSections, setFeaturedSections] = useState<FeaturedSectionRecord[]>([]);
  const [featuredLoading, setFeaturedLoading] = useState(true);
  const [banners, setBanners] = useState<StorefrontBanner[]>([]);
  const [coupons, setCoupons] = useState<StorefrontCoupon[]>([]);
  const [couponsLoading, setCouponsLoading] = useState(true);
  const [highlightedProduct, setHighlightedProduct] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  // Hydration-safe freshness clock: strictly null on SSR & first client render
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [activePlateItem, setActivePlateItem] = useState<BranchMenuItemData | null>(null);
  const [compassOpen, setCompassOpen] = useState<boolean>(false);
  const [activeCravingPreset, setActiveCravingPreset] = useState<string | null>(null);
  const [topIslandToast, setTopIslandToast] = useState<PlateSealConfirmPayload | null>(
    null
  );

  const hydratedInitialMerchantRef = useRef<string | null>(
    initialMenuItems !== undefined
      ? initialStorefront?.merchantId || merchantId
      : null
  );
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const topIslandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInspectItemIdRef = useRef<string | null>(null);

  // Hydration-safe 60s clock tick strictly post-mount
  useEffect(() => {
    const syncClock = () => setNowMs(Date.now());
    syncClock();
    const interval = setInterval(syncClock, 60_000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
      if (topIslandTimerRef.current !== null) clearTimeout(topIslandTimerRef.current);
    };
  }, []);

  // Reset UI filters cleanly when switching branch
  useEffect(() => {
    setSelectedCategory(null);
    setSearchQuery("");
    setHighlightedProduct(null);
    setActivePlateItem(null);
    setCompassOpen(false);
    setActiveCravingPreset(null);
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
      setMenuItems(sortMenuItemsByOrder(initialMenuItems));
      setMenuLoading(false);
    } else if (hydratedInitialMerchantRef.current !== merchantId) {
      hydratedInitialMerchantRef.current = null;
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
  const effectiveBranchName =
    storefront?.name || fallbackBranchName || "Gangaram Dairy";
  const effectiveCity = storefront?.city || fallbackCity || "";

  // Real-time menu listener (public subcollection when storefront is LIVE)
  useEffect(() => {
    if (!effectiveMerchantId) return;
    if (hydratedInitialMerchantRef.current !== effectiveMerchantId) {
      setMenuLoading(true);
    }
    const db = getFirebaseFirestore();
    const menuRef = collection(db, `merchants/${effectiveMerchantId}/menus`);
    const unsub = onSnapshot(
      menuRef,
      (snap) => {
        const items = snap.docs.map(
          (d) => ({ id: d.id, ...d.data() }) as BranchMenuItemData
        );
        setMenuItems(sortMenuItemsByOrder(items));
        setMenuLoading(false);
      },
      (err) => {
        console.error("Failed to subscribe to branch menu:", err);
        if (hydratedInitialMerchantRef.current !== effectiveMerchantId) {
          setMenuItems([]);
        }
        setMenuLoading(false);
      }
    );
    return unsub;
  }, [effectiveMerchantId]);

  // One-shot featured sections load (shared between FeaturedSection & dish badges)
  useEffect(() => {
    if (!effectiveMerchantId) return;
    let active = true;
    setFeaturedLoading(true);

    const loadFeatured = async () => {
      try {
        const db = getFirebaseFirestore();
        const q = query(
          collection(db, `merchants/${effectiveMerchantId}/featuredSections`),
          where("isActive", "==", true),
          orderBy("priority", "desc")
        );
        const snap = await getDocs(q);
        if (!active) return;
        const fetched = snap.docs.map(
          (d) => ({ id: d.id, ...d.data() }) as FeaturedSectionRecord
        );
        setFeaturedSections(fetched);
      } catch (err) {
        console.error("Failed to load featured sections", err);
        if (active) setFeaturedSections([]);
      } finally {
        if (active) setFeaturedLoading(false);
      }
    };

    void loadFeatured();
    return () => {
      active = false;
    };
  }, [effectiveMerchantId]);

  // One-shot banners fetch (merchant + global active banners) with stale-response cancellation
  useEffect(() => {
    if (!effectiveMerchantId) return;
    let cancelled = false;

    const loadBanners = async () => {
      try {
        const db = getFirebaseFirestore();
        const qMerchant = query(
          collection(db, `merchants/${effectiveMerchantId}/banners`),
          where("isActive", "==", true)
        );
        const qGlobal = query(
          collection(db, "globalBanners"),
          where("isActive", "==", true)
        );

        const [merchantSnap, globalSnap] = await Promise.all([
          getDocs(qMerchant),
          getDocs(qGlobal),
        ]);
        if (cancelled) return;

        const now = Date.now();
        const allDocs = [
          ...merchantSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
          ...globalSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
        ] as Array<StorefrontBanner & { startDate?: unknown; endDate?: unknown; priority?: number }>;

        const validBanners = allDocs.filter((b) => {
          const startMs = toTimestampMs(b.startDate) ?? 0;
          const endMs = toTimestampMs(b.endDate) ?? Infinity;
          return now >= startMs && now <= endMs;
        });

        const uniqueBanners = Array.from(
          new Map(validBanners.map((item) => [item.id, item])).values()
        );
        setBanners(uniqueBanners.sort((a, b) => (b.priority || 0) - (a.priority || 0)));
      } catch (err) {
        console.error("Failed to load banners:", err);
        if (!cancelled) setBanners([]);
      }
    };

    void loadBanners();
    return () => {
      cancelled = true;
    };
  }, [effectiveMerchantId]);

  // One-shot coupons fetch (shared with CouponSlot to eliminate duplicate reads)
  useEffect(() => {
    if (!effectiveMerchantId) return;
    let cancelled = false;
    setCouponsLoading(true);

    const loadCoupons = async () => {
      try {
        const db = getFirebaseFirestore();
        const qMerchant = query(
          collection(db, "coupons"),
          where("merchantId", "==", effectiveMerchantId),
          where("isActive", "==", true)
        );
        const qGlobal = query(
          collection(db, "coupons"),
          where("merchantId", "==", null),
          where("isActive", "==", true)
        );

        const [merchantSnap, globalSnap] = await Promise.all([
          getDocs(qMerchant),
          getDocs(qGlobal),
        ]);
        if (cancelled) return;

        const fetched = [...merchantSnap.docs, ...globalSnap.docs].map((d) => ({
          id: d.id,
          ...d.data(),
        })) as StorefrontCoupon[];
        setCoupons(fetched);
      } catch (err) {
        console.error("Failed to load coupons:", err);
        if (!cancelled) setCoupons([]);
      } finally {
        if (!cancelled) setCouponsLoading(false);
      }
    };

    void loadCoupons();
    return () => {
      cancelled = true;
    };
  }, [effectiveMerchantId]);

  const handleBannerClick = useCallback(
    (banner: StorefrontBanner) => {
      if (banner.linkType === "category" && banner.linkTarget) {
        setSelectedCategory(banner.linkTarget);
        setSearchQuery("");
      } else if (banner.linkType === "product" && banner.linkTarget) {
        setSelectedCategory(null);
        setSearchQuery("");
        setHighlightedProduct(banner.linkTarget);

        if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current);
        if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);

        scrollTimerRef.current = setTimeout(() => {
          const el = document.getElementById(`product-${banner.linkTarget}`);
          if (el) {
            const y = el.getBoundingClientRect().top + window.scrollY - 100;
            window.scrollTo({ top: y, behavior: "smooth" });
          }
          scrollTimerRef.current = null;
        }, 150);

        highlightTimerRef.current = setTimeout(() => {
          setHighlightedProduct(null);
          highlightTimerRef.current = null;
        }, 3000);
      } else if (banner.linkType === "coupon" && banner.linkTarget) {
        const coupon = coupons.find((c) => c.id === banner.linkTarget);
        if (!coupon) {
          showToast(`Promo code ${banner.linkTarget} is currently unavailable.`, "error");
          return;
        }

        const context = {
          userId: user?.uid || "guest",
          isFirstOrder: false,
          cartItems: cartItems as any,
          cartCategories: [
            ...new Set(
              cartItems
                .map((i: any) => menuItems.find((m) => m.id === i.itemId)?.category)
                .filter((cat): cat is string => Boolean(cat))
            ),
          ],
          currentTimeMs: Date.now(),
        };

        const result = resolveCouponEligibility(coupon, context);
        if (result.eligible) {
          showToast(
            `Offer Available! Apply code ${banner.linkTarget} at checkout for ${coupon.discountPercent}% OFF.`,
            "success"
          );
        } else {
          showToast(
            `Offer ${banner.linkTarget}: ${result.reason || "Add participating items to your cart to unlock."}`,
            "info"
          );
        }
      }
    },
    [coupons, user, cartItems, menuItems]
  );

  const dishBadgeMap = useMemo(
    () => resolveDishBadgeMap(featuredSections),
    [featuredSections]
  );

  const categories = useMemo(
    () => [...new Set(menuItems.map((item) => item.category).filter(Boolean))],
    [menuItems]
  );

  const filteredItems = useMemo(() => {
    let items = menuItems;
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
    return items;
  }, [menuItems, searchQuery, selectedCategory]);

  const totalAggregatorPrice = menuItems.reduce(
    (sum, item) => sum + (item.aggregatorPrice || item.ourPrice),
    0
  );
  const totalOurPrice = menuItems.reduce((sum, item) => sum + item.ourPrice, 0);
  const avgSavingsPercent =
    totalAggregatorPrice > 0
      ? Math.round(((totalAggregatorPrice - totalOurPrice) / totalAggregatorPrice) * 100)
      : 0;

  const handleOpenPlateComposer = useCallback((item: BranchMenuItemData) => {
    lastInspectItemIdRef.current = item.id;
    setActivePlateItem(item);
  }, []);

  const handleClosePlateComposer = useCallback(() => {
    const returnId = lastInspectItemIdRef.current;
    setActivePlateItem(null);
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

  const freshBatchCount = useMemo(() => {
    if (nowMs === null) return 0;
    let count = 0;
    for (const item of menuItems) {
      if (
        item.isAvailable !== false &&
        formatFreshBatchBadge(resolveItemFreshBatchAtMs(item), nowMs) !== null
      ) {
        count += 1;
      }
    }
    return count;
  }, [menuItems, nowMs]);

  const inlineCravingMatches = useMemo(() => {
    if (!activeCravingPreset) return [];
    const preset = INLINE_CRAVING_PRESETS.find((p) => p.id === activeCravingPreset);
    if (!preset) return [];
    return rankMenuByCompass(menuItems, preset.target, 4);
  }, [activeCravingPreset, menuItems]);

  const isHighTierCompass = tier === "cinema" || tier === "flagship";

  const layoutConfig = mergeStorefrontLayoutConfig(
    storefront?.layoutConfig,
    initialPlatformConfig
  );

  return (
    <div className="space-y-6">
      {/* Transient Top Dynamic Island Confirmation Pill (post-seal Beat 5) */}
      {topIslandToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 left-1/2 -translate-x-1/2 z-[70] max-w-[calc(100vw-24px)] overflow-hidden rounded-full bg-[#181512] text-white border border-white/15 shadow-xl px-3.5 py-2 flex items-center gap-2.5 top-island-enter"
        >
          <span
            className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#146C32] text-white flex-shrink-0"
            aria-hidden="true"
          >
            <Check className="w-3.5 h-3.5" />
          </span>
          <span className="text-xs sm:text-sm font-semibold truncate">
            Added to your bag · {topIslandToast.heroName}
            {topIslandToast.extraCount > 0
              ? ` + ${topIslandToast.extraCount} extra${topIslandToast.extraCount === 1 ? "" : "s"}`
              : ""}
          </span>
          <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-white/10 text-white/90 flex-shrink-0">
            {topIslandToast.modeLabel}
          </span>
        </div>
      )}

      {/* 1. Hero Banner Slot */}
      {layoutConfig.showHeroBanner && (
        <HeroBanner
          name={effectiveBranchName}
          cuisine={storefront?.cuisine ?? null}
          isOnline={storefront?.isOnline}
          openingHours={storefront?.openingHours ?? null}
          priceForTwo={storefront?.priceForTwo ?? null}
          averageRating={storefront?.averageRating}
          reviewCount={storefront?.reviewCount}
          city={effectiveCity}
          brandColor={storefront?.brandColor ?? null}
          promoBanner={storefront?.promoBanner ?? null}
          freshBatchCount={freshBatchCount}
        />
      )}

      {/* Savings Banner */}
      {layoutConfig.showMenu && avgSavingsPercent > 0 && (
        <PriceComparison ourPrice={totalOurPrice} aggregatorPrice={totalAggregatorPrice} />
      )}

      {/* Smart Banner Engine Slot */}
      {banners.length > 0 && (
        <CustomerBanners banners={banners} onBannerClick={handleBannerClick} />
      )}

      {/* 2. Search Bar + Living Taste Compass Trigger */}
      {layoutConfig.showSearch && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <RestaurantSearch onSearch={setSearchQuery} />
            </div>
            {menuItems.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCompassOpen((prev) => !prev);
                }}
                aria-expanded={compassOpen}
                aria-label="Open Taste Compass"
                className="inline-flex items-center justify-center gap-1.5 min-h-[46px] min-w-[46px] px-3 sm:px-4 rounded-xl border text-xs sm:text-sm font-semibold flex-shrink-0 transition-colors"
                style={{
                  background: compassOpen ? "var(--brass-rail)" : "var(--surface)",
                  borderColor: compassOpen ? "var(--brass-text)" : "var(--border)",
                  color: compassOpen ? "var(--brass-text)" : "var(--text)",
                }}
              >
                <Compass className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Mood</span>
              </button>
            )}
          </div>

          {/* Gear 1 ("light"): zero-JS inline craving preset chips */}
          {compassOpen && tier === "light" && (
            <div className="space-y-2.5 p-3 rounded-2xl border" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
              <div className="flex flex-wrap gap-2">
                {INLINE_CRAVING_PRESETS.map((preset) => {
                  const isActive = activeCravingPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setActiveCravingPreset(isActive ? null : preset.id)}
                      className="min-h-[44px] px-3 rounded-full text-xs font-semibold border"
                      style={
                        isActive
                          ? { background: "var(--primary-fill)", color: "#FFFFFF", borderColor: "var(--primary-fill)" }
                          : { background: "var(--bg)", color: "var(--text)", borderColor: "var(--border)" }
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              {inlineCravingMatches.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {inlineCravingMatches.map((match) => (
                    <button
                      key={match.id}
                      type="button"
                      onClick={() => handleOpenPlateComposer(match)}
                      className="min-h-[44px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2"
                      style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                    >
                      <span className="text-xs font-semibold truncate">{match.name}</span>
                      <span className="text-xs font-bold tabular-nums flex-shrink-0">₹{match.ourPrice}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Gear 2 ("signature"): inline 4-quadrant selector (0 extra sheet JS) */}
          {compassOpen && tier === "signature" && (
            <div className="space-y-2.5 p-3.5 rounded-2xl border" style={{ background: "var(--surface)", borderColor: "var(--brass-border)" }}>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {INLINE_CRAVING_PRESETS.map((preset) => {
                  const isActive = activeCravingPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setActiveCravingPreset(isActive ? null : preset.id)}
                      className="min-h-[48px] px-3 py-2 rounded-xl border text-xs font-bold transition-colors"
                      style={
                        isActive
                          ? { background: "var(--brass-rail)", color: "var(--brass-text)", borderColor: "var(--brass-text)" }
                          : { background: "var(--bg)", color: "var(--text)", borderColor: "var(--border)" }
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              {inlineCravingMatches.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {inlineCravingMatches.map((match) => (
                    <button
                      key={match.id}
                      type="button"
                      onClick={() => handleOpenPlateComposer(match)}
                      className="min-h-[44px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2"
                      style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                    >
                      <span className="text-xs font-semibold truncate">{match.name}</span>
                      <span className="text-xs font-bold tabular-nums flex-shrink-0">₹{match.ourPrice}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 3. Coupon Slot */}
      {layoutConfig.showCouponSlot && (
        <CouponSlot
          merchantId={effectiveMerchantId}
          menuItems={menuItems}
          coupons={coupons}
          loading={couponsLoading}
        />
      )}

      {/* 4. Featured Section Slot */}
      {layoutConfig.showFeaturedSection && (
        <FeaturedSection
          merchantId={effectiveMerchantId}
          merchantName={effectiveBranchName}
          menuItems={menuItems}
          sections={featuredSections}
          loading={featuredLoading}
          orderingDisabled={orderingDisabled}
          onBlockedAdd={onBlockedAdd}
          nowMs={nowMs}
          onInspectItem={handleOpenPlateComposer}
        />
      )}

      {/* 5. Category Navigation Slot */}
      {layoutConfig.showCategories && categories.length > 0 && !searchQuery.trim() && (
        <div className="sticky top-[64px] z-20 py-2" style={{ background: "var(--bg)" }}>
          <CategoryTabs
            categories={categories}
            selected={selectedCategory}
            onSelect={setSelectedCategory}
          />
        </div>
      )}

      {/* 6. Menu Items Slot */}
      {layoutConfig.showMenu && (
        <div className="pt-2">
          {menuLoading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 lg:gap-5">
              {Array.from({ length: 6 }).map((_, i) => (
                <MenuItemSkeleton key={i} variant="vertical" />
              ))}
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="text-center py-12">
              <p className="font-medium">No items found</p>
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="inline-flex items-center justify-center min-h-[44px] px-4 text-sm mt-2 font-medium hover:underline"
                  style={{ color: "var(--primary)" }}
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 lg:gap-5">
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
                  baseCost={item.baseCost}
                  hotelProfit={item.hotelProfit}
                  isAvailable={item.isAvailable === true}
                  isHighlighted={highlightedProduct === item.id}
                  badgeLabel={dishBadgeMap[item.id] ?? null}
                  variant="vertical"
                  priority={idx < 3}
                  orderingDisabled={orderingDisabled}
                  onBlockedAdd={onBlockedAdd}
                  measureUnit={item.measureUnit}
                  packingZone={item.packingZone}
                  purityNote={item.purityNote}
                  freshBatchLabel={formatFreshBatchBadge(
                    resolveItemFreshBatchAtMs(item),
                    nowMs
                  )}
                  onInspect={() => handleOpenPlateComposer(item)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 7. Reviews Section Slot */}
      {layoutConfig.showReviews && (
        <div className="pt-8">
          <ReviewsSection
            merchantId={effectiveMerchantId}
            averageRating={storefront?.averageRating}
            reviewCount={storefront?.reviewCount}
          />
        </div>
      )}

      {/* Lazy-Loaded 6-Beat Plate-to-Box Cinema Composer */}
      {activePlateItem && (
        <PlateStudioComposer
          heroItem={{
            ...activePlateItem,
            freshBatchAtMs: resolveItemFreshBatchAtMs(activePlateItem),
          }}
          allMenuItems={menuItems.map((item) => ({
            ...item,
            freshBatchAtMs: resolveItemFreshBatchAtMs(item),
          }))}
          merchantId={effectiveMerchantId}
          merchantName={effectiveBranchName}
          heroFreshBatchLabel={formatFreshBatchBadge(
            resolveItemFreshBatchAtMs(activePlateItem),
            nowMs
          )}
          orderingDisabled={orderingDisabled}
          onBlockedAdd={onBlockedAdd}
          onClose={handleClosePlateComposer}
          onSealedConfirm={handleSealedConfirm}
        />
      )}

      {/* Lazy-Loaded Living Taste Compass Sheet (Gear 3 & Gear 4 ONLY — Defect A) */}
      {compassOpen && isHighTierCompass && (
        <TasteCompassSheet
          menuItems={menuItems.map((item) => ({
            ...item,
            freshBatchAtMs: resolveItemFreshBatchAtMs(item),
          }))}
          merchantId={effectiveMerchantId}
          merchantName={effectiveBranchName}
          orderingDisabled={orderingDisabled}
          onBlockedAdd={onBlockedAdd}
          onInspectItem={(picked) => {
            const live = menuItems.find((m) => m.id === picked.id);
            if (live) handleOpenPlateComposer(live);
          }}
          onClose={() => setCompassOpen(false)}
        />
      )}
    </div>
  );
}
