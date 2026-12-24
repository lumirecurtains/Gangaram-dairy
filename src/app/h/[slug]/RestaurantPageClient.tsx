"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { getFirebaseFirestore } from "@/lib/firebase";
import { collection, query, where, onSnapshot, getDocs, orderBy } from "firebase/firestore";
import { useAuth, useCart } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { FloatingCartButton } from "@/lib/components/cart/FloatingCartButton";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import { CategoryTabs } from "@/lib/components/menu/CategoryTabs";
import { PriceComparison } from "@/lib/components/menu/PriceComparison";
import { ReviewsSection } from "@/lib/components/review/ReviewsSection";
import { MenuItemSkeleton } from "@/lib/components/common/Skeleton";
import { showToast } from "@/lib/components/common/Toast";
import { ArrowLeft, AlertCircle } from "lucide-react";
import Link from "next/link";

// Version 2 Components
import { HeroBanner } from "@/lib/components/storefront/HeroBanner";
import { CouponSlot } from "@/lib/components/storefront/CouponSlot";
import { FeaturedSection } from "@/lib/components/storefront/FeaturedSection";
import { RestaurantSearch } from "@/lib/components/storefront/RestaurantSearch";
import { CustomerBanners, StorefrontBanner } from "@/lib/components/storefront/CustomerBanners";
import { resolveCouponEligibility } from "@/lib/promotions/resolvers/couponResolver";
import {
  mergeLiveStorefrontSnapshot,
  mergeStorefrontLayoutConfig,
  resolveDishBadgeMap,
  sortMenuItemsByOrder,
  type FeaturedSectionRecord,
  type PlatformLayoutDefaults,
} from "@/lib/storefront/storefrontHelpers";

interface StorefrontData {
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

interface MenuItemData {
  id: string;
  name: string;
  description: string;
  ourPrice: number;
  baseCost: number;
  hotelProfit: number;
  isAvailable: boolean;
  aggregatorPrice: number | null;
  category: string;
  imageUrl: string;
  veg: boolean;
  sortOrder: number;
}

interface RestaurantPageClientProps {
  initialStorefront: StorefrontData | null;
  initialError: string | null;
  initialPlatformConfig?: PlatformLayoutDefaults | null;
}

function toTimestampMs(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const ts = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts.seconds === "number") return ts.seconds * 1000;
  if (typeof ts._seconds === "number") return ts._seconds * 1000;
  return null;
}

