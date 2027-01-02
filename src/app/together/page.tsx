"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
} from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth, useCart, useLocation } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { FloatingCartButton } from "@/lib/components/cart/FloatingCartButton";
import { DishCardShell } from "@/lib/components/menu/DishCardShell";
import { LocationPickerBar } from "@/lib/components/location/LocationPickerBar";
import {
  checkReorderBranchCompatibility,
  formatReorderFeedback,
  revalidateOrderItemsForReorder,
  type ReorderValidationResult,
} from "@/lib/order/reorderHelpers";
import { showToast } from "@/lib/components/common/Toast";

const LocationPickerModal = dynamic(
  () =>
    import("@/lib/components/location/LocationPickerModal").then(
      (m) => m.LocationPickerModal
    ),
  { ssr: false }
);
import { PLATFORM_CONFIG } from "@/lib/config/constants";
import type { Order } from "@/lib/firestoreSchema";
import {
  fetchPublicBranchMenu,
  PublicMenuFetchError,
} from "@/lib/storefront/publicMenuClient";
import {
  CRAVING_OPTIONS,
  buildOppositeCravingPair,
  buildSplitWhatsAppShare,
  buildWheelSliceGeometry,
  evaluateTogetherOrderingEligibility,
  findBudgetDateBoxes,
  formatCravingPairSummary,
  pickWheelOption,
  validateSplitTotalInput,
  type CravingKey,
  type TogetherMenuItem,
} from "@/lib/together/togetherHelpers";
import {
  Heart,
  Sparkles,
  UtensilsCrossed,
  ShoppingBag,
  RotateCcw,
  Share2,
  Copy,
  Check,
  Loader2,
  ArrowRight,
  Gift,
  Dices,
  AlertCircle,
  IndianRupee,
  Users,
} from "lucide-react";

interface StorefrontSummary {
  id: string;
  merchantId: string;
  name: string;
  slug: string;
  city: string;
  isOnline: boolean;
}

