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

function toTimestampMs(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const ts = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts.seconds === "number") return ts.seconds * 1000;
  if (typeof ts._seconds === "number") return ts._seconds * 1000;
  return null;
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

  const hydratedInitialMerchantRef = useRef<string | null>(
    initialMenuItems !== undefined
      ? initialStorefront?.merchantId || merchantId
      : null
  );
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Reset UI filters cleanly when switching branch
  useEffect(() => {
    setSelectedCategory(null);
    setSearchQuery("");
    setHighlightedProduct(null);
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

  const layoutConfig = mergeStorefrontLayoutConfig(
    storefront?.layoutConfig,
    initialPlatformConfig
  );

  return (
    <div className="space-y-6">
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

      {/* 2. Search Bar Slot */}
      {layoutConfig.showSearch && <RestaurantSearch onSearch={setSearchQuery} />}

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
    </div>
  );
}