export default function RestaurantPageClient({
  initialStorefront,
  initialError,
  initialPlatformConfig = null,
}: RestaurantPageClientProps) {
  const { slug } = { slug: initialStorefront?.slug || "" };
  const { user } = useAuth();
  const { items: cartItems } = useCart();
  const [storefront, setStorefront] = useState<StorefrontData | null>(initialStorefront);
  const [menuItems, setMenuItems] = useState<MenuItemData[]>([]);
  const [menuLoading, setMenuLoading] = useState(true);
  const [featuredSections, setFeaturedSections] = useState<FeaturedSectionRecord[]>([]);
  const [featuredLoading, setFeaturedLoading] = useState(true);
  
  // Marketing State
  const [banners, setBanners] = useState<StorefrontBanner[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [highlightedProduct, setHighlightedProduct] = useState<string | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Navigation & Search State
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Real-time storefront listener (preserves SSR platformConfig defaults)
  useEffect(() => {
    if (!slug) return;
    const db = getFirebaseFirestore();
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
  }, [slug, initialPlatformConfig]);

  // Real-time menu listener
  useEffect(() => {
    if (!storefront?.merchantId) return;
    const db = getFirebaseFirestore();
    const menuRef = collection(db, `merchants/${storefront.merchantId}/menus`);
    const unsub = onSnapshot(menuRef, (snap) => {
      const items = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() } as MenuItemData));
      setMenuItems(sortMenuItemsByOrder(items));
      setMenuLoading(false);
    });
    return unsub;
  }, [storefront?.merchantId]);

  // Single one-shot featured sections load (shared between FeaturedSection & main menu badges)
  useEffect(() => {
    if (!storefront?.merchantId) return;
    let active = true;
    setFeaturedLoading(true);

    const loadFeatured = async () => {
      try {
        const db = getFirebaseFirestore();
        const q = query(
          collection(db, `merchants/${storefront.merchantId}/featuredSections`),
          where("isActive", "==", true),
          orderBy("priority", "desc")
        );
        const snap = await getDocs(q);
        if (!active) return;
        const fetched = snap.docs.map(
          (doc) => ({ id: doc.id, ...doc.data() }) as FeaturedSectionRecord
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
  }, [storefront?.merchantId]);

  // Real-time banners listener (merges Merchant and Global active banners)
  useEffect(() => {
    if (!storefront?.merchantId) return;
    const db = getFirebaseFirestore();
    
    const qMerchant = query(
      collection(db, `merchants/${storefront.merchantId}/banners`), 
      where("isActive", "==", true)
    );
    
    const qGlobal = query(
      collection(db, "globalBanners"), 
      where("isActive", "==", true)
    );

    let merchantDocs: any[] = [];
    let globalDocs: any[] = [];

    const processBanners = () => {
      const now = Date.now();
      const allDocs = [...merchantDocs, ...globalDocs];
      const validBanners = allDocs.filter(b => {
        const startMs = toTimestampMs(b.startDate) ?? 0;
        const endMs = toTimestampMs(b.endDate) ?? Infinity;
        return now >= startMs && now <= endMs;
      });
      const uniqueBanners = Array.from(new Map(validBanners.map(item => [item.id, item])).values());
      setBanners(uniqueBanners.sort((a, b) => (b.priority || 0) - (a.priority || 0)));
    };

    const unsubMerchant = onSnapshot(qMerchant, (snap) => {
      merchantDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      processBanners();
    });

    const unsubGlobal = onSnapshot(qGlobal, (snap) => {
      globalDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      processBanners();
    });

    return () => { unsubMerchant(); unsubGlobal(); };
  }, [storefront?.merchantId]);

  // Real-time coupons listener (for eligibility evaluation, merging global and merchant)
  useEffect(() => {
    if (!storefront?.merchantId) return;
    const db = getFirebaseFirestore();
    
    const qMerchant = query(
      collection(db, "coupons"), 
      where("merchantId", "==", storefront.merchantId), 
      where("isActive", "==", true)
    );
    
    const qGlobal = query(
      collection(db, "coupons"), 
      where("merchantId", "==", null), 
      where("isActive", "==", true)
    );

    let merchantCoupons: any[] = [];
    let globalCoupons: any[] = [];

    const processCoupons = () => {
      setCoupons([...merchantCoupons, ...globalCoupons]);
    };

    const unsubMerchant = onSnapshot(qMerchant, (snap) => {
      merchantCoupons = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      processCoupons();
    });

    const unsubGlobal = onSnapshot(qGlobal, (snap) => {
      globalCoupons = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      processCoupons();
    });

    return () => { unsubMerchant(); unsubGlobal(); };
  }, [storefront?.merchantId]);

  // Handle Banner Clicks
  const handleBannerClick = useCallback((banner: StorefrontBanner) => {
    if (banner.linkType === "category" && banner.linkTarget) {
      setSelectedCategory(banner.linkTarget);
      setSearchQuery(""); // Clear search to reveal category normally
    } else if (banner.linkType === "product" && banner.linkTarget) {
      setSelectedCategory(null);
      setSearchQuery("");
      setHighlightedProduct(banner.linkTarget);
      
      if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);

      scrollTimerRef.current = setTimeout(() => {
        const el = document.getElementById(`product-${banner.linkTarget}`);
        if (el) {
          const y = el.getBoundingClientRect().top + window.scrollY - 100; // offset for sticky headers
          window.scrollTo({ top: y, behavior: "smooth" });
        }
        scrollTimerRef.current = null;
      }, 150); // allow DOM to un-filter items first

      highlightTimerRef.current = setTimeout(() => {
        setHighlightedProduct(null);
        highlightTimerRef.current = null;
      }, 3000); // clear highlight
      
    } else if (banner.linkType === "coupon" && banner.linkTarget) {
      const coupon = coupons.find(c => c.id === banner.linkTarget);
      if (!coupon) {
        showToast(`Promo code ${banner.linkTarget} is currently unavailable.`, "error");
        return;
      }
      
      const context = {
        userId: user?.uid || "guest",
        isFirstOrder: false, // UI assumption baseline
        cartItems: cartItems as any,
        cartCategories: [...new Set(cartItems.map((i: any) => menuItems.find(m => m.id === i.itemId)?.category).filter((cat): cat is string => Boolean(cat)))],
        currentTimeMs: Date.now()
      };
      
      const result = resolveCouponEligibility(coupon, context);
      
      if (result.eligible) {
        showToast(`🎉 Offer Available! Apply code ${banner.linkTarget} at checkout for ${coupon.discountPercent}% OFF.`, "success");
      } else {
        showToast(`Offer ${banner.linkTarget}: ${result.reason || "Add participating items to your cart to unlock."}`, "info");
      }
    }
  }, [coupons, user, cartItems, menuItems]);

  const dishBadgeMap = useMemo(
    () => resolveDishBadgeMap(featuredSections),
    [featuredSections]
  );

  // Derived state for Search & Categories (must run unconditionally before any early return)
  const categories = useMemo(() => [...new Set(menuItems.map((item) => item.category))], [menuItems]);

  const filteredItems = useMemo(() => {
    let items = menuItems;
    
    // Apply search filter (Case-insensitive check on name or category)
    if (searchQuery.trim()) {
      const lowerQuery = searchQuery.toLowerCase();
      items = items.filter(
        (item) =>
          item.name.toLowerCase().includes(lowerQuery) ||
          item.category.toLowerCase().includes(lowerQuery)
      );
    } 
    // Only apply category filter if search is empty
    else if (selectedCategory) {
      items = items.filter((item) => item.category === selectedCategory);
    }
    
    return items;
  }, [menuItems, searchQuery, selectedCategory]);

  // Handle initial error
  if (initialError) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main id="main-content" className="flex-1 flex items-center justify-center px-4">
          <div className="text-center">
            <AlertCircle className="w-16 h-16 mx-auto mb-4 opacity-30" style={{ color: "var(--text-secondary)" }} />
            <h2 className="text-xl font-bold mb-2 heading-tight">Restaurant not found</h2>
            <Link href="/" className="text-sm font-medium" style={{ color: "var(--primary)" }}>
              Go home
            </Link>
          </div>
        </main>
      </div>
    );
  }

  // Compute aggregator metrics from available menu items
  const totalAggregatorPrice = menuItems.reduce((sum, item) => sum + (item.aggregatorPrice || item.ourPrice), 0);
  const totalOurPrice = menuItems.reduce((sum, item) => sum + item.ourPrice, 0);
  const avgSavingsPercent = totalAggregatorPrice > 0 ? Math.round(((totalAggregatorPrice - totalOurPrice) / totalAggregatorPrice) * 100) : 0;

  // Resolve layout configuration defaults
  const layoutConfig = mergeStorefrontLayoutConfig(
    storefront?.layoutConfig,
    initialPlatformConfig
  );

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 max-w-6xl mx-auto w-full px-4 py-6 pb-24 md:pb-12 focus:outline-none"
      >
        {/* Back link */}
        <Link
          href="/"
          className="inline-flex items-center gap-1 text-sm mb-4 hover:opacity-80 active:scale-[0.98]"
          style={{ color: "var(--text-secondary)" }}
        >
          <ArrowLeft className="w-4 h-4" /> Back
        </Link>

        {storefront && (
          <div className="space-y-6">
            
            {/* 1. Hero Banner Slot */}
            {layoutConfig.showHeroBanner && (
              <HeroBanner
                name={storefront.name}
                cuisine={storefront.cuisine}
                isOnline={storefront.isOnline}
                openingHours={storefront.openingHours}
                priceForTwo={storefront.priceForTwo}
                averageRating={storefront.averageRating}
                reviewCount={storefront.reviewCount}
                city={storefront.city}
                brandColor={storefront.brandColor}
                promoBanner={storefront.promoBanner}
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
            {layoutConfig.showSearch && (
              <RestaurantSearch onSearch={setSearchQuery} />
            )}

            {/* 3. Coupon Slot (Placeholder) */}
            {layoutConfig.showCouponSlot && (
              <CouponSlot merchantId={storefront.merchantId} menuItems={menuItems} />
            )}

            {/* 4. Featured Section Slot */}
            {layoutConfig.showFeaturedSection && (
              <FeaturedSection
                merchantId={storefront.merchantId}
                merchantName={storefront.name}
                menuItems={menuItems}
                sections={featuredSections}
                loading={featuredLoading}
              />
            )}

            {/* 5. Category Navigation Slot */}
            {layoutConfig.showCategories && categories.length > 0 && !searchQuery.trim() && (
              <div className="sticky top-[64px] z-20 py-2" style={{ background: 'var(--bg)' }}>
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
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 lg:gap-5">
                    {Array.from({ length: 6 }).map((_, i) => <MenuItemSkeleton key={i} />)}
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
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 lg:gap-5">
                    {filteredItems.map((item) => (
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
                        merchantId={storefront.merchantId}
                        merchantName={storefront.name}
                        baseCost={item.baseCost}
                        hotelProfit={item.hotelProfit}
                        isAvailable={item.isAvailable === true}
                        isHighlighted={highlightedProduct === item.id}
                        badgeLabel={dishBadgeMap[item.id] ?? null}
                        variant="vertical"
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 7. Reviews Section Slot */}
            {layoutConfig.showReviews && (
              <div className="pt-8">
                <ReviewsSection merchantId={storefront.merchantId} averageRating={storefront.averageRating} reviewCount={storefront.reviewCount} />
              </div>
            )}

          </div>
        )}
      </main>

      <Footer />
      <BottomNav />
      <FloatingCartButton />
    </div>
  );
}