export default function TogetherPage() {
  const { user } = useAuth();
  const { addItem, addItems, subTotal, itemCount } = useCart();
  const {
    status: locationStatus,
    location: activeLocation,
    resolvedBranch,
    errorMessage: locationErrorMessage,
    retryResolution,
  } = useLocation();
  const router = useRouter();
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);

  // Storefronts & Live Menu (one-shot reads only — zero polling / zero listeners)
  const [storefronts, setStorefronts] = useState<StorefrontSummary[]>([]);
  const [selectedMerchantId, setSelectedMerchantId] = useState<string>("");
  const [menuItems, setMenuItems] = useState<TogetherMenuItem[]>([]);
  const [loadingStorefronts, setLoadingStorefronts] = useState(true);
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [menuReloadSeq, setMenuReloadSeq] = useState(0);

  // Opposite-Craving Builder state
  const [personACraving, setPersonACraving] = useState<CravingKey>("spicy");
  const [personBCraving, setPersonBCraving] = useState<CravingKey>("sweet");

  // Spin-the-Wheel state (100% client-side, race-safe timer + reduced-motion support)
  const [wheelMode, setWheelMode] = useState<"food" | "bill">("food");
  const [partnerAName, setPartnerAName] = useState("Me");
  const [partnerBName, setPartnerBName] = useState("Partner");
  const [wheelRotation, setWheelRotation] = useState(0);
  const [wheelTransitionMs, setWheelTransitionMs] = useState(2100);
  const [spinning, setSpinning] = useState(false);
  const [wheelResult, setWheelResult] = useState<string | null>(null);
  const [wheelSelectedFood, setWheelSelectedFood] = useState<TogetherMenuItem | null>(null);
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spinGenerationRef = useRef(0);

  const cancelActiveSpin = useCallback((clearResult = true) => {
    if (spinTimerRef.current !== null) {
      clearTimeout(spinTimerRef.current);
      spinTimerRef.current = null;
    }
    spinGenerationRef.current += 1;
    setSpinning(false);
    if (clearResult) {
      setWheelResult(null);
      setWheelSelectedFood(null);
    }
  }, []);

  // Cancel any pending spin timer on unmount
  useEffect(() => {
    return () => {
      if (spinTimerRef.current !== null) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      spinGenerationRef.current += 1;
    };
  }, []);

  // Cancel any pending spin & clear stale result when switching restaurant
  useEffect(() => {
    cancelActiveSpin(true);
  }, [selectedMerchantId, cancelActiveSpin]);

  // Replay Our Date state
  const [pastOrders, setPastOrders] = useState<(Order & { id: string })[]>([]);
  const [loadingPastOrders, setLoadingPastOrders] = useState(false);
  const [replayingOrderId, setReplayingOrderId] = useState<string | null>(null);
  const [lastReplayReport, setLastReplayReport] = useState<ReorderValidationResult | null>(null);

  // 50/50 Split Calculator state
  const [customSplitTotal, setCustomSplitTotal] = useState<string>("");
  const [splitPeople, setSplitPeople] = useState<number>(2);
  const [copiedSplit, setCopiedSplit] = useState(false);

  // Batch 2 Zero-Login Shared Room launcher state
  const [hostName, setHostName] = useState<string>("");
  const [creatingRoom, setCreatingRoom] = useState(false);

  const handleCreateSharedRoom = async () => {
    if (!selectedMerchantId) {
      showToast("Please select a live restaurant first.", "error");
      return;
    }
    setCreatingRoom(true);
    try {
      const res = await fetch("/api/v1/together/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          merchantId: selectedMerchantId,
          hostName: hostName.trim() || "Host",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Could not create shared room.", "error");
        return;
      }
      const createdRoomId = data.room.roomId as string;
      const sessionPayload = {
        guestId: data.guestCredentials.guestId,
        guestToken: data.guestCredentials.guestToken,
        displayName: data.guestCredentials.displayName,
        role: "host",
        joinToken: data.joinToken,
      };
      try {
        window.sessionStorage.setItem(
          `together_room_session_${createdRoomId}`,
          JSON.stringify(sessionPayload)
        );
      } catch {
        // Ignore storage errors
      }
      router.push(`/together/room/${createdRoomId}`);
    } catch {
      showToast("Network error while starting room.", "error");
    } finally {
      setCreatingRoom(false);
    }
  };

  // Load LIVE storefronts once
  useEffect(() => {
    let active = true;
    const loadStorefronts = async () => {
      try {
        const db = getFirebaseFirestore();
        const q = query(
          collection(db, "storefronts"),
          where("onboardingStatus", "==", "LIVE"),
          orderBy("updatedAt", "desc"),
          limit(50)
        );
        const snap = await getDocs(q);
        if (!active) return;
        const list = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            merchantId: String(data.merchantId || d.id),
            name: String(data.name || "Restaurant"),
            slug: String(data.slug || d.id),
            city: String(data.city || ""),
            isOnline: data.isOnline === true,
          };
        });
        setStorefronts(list);
        const firstOnline = list.find((s) => s.isOnline) ?? list[0];
        if (firstOnline) {
          setSelectedMerchantId(firstOnline.merchantId);
        }
      } catch (err) {
        console.error("Failed to load storefronts for /together:", err);
      } finally {
        if (active) setLoadingStorefronts(false);
      }
    };
    void loadStorefronts();
    return () => {
      active = false;
    };
  }, []);

  const selectedStorefront = useMemo(
    () => storefronts.find((s) => s.merchantId === selectedMerchantId) ?? null,
    [storefronts, selectedMerchantId]
  );

  // Auto-select resolved serviceable branch when present in loaded storefronts
  useEffect(() => {
    if (locationStatus !== "serviceable" || !resolvedBranch) return;
    if (storefronts.some((s) => s.merchantId === resolvedBranch.merchantId)) {
      setSelectedMerchantId(resolvedBranch.merchantId);
    }
  }, [locationStatus, resolvedBranch, storefronts]);

  const orderingEligibility = useMemo(
    () =>
      evaluateTogetherOrderingEligibility({
        locationStatus,
        resolvedBranch,
        selectedStorefront,
      }),
    [locationStatus, resolvedBranch, selectedStorefront]
  );

  const ensureCanOrderTogether = useCallback((): boolean => {
    if (orderingEligibility.allowed) return true;
    showToast(orderingEligibility.message, "error");
    setLocationPickerOpen(true);
    return false;
  }, [orderingEligibility]);

  // Load selected merchant's live public menu once when selection changes
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    if (!selectedMerchantId) {
      setMenuItems([]);
      setMenuError(null);
      return;
    }
    const loadMenu = async () => {
      setLoadingMenu(true);
      setMenuError(null);
      try {
        const rawItems = await fetchPublicBranchMenu(selectedMerchantId, {
          signal: controller.signal,
        });
        if (!active || controller.signal.aborted) return;
        const items = rawItems
          .filter((item) => item.isAvailable === true && Number.isFinite(item.ourPrice) && item.ourPrice > 0)
          .sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0));
        setMenuItems(items);
      } catch (err) {
        if (!active || controller.signal.aborted || (err instanceof PublicMenuFetchError && err.code === "ABORTED")) {
          return;
        }
        console.error("Failed to load restaurant menu for /together:", err);
        setMenuItems([]);
        setMenuError("Could not load restaurant menu. Please try again.");
      } finally {
        if (active && !controller.signal.aborted) {
          setLoadingMenu(false);
        }
      }
    };
    void loadMenu();
    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedMerchantId, menuReloadSeq]);

  // Load signed-in customer's recent orders once for Replay Our Date
  useEffect(() => {
    let active = true;
    if (!user) {
      setPastOrders([]);
      return;
    }
    const loadPastOrders = async () => {
      setLoadingPastOrders(true);
      try {
        const db = getFirebaseFirestore();
        const q = query(
          collection(db, "orders"),
          where("userId", "==", user.uid),
          orderBy("createdAt", "desc"),
          limit(5)
        );
        const snap = await getDocs(q);
        if (!active) return;
        setPastOrders(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Order) }))
        );
      } catch (err) {
        console.error("Failed to load past orders for Replay Our Date:", err);
      } finally {
        if (active) setLoadingPastOrders(false);
      }
    };
    void loadPastOrders();
    return () => {
      active = false;
    };
  }, [user]);

  const budgetDateBoxes = useMemo(() => findBudgetDateBoxes(menuItems), [menuItems]);

  const cravingMatches = useMemo(
    () => buildOppositeCravingPair(menuItems, personACraving, personBCraving),
    [menuItems, personACraving, personBCraving]
  );

  const toTogetherCartItem = useCallback((item: TogetherMenuItem) => {
    return {
      itemId: item.id,
      name: item.name,
      ourPrice: item.ourPrice,
      aggregatorPrice: item.aggregatorPrice ?? null,
      qty: 1,
      imageUrl: item.imageUrl,
      veg: item.veg,
    };
  }, []);

  const handleAddMenuItem = useCallback(
    (item: TogetherMenuItem) => {
      if (!ensureCanOrderTogether() || !selectedStorefront) return;
      const outcome = addItem(
        toTogetherCartItem(item),
        selectedStorefront.merchantId,
        selectedStorefront.name
      );
      if (outcome === "added") {
        showToast(`Added ${item.name} to cart`, "success");
      }
    },
    [addItem, ensureCanOrderTogether, selectedStorefront, toTogetherCartItem]
  );

  const handleAddCravingPair = () => {
    if (!ensureCanOrderTogether() || !cravingMatches.suggestedPair || !selectedStorefront) return;
    const [a, b] = cravingMatches.suggestedPair;
    const pairItems =
      b.id === a.id
        ? [toTogetherCartItem(a)]
        : [toTogetherCartItem(a), toTogetherCartItem(b)];
    const outcome = addItems(
      pairItems,
      selectedStorefront.merchantId,
      selectedStorefront.name,
      "craving_pair"
    );
    if (outcome === "added") {
      showToast(
        pairItems.length === 1
          ? `Added ${a.name} to cart`
          : `Added ${a.name} + ${b.name} to cart`,
        "success"
      );
    }
  };

  // Spin-the-Wheel options (100% client-side)
  const wheelFoodPool = useMemo(() => menuItems.slice(0, 8), [menuItems]);
  const wheelBillPool = useMemo(() => {
    const p1 = partnerAName.trim() || "Me";
    const p2 = partnerBName.trim() || "Partner";
    return [
      `${p1} pays!`,
      `${p2} pays!`,
      "50/50 Split!",
      `${p1} pays + picks dessert`,
      `${p2} pays + picks starter`,
      "Loser of Rock-Paper-Scissors!",
    ];
  }, [partnerAName, partnerBName]);

  const activeWheelLabels = useMemo(
    () => (wheelMode === "food" ? wheelFoodPool.map((i) => i.name) : wheelBillPool),
    [wheelMode, wheelFoodPool, wheelBillPool]
  );

  const wheelSlices = useMemo(
    () => buildWheelSliceGeometry(activeWheelLabels),
    [activeWheelLabels]
  );

  const handleSpinWheel = () => {
    if (spinning) return;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

    if (wheelMode === "food") {
      const picked = pickWheelOption(wheelFoodPool);
      if (!picked) {
        showToast("No available dishes to spin right now.", "error");
        return;
      }
      if (spinTimerRef.current !== null) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      const activeGen = ++spinGenerationRef.current;
      const sliceDeg = 360 / wheelFoodPool.length;
      const landingOffsetDeg =
        wheelFoodPool.length === 1 ? 0 : 360 - picked.index * sliceDeg - sliceDeg / 2;
      const targetDeg = (prefersReducedMotion ? 0 : 360 * 4) + landingOffsetDeg;
      setWheelTransitionMs(prefersReducedMotion ? 0 : 2100);
      setWheelRotation((prev) => prev - (prev % 360) + targetDeg);

      if (prefersReducedMotion) {
        setSpinning(false);
        setWheelSelectedFood(picked.item);
        setWheelResult(`${picked.item.name} (₹${picked.item.ourPrice})`);
        return;
      }

      setSpinning(true);
      setWheelResult(null);
      setWheelSelectedFood(null);
      spinTimerRef.current = setTimeout(() => {
        spinTimerRef.current = null;
        if (spinGenerationRef.current !== activeGen) return;
        setSpinning(false);
        setWheelSelectedFood(picked.item);
        setWheelResult(`${picked.item.name} (₹${picked.item.ourPrice})`);
      }, 2100);
    } else {
      const picked = pickWheelOption(wheelBillPool);
      if (!picked) return;
      if (spinTimerRef.current !== null) {
        clearTimeout(spinTimerRef.current);
        spinTimerRef.current = null;
      }
      const activeGen = ++spinGenerationRef.current;
      const sliceDeg = 360 / wheelBillPool.length;
      const landingOffsetDeg =
        wheelBillPool.length === 1 ? 0 : 360 - picked.index * sliceDeg - sliceDeg / 2;
      const targetDeg = (prefersReducedMotion ? 0 : 360 * 4) + landingOffsetDeg;
      setWheelTransitionMs(prefersReducedMotion ? 0 : 2100);
      setWheelRotation((prev) => prev - (prev % 360) + targetDeg);

      if (prefersReducedMotion) {
        setSpinning(false);
        setWheelSelectedFood(null);
        setWheelResult(picked.item);
        return;
      }

      setSpinning(true);
      setWheelResult(null);
      setWheelSelectedFood(null);
      spinTimerRef.current = setTimeout(() => {
        spinTimerRef.current = null;
        if (spinGenerationRef.current !== activeGen) return;
        setSpinning(false);
        setWheelResult(picked.item);
      }, 2100);
    }
  };

  // Replay Our Date with strict branch compatibility, live storefront check & live menu revalidation
  const handleReplayOrder = async (order: Order & { id: string }) => {
    if (replayingOrderId) return;

    const branchCompatibility = checkReorderBranchCompatibility({
      orderMerchantId: order.merchantId,
      locationStatus,
      resolvedBranch,
    });
    if (!branchCompatibility.compatible) {
      showToast(branchCompatibility.message, "error");
      setLocationPickerOpen(true);
      return;
    }

    setReplayingOrderId(order.id);
    setLastReplayReport(null);
    try {
      const db = getFirebaseFirestore();
      const [storefrontSnap, liveMenu] = await Promise.all([
        getDoc(doc(db, "storefronts", order.merchantId)),
        fetchPublicBranchMenu(order.merchantId),
      ]);

      if (!storefrontSnap.exists()) {
        showToast("This restaurant is no longer available for ordering.", "error");
        return;
      }

      const storefrontData = storefrontSnap.data() as Record<string, unknown>;
      const matchedStore = storefronts.find((s) => s.merchantId === order.merchantId);
      const liveMerchantName =
        typeof storefrontData.name === "string" && storefrontData.name.trim().length > 0
          ? storefrontData.name.trim()
          : matchedStore?.name ?? "Gangaram Restaurant";

      if (storefrontData.onboardingStatus !== "LIVE" || storefrontData.isOnline !== true) {
        showToast(`${liveMerchantName} is currently offline and cannot accept orders.`, "error");
        return;
      }

      const result = revalidateOrderItemsForReorder(order.items, liveMenu);
      setLastReplayReport(result);

      if (result.validItems.length === 0) {
        showToast(formatReorderFeedback(result).message, "error");
        return;
      }

      const outcome = addItems(
        result.validItems,
        order.merchantId,
        liveMerchantName,
        "reorder"
      );

      if (outcome === "pending_switch") {
        showToast(
          result.removedItems.length > 0 || result.priceChanges.length > 0
            ? `${result.validItems.length} available item(s) ready — confirm replacing your current cart.`
            : "Confirm replacing your current cart to replay this order.",
          "success"
        );
        return;
      }

      if (outcome === "added") {
        if (result.removedItems.length > 0 || result.priceChanges.length > 0) {
          showToast(
            `Cart updated with live prices (${result.removedItems.length} unavailable removed).`,
            "success"
          );
        } else {
          showToast("Date order loaded into cart with verified live prices!", "success");
          router.push("/checkout");
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to revalidate order", "error");
    } finally {
      setReplayingOrderId(null);
    }
  };

  // Instant 50/50 Split Calculator (TWP-007 strict 1..50,000 validation & transparent rounding)
  const activeCartGrandTotal = itemCount > 0 ? subTotal + PLATFORM_CONFIG.DELIVERY_FEE : 0;
  const splitValidation = useMemo(
    () => validateSplitTotalInput(customSplitTotal, activeCartGrandTotal),
    [customSplitTotal, activeCartGrandTotal]
  );

  const splitShare = useMemo(() => {
    if (!splitValidation.valid) return null;
    return buildSplitWhatsAppShare({
      totalAmount: splitValidation.effectiveTotal,
      peopleCount: splitPeople,
      restaurantName: selectedStorefront?.name ?? null,
    });
  }, [splitValidation, splitPeople, selectedStorefront?.name]);

  const handleCopySplit = async () => {
    if (!splitShare) return;
    try {
      await navigator.clipboard.writeText(splitShare.text);
      setCopiedSplit(true);
      showToast("Split summary copied!", "success");
      setTimeout(() => setCopiedSplit(false), 2000);
    } catch {
      showToast("Unable to copy automatically — use WhatsApp share.", "error");
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-6xl mx-auto w-full pb-28 md:pb-14 space-y-8 focus:outline-none scroll-mt-20"
      >
        <LocationPickerBar
          status={locationStatus}
          location={activeLocation}
          resolvedBranch={resolvedBranch}
          errorMessage={locationErrorMessage}
          onOpenPicker={() => setLocationPickerOpen(true)}
          onRetry={() => void retryResolution()}
        />

        {/* Hero */}
        <section
          className="rounded-2xl p-6 md:p-8 relative overflow-hidden border"
          style={{
            background:
              "linear-gradient(135deg, rgba(255,87,34,0.12) 0%, rgba(236,72,153,0.12) 60%, rgba(139,92,246,0.12) 100%)",
            borderColor: "var(--border)",
          }}
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="max-w-2xl">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold mb-3 bg-pink-500/15 text-pink-800 dark:text-pink-300">
                <Heart className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                Gangaram Together • Couples &amp; Friends
              </div>
              <h1 className="text-2xl md:text-4xl font-extrabold heading-tight mb-2">
                Cravings Alag, Order Ek Saath.
              </h1>
              <p className="text-sm md:text-base" style={{ color: "var(--text-secondary)" }}>
                Match opposite cravings, spin the wheel, pick real restaurant Date Boxes, replay
                your favorite date order with live prices, and split the bill 50/50 on WhatsApp.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedStorefront && (
                <Link
                  href={`/h/${selectedStorefront.slug}`}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-bold border transition-all hover:opacity-90"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  <UtensilsCrossed className="w-4 h-4" aria-hidden="true" /> Full Menu
                </Link>
              )}
              <Link
                href="/checkout"
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-bold text-white transition-all hover:scale-[1.02]"
                style={{ background: "var(--primary-fill)" }}
              >
                <ShoppingBag className="w-4 h-4" aria-hidden="true" /> Checkout ({itemCount})
              </Link>
            </div>
          </div>

          {/* Restaurant Picker */}
          <div className="mt-5 pt-4 border-t flex flex-wrap items-center gap-3" style={{ borderColor: "var(--border)" }}>
            <label htmlFor="together-restaurant-select" className="text-xs font-bold uppercase tracking-wider" style={{ color: "var(--text-secondary)" }}>
              Ordering from:
            </label>
            {loadingStorefronts ? (
              <span className="text-xs inline-flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Loading live restaurants...
              </span>
            ) : storefronts.length === 0 ? (
              <span className="text-xs text-amber-800 dark:text-amber-400 font-semibold">
                No live restaurants available right now.
              </span>
            ) : (
              <select
                id="together-restaurant-select"
                value={selectedMerchantId}
                disabled={spinning}
                onChange={(e) => setSelectedMerchantId(e.target.value)}
                className="min-h-[44px] px-3 py-2 rounded-xl text-sm font-semibold border outline-none disabled:opacity-50"
                style={{
                  background: "var(--surface)",
                  borderColor: "var(--border)",
                  color: "var(--text)",
                }}
              >
                {storefronts.map((s) => (
                  <option key={s.merchantId} value={s.merchantId}>
                    {s.name}
                    {s.city ? ` (${s.city})` : ""}
                    {!s.isOnline ? " — Currently Offline" : ""}
                  </option>
                ))}
              </select>
            )}
          </div>
        </section>

        {/* SECTION 0: Zero-Login Shared Room (Batch 2) */}
        <section
          className="rounded-2xl p-5 md:p-6 border flex flex-col md:flex-row md:items-center justify-between gap-4"
          style={{
            background: "var(--surface)",
            borderColor: "var(--border)",
          }}
        >
          <div className="space-y-1 max-w-xl">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-violet-500/15 text-violet-700 dark:text-violet-300">
              <Users className="w-3.5 h-3.5" aria-hidden="true" /> Zero-Login · Up to 4 Guests · 45 min
            </div>
            <h2 className="text-lg md:text-xl font-extrabold">
              Start a Shared Room &amp; Swipe Together
            </h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Share one WhatsApp link — your partner joins with zero login, picks dishes, taps
              &ldquo;I&apos;ll Have That Too&rdquo;, and swipes to reveal mutual food matches.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
            <label htmlFor="together-host-name" className="sr-only">
              Your name for shared room (optional)
            </label>
            <input
              id="together-host-name"
              name="hostName"
              type="text"
              maxLength={32}
              value={hostName}
              onChange={(e) => setHostName(e.target.value)}
              placeholder="Your name (optional)"
              className="min-h-[44px] px-3 py-2.5 rounded-xl border text-sm outline-none focus:border-[var(--primary)]"
              style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
            />
            <button
              type="button"
              disabled={creatingRoom || !selectedMerchantId}
              onClick={handleCreateSharedRoom}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold text-white transition-all hover:opacity-95 disabled:opacity-50 whitespace-nowrap"
              style={{ background: "var(--primary-fill)" }}
            >
              {creatingRoom ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Users className="w-4 h-4" aria-hidden="true" />
              )}
              Start Shared Room
            </button>
          </div>
        </section>

        {/* SECTION 1: Budget Date Boxes (Real Merchant Combos ₹299 / ₹499) */}
        <section
          className="rounded-2xl p-5 md:p-6 border"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
            <div>
              <h2 className="text-lg md:text-xl font-extrabold flex items-center gap-2">
                <Gift className="w-5 h-5 text-pink-700 dark:text-pink-300" aria-hidden="true" />
                Budget Date Boxes (₹299 / ₹499)
              </h2>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                Real restaurant-curated combo items with server-verified pricing &amp; stock.
              </p>
            </div>
          </div>

          {loadingMenu ? (
            <div className="py-8 flex justify-center">
              <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--primary)" }} />
            </div>
          ) : menuError ? (
            <div
              role="alert"
              className="rounded-xl p-5 border text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <p className="font-semibold">{menuError}</p>
              <button
                type="button"
                onClick={() => setMenuReloadSeq((n) => n + 1)}
                className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white whitespace-nowrap self-start sm:self-center"
                style={{ background: "var(--primary-fill)" }}
              >
                Retry
              </button>
            </div>
          ) : budgetDateBoxes.length === 0 ? (
            <div
              className="rounded-xl p-5 border text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <div>
                <p className="font-semibold">
                  No ₹299 / ₹499 Date Box combos are listed by{" "}
                  {selectedStorefront?.name ?? "this restaurant"} yet.
                </p>
                <p className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
                  Branch managers can add real ₹299 / ₹499 Date Boxes in the Hotel Menu Editor, or
                  you can build a custom pair below from live available dishes.
                </p>
              </div>
              {selectedStorefront && (
                <Link
                  href={`/h/${selectedStorefront.slug}`}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white whitespace-nowrap self-start sm:self-center"
                  style={{ background: "var(--primary-fill)" }}
                >
                  Browse Full Menu <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </Link>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {budgetDateBoxes.map((box) => (
                <DishCardShell
                  key={box.id}
                  name={box.name}
                  description={box.description}
                  ourPrice={box.ourPrice}
                  aggregatorPrice={box.aggregatorPrice ?? null}
                  imageUrl={box.imageUrl}
                  veg={box.veg ?? true}
                  isAvailable={box.isAvailable}
                  badgeLabel={`₹${box.ourPrice} Date Box`}
                  metaLabel="In Stock"
                  variant="vertical"
                  actionSlot={
                    <button
                      type="button"
                      onClick={() => handleAddMenuItem(box)}
                      className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl font-bold text-sm text-white transition-all hover:opacity-90"
                      style={{ background: "var(--primary-fill)" }}
                    >
                      Add Date Box · ₹{box.ourPrice}
                    </button>
                  }
                />
              ))}
            </div>
          )}
        </section>

        {/* SECTION 2: Opposite-Craving Builder */}
        <section
          className="rounded-2xl p-5 md:p-6 border"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <h2 className="text-lg md:text-xl font-extrabold flex items-center gap-2 mb-1">
            <Sparkles className="w-5 h-5" style={{ color: "var(--primary)" }} aria-hidden="true" />
            Opposite-Craving Builder
          </h2>
          <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
            Pick two different moods — we match strictly from live available dishes at{" "}
            {selectedStorefront?.name ?? "your selected restaurant"}.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
            <div className="p-4 rounded-xl border" style={{ background: "var(--bg)", borderColor: "var(--border)" }}>
              <p className="text-xs font-bold uppercase mb-2" style={{ color: "var(--text-secondary)" }}>
                Person 1 Craving
              </p>
              <div className="flex flex-wrap gap-1.5">
                {CRAVING_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={personACraving === opt.key}
                    onClick={() => setPersonACraving(opt.key)}
                    className={`inline-flex items-center justify-center min-h-[44px] px-3 py-2 rounded-lg text-xs font-semibold border transition-all ${
                      personACraving === opt.key ? "text-white" : ""
                    }`}
                    style={{
                      background: personACraving === opt.key ? "var(--primary-fill)" : "var(--surface)",
                      borderColor: personACraving === opt.key ? "var(--primary-fill)" : "var(--border)",
                    }}
                  >
                    {opt.emoji} {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-4 rounded-xl border" style={{ background: "var(--bg)", borderColor: "var(--border)" }}>
              <p className="text-xs font-bold uppercase mb-2" style={{ color: "var(--text-secondary)" }}>
                Person 2 Craving
              </p>
              <div className="flex flex-wrap gap-1.5">
                {CRAVING_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={personBCraving === opt.key}
                    onClick={() => setPersonBCraving(opt.key)}
                    className={`inline-flex items-center justify-center min-h-[44px] px-3 py-2 rounded-lg text-xs font-semibold border transition-all ${
                      personBCraving === opt.key
                        ? "bg-pink-700 hover:bg-pink-800 text-white border-pink-700"
                        : ""
                    }`}
                    style={
                      personBCraving === opt.key
                        ? undefined
                        : {
                            background: "var(--surface)",
                            borderColor: "var(--border)",
                          }
                    }
                  >
                    {opt.emoji} {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {cravingMatches.suggestedPair ? (
            (() => {
              const pairSummary = formatCravingPairSummary(cravingMatches.suggestedPair);
              return (
                <div
                  className="rounded-xl p-4 border mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  style={{ background: "rgba(255,87,34,0.06)", borderColor: "var(--primary)" }}
                >
                  <div>
                    <p
                      className="text-xs font-extrabold uppercase tracking-wider"
                      style={{ color: "var(--primary)" }}
                    >
                      {pairSummary.label}
                    </p>
                    <p className="font-bold text-sm mt-1">{pairSummary.headline}</p>
                    {pairSummary.subtitle && (
                      <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                        {pairSummary.subtitle}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleAddCravingPair}
                    className="inline-flex items-center justify-center min-h-[44px] px-4 py-2.5 rounded-xl font-bold text-xs text-white whitespace-nowrap transition-all hover:opacity-90"
                    style={{ background: "var(--primary-fill)" }}
                  >
                    {pairSummary.buttonLabel}
                  </button>
                </div>
              );
            })()
          ) : (
            <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
              Try another craving combination — no live items matched one of the selected tags at
              this restaurant.
            </p>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[
              { title: "Matches for Person 1", list: cravingMatches.personAOptions },
              { title: "Matches for Person 2", list: cravingMatches.personBOptions },
            ].map((col) => (
              <div key={col.title} className="space-y-2">
                <p className="text-xs font-bold" style={{ color: "var(--text-secondary)" }}>
                  {col.title} ({col.list.length})
                </p>
                {col.list.length === 0 ? (
                  <p className="text-xs italic" style={{ color: "var(--text-secondary)" }}>
                    No available matches for this tag.
                  </p>
                ) : (
                  col.list.map((item) => (
                    <DishCardShell
                      key={item.id}
                      name={item.name}
                      ourPrice={item.ourPrice}
                      aggregatorPrice={item.aggregatorPrice ?? null}
                      imageUrl={item.imageUrl}
                      veg={item.veg ?? true}
                      isAvailable={item.isAvailable}
                      metaLabel={item.category}
                      variant="compact"
                      actionSlot={
                        <button
                          type="button"
                          onClick={() => handleAddMenuItem(item)}
                          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl text-xs font-bold text-white flex-shrink-0"
                          style={{ background: "var(--primary-fill)" }}
                        >
                          + Add
                        </button>
                      }
                    />
                  ))
                )}
              </div>
            ))}
          </div>
        </section>

        {/* SECTION 3 & 5 GRID: Spin-the-Wheel + Instant 50/50 Split Calculator */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Spin-the-Wheel Picker */}
          <section
            className="rounded-2xl p-5 md:p-6 border flex flex-col justify-between"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div>
              <h2 className="text-lg md:text-xl font-extrabold flex items-center gap-2 mb-1">
                <Dices className="w-5 h-5 text-violet-700 dark:text-violet-300" aria-hidden="true" />
                Spin-the-Wheel Picker
              </h2>
              <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
                100% instant in your browser — zero waiting, zero extra fees.
              </p>

              {/* Mode Switch */}
              <div className="flex gap-2 mb-4">
                <button
                  type="button"
                  disabled={spinning}
                  aria-pressed={wheelMode === "food"}
                  onClick={() => {
                    cancelActiveSpin(true);
                    setWheelMode("food");
                  }}
                  className={`flex-1 min-h-[44px] py-2 px-3 rounded-xl text-xs font-bold border transition-all disabled:opacity-50 ${
                    wheelMode === "food" ? "text-white" : ""
                  }`}
                  style={{
                    background: wheelMode === "food" ? "var(--primary-fill)" : "var(--bg)",
                    borderColor: wheelMode === "food" ? "var(--primary-fill)" : "var(--border)",
                  }}
                >
                  Aaj kya khayein?
                </button>
                <button
                  type="button"
                  disabled={spinning}
                  aria-pressed={wheelMode === "bill"}
                  onClick={() => {
                    cancelActiveSpin(true);
                    setWheelMode("bill");
                  }}
                  className={`flex-1 min-h-[44px] py-2 px-3 rounded-xl text-xs font-bold border transition-all disabled:opacity-50 ${
                    wheelMode === "bill"
                      ? "bg-violet-700 hover:bg-violet-800 text-white border-violet-700"
                      : ""
                  }`}
                  style={
                    wheelMode === "bill"
                      ? undefined
                      : {
                          background: "var(--bg)",
                          borderColor: "var(--border)",
                        }
                  }
                >
                  Bill kaun dega?
                </button>
              </div>

              {wheelMode === "bill" && (
                <div className="grid grid-cols-2 gap-2 mb-4">
                  <div>
                    <label htmlFor="together-partner-a-name" className="sr-only">
                      Person 1 name
                    </label>
                    <input
                      id="together-partner-a-name"
                      name="partnerAName"
                      type="text"
                      maxLength={24}
                      disabled={spinning}
                      value={partnerAName}
                      onChange={(e) => setPartnerAName(e.target.value)}
                      placeholder="Person 1 name"
                      className="w-full min-h-[44px] px-3 py-2 rounded-lg border text-xs outline-none disabled:opacity-50"
                      style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                    />
                  </div>
                  <div>
                    <label htmlFor="together-partner-b-name" className="sr-only">
                      Person 2 name
                    </label>
                    <input
                      id="together-partner-b-name"
                      name="partnerBName"
                      type="text"
                      maxLength={24}
                      disabled={spinning}
                      value={partnerBName}
                      onChange={(e) => setPartnerBName(e.target.value)}
                      placeholder="Person 2 name"
                      className="w-full min-h-[44px] px-3 py-2 rounded-lg border text-xs outline-none disabled:opacity-50"
                      style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                    />
                  </div>
                </div>
              )}

              {/* Visual SVG Wheel with Readable Slice Labels (TWP-006) */}
              <div className="flex flex-col items-center my-4">
                <div
                  aria-hidden="true"
                  className="w-0 h-0 border-l-[10px] border-r-[10px] border-t-[16px] border-l-transparent border-r-transparent border-t-[var(--primary)] mb-1"
                />
                <div
                  className="w-56 h-56 rounded-full border-4 shadow-lg flex items-center justify-center relative overflow-hidden"
                  style={{
                    borderColor: "var(--border)",
                    background: "var(--bg)",
                    transform: `rotate(${wheelRotation}deg)`,
                    transitionProperty: "transform",
                    transitionDuration: `${wheelTransitionMs}ms`,
                    transitionTimingFunction: "cubic-bezier(0.16, 1, 0.3, 1)",
                  }}
                >
                  {wheelSlices.length > 0 ? (
                    <svg
                      viewBox="0 0 240 240"
                      className="w-full h-full"
                      role="img"
                      aria-label={`Spin wheel with ${wheelSlices.length} ${wheelMode === "food" ? "dish" : "bill"} options`}
                    >
                      {wheelSlices.map((slice) => (
                        <g key={`${slice.index}-${slice.fullLabel}`}>
                          <path
                            d={slice.pathD}
                            fill={slice.fill}
                            stroke="#FFFFFF"
                            strokeWidth="1.5"
                          />
                          <text
                            x={slice.textX}
                            y={slice.textY}
                            fill={slice.textColor}
                            fontSize="9.5"
                            fontWeight="700"
                            textAnchor="middle"
                            dominantBaseline="central"
                            transform={`rotate(${slice.textRotationDeg} ${slice.textX} ${slice.textY})`}
                          >
                            {slice.label}
                          </text>
                        </g>
                      ))}
                      <circle
                        cx="120"
                        cy="120"
                        r="26"
                        fill="#FFFFFF"
                        stroke="#E5E7EB"
                        strokeWidth="2"
                      />
                      <text
                        x="120"
                        y="120"
                        fill="#111827"
                        fontSize="11"
                        fontWeight="800"
                        textAnchor="middle"
                        dominantBaseline="central"
                      >
                        SPIN
                      </text>
                    </svg>
                  ) : (
                    <div
                      className="w-14 h-14 rounded-full flex items-center justify-center font-extrabold text-xs shadow-md"
                      style={{ background: "var(--surface)", color: "var(--text)" }}
                    >
                      SPIN
                    </div>
                  )}
                </div>

                <div
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  className="mt-4 w-full"
                >
                  {wheelResult && (
                    <div
                      className="p-3 rounded-xl border text-center"
                      style={{ background: "var(--bg)", borderColor: "var(--primary)" }}
                    >
                      <p className="text-[11px] font-bold uppercase" style={{ color: "var(--text-secondary)" }}>
                        Wheel Picked:
                      </p>
                      <p className="font-extrabold text-base mt-0.5">{wheelResult}</p>
                      {wheelSelectedFood && (
                        <button
                          type="button"
                          onClick={() => handleAddMenuItem(wheelSelectedFood)}
                          className="mt-2 inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold text-white"
                          style={{ background: "var(--primary-fill)" }}
                        >
                          Add to Cart · ₹{wheelSelectedFood.ourPrice}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSpinWheel}
              disabled={spinning || activeWheelLabels.length === 0}
              className={`w-full min-h-[44px] py-3 rounded-xl font-bold text-sm text-white transition-all hover:opacity-90 disabled:opacity-50 ${
                wheelMode === "bill" ? "bg-violet-700 hover:bg-violet-800" : ""
              }`}
              style={wheelMode === "food" ? { background: "var(--primary-fill)" } : undefined}
            >
              {spinning ? "Spinning..." : "Spin Now"}
            </button>
          </section>

          {/* Instant 50/50 Split Calculator + WhatsApp Share */}
          <section
            className="rounded-2xl p-5 md:p-6 border flex flex-col justify-between"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div>
              <h2 className="text-lg md:text-xl font-extrabold flex items-center gap-2 mb-1">
                <Share2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                Instant 50/50 Split Calculator
              </h2>
              <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
                One clean Razorpay checkout — split the bill effortlessly on WhatsApp (zero extra
                fees or stuck refunds).
              </p>

              <div className="grid grid-cols-2 gap-3 mb-2">
                <div>
                  <label
                    htmlFor="split-total-input"
                    className="block text-xs font-bold mb-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Total Bill (₹)
                  </label>
                  <input
                    id="split-total-input"
                    type="text"
                    inputMode="decimal"
                    value={customSplitTotal}
                    onChange={(e) => setCustomSplitTotal(e.target.value)}
                    placeholder={String(activeCartGrandTotal > 0 ? activeCartGrandTotal : 499)}
                    aria-invalid={!splitValidation.valid}
                    aria-describedby="split-total-helper"
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-sm font-bold outline-none"
                    style={{
                      background: "var(--bg)",
                      borderColor: !splitValidation.valid ? "var(--error)" : "var(--border)",
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="split-people-select"
                    className="block text-xs font-bold mb-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Split Between
                  </label>
                  <select
                    id="split-people-select"
                    value={splitPeople}
                    onChange={(e) => setSplitPeople(Number(e.target.value))}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-sm font-bold outline-none"
                    style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                  >
                    {[2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        {n === 2 ? "2 People (50/50)" : `${n} Friends`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div id="split-total-helper" className="mb-4 min-h-[1.25rem]">
                {!splitValidation.valid ? (
                  <p role="alert" className="text-xs font-semibold" style={{ color: "var(--error)" }}>
                    {splitValidation.error}
                  </p>
                ) : splitValidation.usingFallback ? (
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {splitValidation.fallbackSource === "cart"
                      ? "Using your current cart total"
                      : "Using ₹499 sample total"}
                  </p>
                ) : splitValidation.roundedFrom !== null ? (
                  <p className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                    Rounded ₹{splitValidation.roundedFrom.toFixed(2)} to ₹
                    {splitValidation.effectiveTotal} for whole-rupee UPI split.
                  </p>
                ) : null}
              </div>

              {splitShare ? (
                <div
                  className="rounded-xl p-4 border mb-4"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                >
                  <div className="flex items-center justify-between text-xs mb-2" style={{ color: "var(--text-secondary)" }}>
                    <span>Grand Total</span>
                    <span className="font-bold text-sm flex items-center" style={{ color: "var(--text)" }}>
                      <IndianRupee className="w-3.5 h-3.5" aria-hidden="true" />
                      {splitShare.split.total}
                    </span>
                  </div>

                  {splitShare.split.peopleCount === 2 ? (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="p-3 rounded-lg border text-center" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
                        <p className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                          Host Share
                        </p>
                        <p className="text-xl font-extrabold mt-0.5" style={{ color: "var(--primary)" }}>
                          ₹{splitShare.split.primaryShare}
                        </p>
                      </div>
                      <div className="p-3 rounded-lg border text-center" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
                        <p className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                          Partner Share
                        </p>
                        <p className="text-xl font-extrabold mt-0.5 text-emerald-700 dark:text-emerald-400">
                          ₹{splitShare.split.partnerShare}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {splitShare.split.shares.map((amt, idx) => (
                        <span
                          key={idx}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold border"
                          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                        >
                          P{idx + 1}: ₹{amt}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className="rounded-xl p-4 border mb-4 text-xs text-center"
                  style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text-secondary)" }}
                >
                  Enter a valid bill amount between ₹1 and ₹50,000 to view the split breakdown.
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={!splitShare}
                onClick={() => void handleCopySplit()}
                className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] py-3 rounded-xl font-bold text-sm border transition-all hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              >
                {copiedSplit ? <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
                {copiedSplit ? "Copied" : "Copy Text"}
              </button>
              {splitShare ? (
                <a
                  href={splitShare.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] py-3 rounded-xl font-bold text-sm text-white bg-emerald-700 hover:bg-emerald-800 transition-all"
                >
                  <Share2 className="w-4 h-4" aria-hidden="true" /> WhatsApp Split
                </a>
              ) : (
                <button
                  type="button"
                  disabled
                  className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] py-3 rounded-xl font-bold text-sm text-white bg-emerald-700 opacity-50 cursor-not-allowed"
                >
                  <Share2 className="w-4 h-4" aria-hidden="true" /> WhatsApp Split
                </button>
              )}
            </div>
          </section>
        </div>

        {/* SECTION 4: One-Tap Replay Our Date (Live Stock & Price Revalidation) */}
        <section
          className="rounded-2xl p-5 md:p-6 border"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <h2 className="text-lg md:text-xl font-extrabold flex items-center gap-2 mb-1">
            <RotateCcw className="w-5 h-5 text-sky-700 dark:text-sky-400" aria-hidden="true" />
            Replay Our Date
          </h2>
          <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
            One-tap reorder from your past orders — every item is revalidated live for current
            stock and current menu price before checkout.
          </p>

          {lastReplayReport &&
            (lastReplayReport.removedItems.length > 0 ||
              lastReplayReport.priceChanges.length > 0) && (
              <div className="mb-4 p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs space-y-2">
                <div className="font-bold flex items-center gap-1.5 text-amber-800 dark:text-amber-400">
                  <AlertCircle className="w-4 h-4" aria-hidden="true" /> Live Menu Revalidation Summary
                </div>
                {lastReplayReport.removedItems.length > 0 && (
                  <ul className="list-disc pl-5 space-y-0.5">
                    {lastReplayReport.removedItems.map((r, idx) => (
                      <li key={`${r.itemId || r.name}-${idx}`}>
                        Removed <b>{r.name}</b> — {r.reason}
                      </li>
                    ))}
                  </ul>
                )}
                {lastReplayReport.priceChanges.length > 0 && (
                  <ul className="list-disc pl-5 space-y-0.5">
                    {lastReplayReport.priceChanges.map((p) => (
                      <li key={p.itemId}>
                        Updated <b>{p.name}</b> price: ₹{p.oldPrice} → ₹{p.newPrice}
                      </li>
                    ))}
                  </ul>
                )}
                {lastReplayReport.validItems.length > 0 && (
                  <Link
                    href="/checkout"
                    className="inline-flex items-center gap-1 min-h-[44px] font-bold underline"
                    style={{ color: "var(--primary)" }}
                  >
                    Proceed to Checkout with updated cart <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                )}
              </div>
            )}

          {!user ? (
            <div
              className="rounded-xl p-5 border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                Sign in to replay one of your previous orders in 1 tap.
              </p>
              <Link
                href="/login?redirect=/together"
                className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-white whitespace-nowrap self-start sm:self-center"
                style={{ background: "var(--primary-fill)" }}
              >
                Login to Replay
              </Link>
            </div>
          ) : loadingPastOrders ? (
            <div className="py-6 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--primary)" }} />
            </div>
          ) : pastOrders.length === 0 ? (
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              No past orders found yet — place your first order and it will appear here for 1-tap
              replays!
            </p>
          ) : (
            <div className="space-y-3">
              {pastOrders.map((order) => (
                <div
                  key={order.id}
                  className="p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                >
                  <div className="min-w-0">
                    <p className="font-bold text-sm">
                      Order #{order.id.slice(-8).toUpperCase()}
                    </p>
                    <p className="text-xs truncate mt-0.5" style={{ color: "var(--text-secondary)" }}>
                      {order.items.map((i) => `${i.qty}x ${i.name}`).join(", ")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleReplayOrder(order)}
                    disabled={replayingOrderId === order.id}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl font-bold text-xs text-white whitespace-nowrap disabled:opacity-60"
                    style={{ background: "var(--primary-fill)" }}
                  >
                    {replayingOrderId === order.id ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking Live Menu...
                      </>
                    ) : (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" /> Replay Our Date
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      <Footer hasFloatingCart />
      <BottomNav />
      <FloatingCartButton />
      {locationPickerOpen && (
        <LocationPickerModal
          isOpen={locationPickerOpen}
          onClose={() => setLocationPickerOpen(false)}
        />
      )}
    </div>
  );
}
