"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Minus,
  Package,
  Plus,
  X,
} from "lucide-react";
import { useCart } from "@/lib/contexts";
import {
  MAX_CART_DISTINCT_ITEMS,
  MAX_CART_ITEM_QTY,
  type CartItem,
} from "@/lib/contexts/CartContext";
import {
  useAdaptiveTierControl,
  type AdaptiveTier,
} from "@/lib/hooks/useAdaptiveTier";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { RollingNumber } from "@/lib/components/common/RollingNumber";
import {
  computeCartDirectSavings,
  formatDisplayNameWithMeasure,
  resolveCartPackingMode,
  resolveItemMeasure,
  type PackingZone,
} from "@/lib/storefront/culinaryMetadata";
import {
  buildPackStepOptions,
  buildPairingTabs,
  computePlateSlotLayout,
  getBoxVesselVisual,
  type PlateCandidateItem,
  type PlatePairingTabKey,
} from "@/lib/storefront/plateComposerHelpers";

export interface PlateComposerItem extends PlateCandidateItem {
  baseCost?: number;
  hotelProfit?: number;
}

export interface PlateSealConfirmPayload {
  heroName: string;
  extraCount: number;
  modeLabel: string;
}

export interface PlateStudioComposerProps {
  heroItem: PlateComposerItem;
  allMenuItems: ReadonlyArray<PlateComposerItem>;
  merchantId: string;
  merchantName: string;
  sessionTier?: AdaptiveTier;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
  onClose: () => void;
  onSealedConfirm: (payload: PlateSealConfirmPayload) => void;
}

type ComposerBeat = "pick_pack" | "pairings" | "sealing";

function safeVibrate(enabled: boolean): void {
  if (!enabled) return;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(8);
    }
  } catch {
    // Ignore unsupported or blocked vibration
  }
}

export function PlateStudioComposer({
  heroItem,
  allMenuItems,
  merchantId,
  merchantName,
  sessionTier,
  orderingDisabled = false,
  onBlockedAdd,
  onClose,
  onSealedConfirm,
}: PlateStudioComposerProps) {
  const { items: cartItems, merchantId: cartMerchantId, addItems } = useCart();
  const { tier: hookTier, reducedMotion } = useAdaptiveTierControl();

  // Session-Locked Tier Guard (Anti-Flap Trap #2):
  // Lock detected gear on mount so a mid-session 4G <-> 3G blip never snaps or
  // cancels an active glide, blur, or box seal animation. `reducedMotion` stays live.
  const lockedTierRef = useRef<AdaptiveTier>(sessionTier ?? hookTier);
  const lockedTier = lockedTierRef.current;

  const dialogRef = useRef<HTMLDivElement>(null);
  const sealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generationRef = useRef<number>(0);
  const sealedOnceRef = useRef<boolean>(false);

  const [beat, setBeat] = useState<ComposerBeat>("pick_pack");
  const [heroQty, setHeroQty] = useState<number>(1);
  const [plateSlideDir, setPlateSlideDir] = useState<"left" | "right" | null>(null);
  const [plateSlideTick, setPlateSlideTick] = useState<number>(0);
  const [selectedPairings, setSelectedPairings] = useState<Record<string, number>>({});
  const [lidClosed, setLidClosed] = useState<boolean>(false);
  const [sheenX, setSheenX] = useState<number>(0);
  const [sheenActive, setSheenActive] = useState<boolean>(false);

  const allowMotion = lockedTier !== "light" && !reducedMotion;
  const allowCinema =
    (lockedTier === "cinema" || lockedTier === "flagship") && !reducedMotion;
  const allowFlagshipSheen = lockedTier === "flagship" && !reducedMotion;

  useFocusTrap(dialogRef, true);

  const clearTimers = useCallback(() => {
    if (sealTimerRef.current !== null) {
      clearTimeout(sealTimerRef.current);
      sealTimerRef.current = null;
    }
    if (handoffTimerRef.current !== null) {
      clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
    }
  }, []);

  const handleSafeClose = useCallback(() => {
    generationRef.current += 1;
    clearTimers();
    onClose();
  }, [clearTimers, onClose]);

  useEffect(() => {
    const prevOverflow =
      typeof document !== "undefined" ? document.body.style.overflow : "";
    if (typeof document !== "undefined") {
      document.body.style.overflow = "hidden";
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleSafeClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      generationRef.current += 1;
      clearTimers();
      document.removeEventListener("keydown", handleKeyDown);
      if (
        typeof document !== "undefined" &&
        !document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        document.body.style.overflow = prevOverflow === "hidden" ? "" : prevOverflow;
      }
    };
  }, [clearTimers, handleSafeClose]);

  const packSteps = useMemo(() => buildPackStepOptions(heroItem), [heroItem]);
  const pairingTabs = useMemo(
    () => buildPairingTabs(heroItem, allMenuItems),
    [heroItem, allMenuItems]
  );

  const defaultTabKey: PlatePairingTabKey = useMemo(() => {
    const firstNonEmpty = pairingTabs.find((t) => t.items.length > 0);
    return firstNonEmpty?.key ?? pairingTabs[0]?.key ?? "sides";
  }, [pairingTabs]);

  const [activeTabKey, setActiveTabKey] = useState<PlatePairingTabKey>(defaultTabKey);

  const activeTab =
    pairingTabs.find((t) => t.key === activeTabKey) ?? pairingTabs[0];

  const heroMeasure = useMemo(
    () =>
      resolveItemMeasure({
        name: heroItem.name,
        measureUnit: heroItem.measureUnit,
      }),
    [heroItem.name, heroItem.measureUnit]
  );

  const { cleanName: cleanHeroName, measureLabel: heroMeasureLabel } =
    formatDisplayNameWithMeasure(heroItem.name, heroMeasure, heroQty);

  const itemById = useMemo(() => {
    const map = new Map<string, PlateComposerItem>();
    map.set(heroItem.id, heroItem);
    for (const item of allMenuItems) {
      map.set(item.id, item);
    }
    return map;
  }, [allMenuItems, heroItem]);

  const pairingEntries = useMemo(() => {
    const entries: Array<{ item: PlateComposerItem; qty: number }> = [];
    for (const [itemId, qty] of Object.entries(selectedPairings)) {
      if (qty > 0) {
        const found = itemById.get(itemId);
        if (found && found.isAvailable !== false) {
          entries.push({ item: found, qty });
        }
      }
    }
    return entries;
  }, [itemById, selectedPairings]);

  const extraCount = useMemo(
    () => pairingEntries.reduce((sum, entry) => sum + entry.qty, 0),
    [pairingEntries]
  );

  const batchCartItems: CartItem[] = useMemo(() => {
    const toCartItem = (item: PlateComposerItem, qty: number): CartItem => {
      const safeBaseCost =
        typeof item.baseCost === "number" && Number.isFinite(item.baseCost)
          ? item.baseCost
          : 0;
      const safeHotelProfit =
        typeof item.hotelProfit === "number" && Number.isFinite(item.hotelProfit)
          ? item.hotelProfit
          : 0;
      return {
        itemId: item.id,
        name: item.name,
        ourPrice: item.ourPrice,
        aggregatorPrice: item.aggregatorPrice ?? null,
        baseCost: safeBaseCost,
        hotelProfit: safeHotelProfit,
        qty,
        imageUrl: item.imageUrl ?? "",
        veg: item.veg ?? true,
        ...(item.category ? { category: item.category } : {}),
        ...(item.measureUnit !== undefined ? { measureUnit: item.measureUnit } : {}),
        ...(item.packingZone !== undefined
          ? { packingZone: item.packingZone as PackingZone | null }
          : {}),
      };
    };

    const list: CartItem[] = [toCartItem(heroItem, heroQty)];
    for (const entry of pairingEntries) {
      list.push(toCartItem(entry.item, entry.qty));
    }
    return list;
  }, [heroItem, heroQty, pairingEntries]);

  const batchTotal = useMemo(
    () =>
      batchCartItems.reduce((sum, item) => sum + item.ourPrice * item.qty, 0),
    [batchCartItems]
  );

  const batchDirectSavings = useMemo(
    () => computeCartDirectSavings(batchCartItems),
    [batchCartItems]
  );

  const plateLayout = useMemo(
    () =>
      computePlateSlotLayout(
        batchCartItems.map((item) => ({
          itemId: item.itemId,
          name: item.name,
          category: item.category,
          packingZone: item.packingZone,
        }))
      ),
    [batchCartItems]
  );

  const packingMode = useMemo(
    () =>
      resolveCartPackingMode(
        batchCartItems.map((item) => ({
          name: item.name,
          category: item.category,
          packingZone: item.packingZone,
        }))
      ),
    [batchCartItems]
  );

  const vessel = useMemo(
    () => getBoxVesselVisual(packingMode, merchantName),
    [merchantName, packingMode]
  );

  const activePackIdx = Math.max(
    0,
    packSteps.findIndex((step) => step.qty === heroQty)
  );
  const prevPeekStep = activePackIdx > 0 ? packSteps[activePackIdx - 1] : null;
  const nextPeekStep =
    activePackIdx < packSteps.length - 1 ? packSteps[activePackIdx + 1] : null;

  const isCrossBranchCart =
    Array.isArray(cartItems) &&
    cartItems.length > 0 &&
    cartMerchantId !== null &&
    cartMerchantId !== undefined &&
    cartMerchantId !== merchantId;

  const distinctItemIdSet = useMemo(() => {
    const set = new Set<string>();
    if (Array.isArray(cartItems) && !isCrossBranchCart) {
      for (const item of cartItems) {
        if (item.itemId) set.add(item.itemId);
      }
    }
    set.add(heroItem.id);
    for (const [id, qty] of Object.entries(selectedPairings)) {
      if (qty > 0) set.add(id);
    }
    return set;
  }, [cartItems, heroItem.id, isCrossBranchCart, selectedPairings]);

  const handleSelectPackQty = useCallback(
    (nextQty: number) => {
      if (nextQty === heroQty) return;
      if (allowMotion) {
        setPlateSlideDir(nextQty > heroQty ? "right" : "left");
        setPlateSlideTick((t) => t + 1);
      }
      safeVibrate(allowMotion);
      setHeroQty(nextQty);
    },
    [allowMotion, heroQty]
  );

  const handleIncrementPairing = useCallback(
    (itemId: string) => {
      setSelectedPairings((prev) => {
        const currentQty = prev[itemId] ?? 0;
        if (currentQty >= MAX_CART_ITEM_QTY) return prev;

        if (
          currentQty === 0 &&
          !distinctItemIdSet.has(itemId) &&
          distinctItemIdSet.size >= MAX_CART_DISTINCT_ITEMS
        ) {
          return prev;
        }

        safeVibrate(allowMotion);
        return { ...prev, [itemId]: Math.min(MAX_CART_ITEM_QTY, currentQty + 1) };
      });
    },
    [allowMotion, distinctItemIdSet]
  );

  const handleDecrementPairing = useCallback(
    (itemId: string) => {
      setSelectedPairings((prev) => {
        const currentQty = prev[itemId] ?? 0;
        if (currentQty <= 0) return prev;
        safeVibrate(allowMotion);
        if (currentQty === 1) {
          const next = { ...prev };
          delete next[itemId];
          return next;
        }
        return { ...prev, [itemId]: currentQty - 1 };
      });
    },
    [allowMotion]
  );

  const handleStagePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!allowFlagshipSheen) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) return;
      const nextX = Math.max(
        -28,
        Math.min(Math.round(rect.width - 28), Math.round(e.clientX - rect.left - 28))
      );
      setSheenX(nextX);
      if (!sheenActive) setSheenActive(true);
    },
    [allowFlagshipSheen, sheenActive]
  );

  const handleStagePointerLeave = useCallback(() => {
    if (sheenActive) setSheenActive(false);
  }, [sheenActive]);

  const handleSealAndAdd = useCallback(() => {
    if (heroItem.isAvailable === false) return;

    // Browse-only guard: never mutate cart or trigger fake confirmation island
    if (orderingDisabled) {
      handleSafeClose();
      onBlockedAdd?.();
      return;
    }

    if (sealedOnceRef.current) return;
    sealedOnceRef.current = true;

    // Cross-branch guard: delegate cleanly to global MerchantSwitchModal without fake island
    if (isCrossBranchCart) {
      addItems(batchCartItems, merchantId, merchantName, "single_item");
      handleSafeClose();
      return;
    }

    // Single atomic add on final confirmation
    addItems(batchCartItems, merchantId, merchantName, "single_item");
    safeVibrate(allowMotion);

    const payload: PlateSealConfirmPayload = {
      heroName: cleanHeroName,
      extraCount,
      modeLabel: vessel.shortLabel,
    };

    // Gear 1 ("light") or OS Reduce Motion: instant resolve
    if (!allowMotion) {
      onSealedConfirm(payload);
      handleSafeClose();
      return;
    }

    const gen = ++generationRef.current;
    clearTimers();
    setBeat("sealing");
    setLidClosed(false);

    sealTimerRef.current = setTimeout(() => {
      if (generationRef.current !== gen) return;
      setLidClosed(true);
    }, allowCinema ? 240 : 120);

    handoffTimerRef.current = setTimeout(() => {
      if (generationRef.current !== gen) return;
      onSealedConfirm(payload);
      onClose();
    }, allowCinema ? 920 : 480);
  }, [
    addItems,
    allowCinema,
    allowMotion,
    batchCartItems,
    cleanHeroName,
    clearTimers,
    extraCount,
    handleSafeClose,
    heroItem.isAvailable,
    isCrossBranchCart,
    merchantId,
    merchantName,
    onBlockedAdd,
    onClose,
    onSealedConfirm,
    orderingDisabled,
    vessel.shortLabel,
  ]);

  const fallbackVariantFor = (item?: { veg?: boolean } | null) =>
    item?.veg === true ? "veg" : item?.veg === false ? "non_veg" : "neutral";

  const plateSlideClass =
    allowMotion && plateSlideDir === "right"
      ? "plate-carousel-enter-right"
      : allowMotion && plateSlideDir === "left"
        ? "plate-carousel-enter-left"
        : "";

  const headerTitle =
    beat === "pick_pack"
      ? heroMeasure.kind === "weight_g"
        ? "Pick your pack"
        : "Pick your plate"
      : beat === "pairings"
        ? "Complete your plate"
        : `Sealing ${vessel.shortLabel}`;

  const finalCtaLabel =
    heroItem.isAvailable === false
      ? "Currently Unavailable"
      : orderingDisabled
        ? "Select Location to Order"
        : beat === "sealing"
          ? "Packing your box..."
          : "Add to Cart";

  return (
    <div
      className={`fixed inset-0 z-[60] flex items-end lg:items-center justify-center lg:p-6 bg-black/55 ${
        allowMotion ? "backdrop-blur-xs" : ""
      }`}
      onClick={beat === "sealing" ? undefined : handleSafeClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${headerTitle}: ${cleanHeroName}`}
        className="relative w-full h-[100dvh] lg:h-[min(86dvh,760px)] lg:max-w-5xl lg:rounded-3xl overflow-hidden flex flex-col lg:grid lg:grid-cols-12 shadow-2xl"
        style={{ background: "var(--bg)", color: "var(--text)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Minimal Header */}
        <div
          className="lg:col-span-12 flex items-center justify-between px-4 py-3 border-b flex-shrink-0"
          style={{ borderColor: "var(--border)", background: "var(--surface)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {beat === "pairings" ? (
              <button
                type="button"
                onClick={() => setBeat("pick_pack")}
                aria-label="Back to pack size"
                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -ml-2 rounded-full hover:opacity-80"
                style={{ color: "var(--text)" }}
              >
                <ArrowLeft className="w-5 h-5" aria-hidden="true" />
              </button>
            ) : null}
            <div className="min-w-0">
              <p
                className="text-xs font-medium truncate"
                style={{ color: "var(--text-secondary)" }}
              >
                {merchantName || "Fresh Kitchen"}
              </p>
              <h2 className="text-base sm:text-lg font-bold leading-tight truncate heading-tight">
                {headerTitle}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSafeClose}
            aria-label="Close plate composer"
            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -mr-2 rounded-full hover:opacity-80 flex-shrink-0"
            style={{ color: "var(--text)" }}
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* LEFT / TOP: Creamy Porcelain Studio Stage & Beat 4 Vessel Box */}
        <div
          className="relative lg:col-span-7 flex flex-col items-center justify-center px-4 py-5 sm:py-6 overflow-hidden flex-shrink-0 min-h-[280px] sm:min-h-[340px] lg:min-h-0 porcelain-stage"
          onPointerMove={handleStagePointerMove}
          onPointerLeave={handleStagePointerLeave}
        >
          {/* Gear 4 Flagship pixel-accurate specular sheen */}
          {allowFlagshipSheen && sheenActive && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 w-14 opacity-35 z-30"
              style={{
                background:
                  "linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.8), transparent)",
                transform: `translate3d(${sheenX}px, 0, 0)`,
              }}
            />
          )}

          {beat !== "sealing" ? (
            <div className="flex flex-col items-center w-full max-w-[330px] sm:max-w-[380px]">
              <div className="relative w-full aspect-square flex items-center justify-center">
                {/* Gear 2+ Left/Right Peek Plates on Pack Carousel */}
                {allowMotion && beat === "pick_pack" && prevPeekStep && (
                  <button
                    type="button"
                    onClick={() => handleSelectPackQty(prevPeekStep.qty)}
                    aria-label={`Select ${prevPeekStep.label}`}
                    className="hidden sm:flex absolute -left-20 w-24 h-24 rounded-full items-center justify-center opacity-50 hover:opacity-85 transition-opacity plate-rim"
                  >
                    <span
                      className="text-xs font-bold tabular-nums px-2"
                      style={{ color: "var(--text)" }}
                    >
                      {prevPeekStep.label}
                    </span>
                  </button>
                )}
                {allowMotion && beat === "pick_pack" && nextPeekStep && (
                  <button
                    type="button"
                    onClick={() => handleSelectPackQty(nextPeekStep.qty)}
                    aria-label={`Select ${nextPeekStep.label}`}
                    className="hidden sm:flex absolute -right-20 w-24 h-24 rounded-full items-center justify-center opacity-50 hover:opacity-85 transition-opacity plate-rim"
                  >
                    <span
                      className="text-xs font-bold tabular-nums px-2"
                      style={{ color: "var(--text)" }}
                    >
                      {nextPeekStep.label}
                    </span>
                  </button>
                )}

                {/* Porcelain Plate Disc (nudges left when chilled drinks sit beside right rim) */}
                <div
                  key={allowMotion && beat === "pick_pack" ? plateSlideTick : "static"}
                  className={`relative aspect-square rounded-full plate-rim flex items-center justify-center transition-transform duration-500 ${
                    plateLayout.besidePlateSlots.length > 0
                      ? "w-[74%] sm:w-[76%] -translate-x-[7%]"
                      : "w-[84%]"
                  } ${plateSlideClass}`}
                >
                  {/* Subtle ceramic inner glaze ring */}
                  <div
                    aria-hidden="true"
                    className="absolute inset-[8%] rounded-full border opacity-35"
                    style={{ borderColor: "var(--border)" }}
                  />

                  {/* On-Plate Medallions with animated no-clutter ×N badge */}
                  {plateLayout.onPlateSlots.map((slot) => {
                    const slotItem = itemById.get(slot.itemId);
                    if (!slotItem) return null;
                    const slotQty =
                      slot.itemId === heroItem.id
                        ? heroQty
                        : selectedPairings[slot.itemId] ?? 1;
                    const basePct =
                      slot.itemId === heroItem.id &&
                      plateLayout.onPlateSlots.length === 1
                        ? 58
                        : 42;
                    return (
                      <div
                        key={slot.itemId}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full plate-medallion overflow-hidden ${
                          allowMotion ? "plate-medallion-enter" : ""
                        }`}
                        style={{
                          left: `${slot.xPct}%`,
                          top: `${slot.yPct}%`,
                          width: `${basePct * slot.scale}%`,
                          aspectRatio: "1 / 1",
                          zIndex: slot.zIndex,
                        }}
                      >
                        <SafeFoodImage
                          src={slotItem.imageUrl}
                          alt={slotItem.name}
                          sizes="180px"
                          priority={slot.itemId === heroItem.id}
                          fallbackVariant={fallbackVariantFor(slotItem)}
                          className="object-cover rounded-full"
                        />
                        {slotQty > 1 && (
                          <span
                            key={`${slot.itemId}-qty-${slotQty}`}
                            className={`absolute bottom-1 right-1 px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-[#181512] text-white border border-white/25 ${
                              allowMotion ? "animate-count-up" : ""
                            }`}
                            aria-label={`${slotQty} of ${slotItem.name}`}
                          >
                            ×{slotQty}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Chilled Drinks outside right rim (zero clipping inside container) */}
                {plateLayout.besidePlateSlots.map((slot) => {
                  const drinkItem = itemById.get(slot.itemId);
                  if (!drinkItem) return null;
                  const drinkQty = selectedPairings[slot.itemId] ?? 1;
                  return (
                    <div
                      key={slot.itemId}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full plate-medallion overflow-hidden ${
                        allowMotion ? "plate-medallion-enter" : ""
                      }`}
                      style={{
                        left: `${slot.xPct}%`,
                        top: `${slot.yPct}%`,
                        width: `${Math.round(slot.scale * 50)}%`,
                        aspectRatio: "1 / 1",
                        zIndex: slot.zIndex,
                      }}
                    >
                      <SafeFoodImage
                        src={drinkItem.imageUrl}
                        alt={drinkItem.name}
                        sizes="110px"
                        fallbackVariant={fallbackVariantFor(drinkItem)}
                        className="object-cover rounded-full"
                      />
                      {drinkQty > 1 && (
                        <span
                          key={`${slot.itemId}-qty-${drinkQty}`}
                          className={`absolute bottom-0.5 right-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-[#181512] text-white border border-white/25 ${
                            allowMotion ? "animate-count-up" : ""
                          }`}
                        >
                          ×{drinkQty}
                        </span>
                      )}
                    </div>
                  );
                })}

                {plateLayout.overflowCount > 0 && (
                  <span className="absolute bottom-1 right-2 z-20 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#181512] text-white border border-white/20 tabular-nums">
                    +{plateLayout.overflowCount} more
                  </span>
                )}
              </div>

              {/* Quiet vessel pill in normal flex flow below plate */}
              <div
                className="mt-3 px-3 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap"
                style={{
                  background: "var(--surface)",
                  color: "var(--text-secondary)",
                  borderColor: "var(--border)",
                }}
              >
                {vessel.shortLabel}
              </div>
            </div>
          ) : (
            /* Beat 4: Category-Smart Cream-Gold / Kraft Box Seal & 3D Lid Fold */
            <div className="relative w-full max-w-[300px] sm:max-w-[340px] flex flex-col items-center justify-center py-4">
              <div
                className="relative w-full aspect-[4/3] rounded-2xl border p-4 shadow-2xl flex flex-col items-center justify-center overflow-hidden"
                style={{
                  background: vessel.surfaceBg,
                  borderColor: vessel.borderHex,
                }}
              >
                <div
                  className="w-full h-full rounded-xl flex items-center justify-center gap-2 p-3 flex-wrap"
                  style={{ background: vessel.innerWellBg }}
                >
                  {batchCartItems.slice(0, 4).map((item) => (
                    <div
                      key={item.itemId}
                      className="relative w-12 h-12 sm:w-14 sm:h-14 rounded-full overflow-hidden border-2 border-white/50 transition-transform duration-500"
                      style={{
                        transform: lidClosed ? "scale(0.84) translateY(8px)" : "scale(1)",
                      }}
                    >
                      <SafeFoodImage
                        src={item.imageUrl}
                        alt={item.name}
                        sizes="56px"
                        fallbackVariant={fallbackVariantFor(item)}
                        className="object-cover rounded-full"
                      />
                    </div>
                  ))}
                </div>

                {/* Folding Branded Lid */}
                <div
                  className={`absolute inset-0 rounded-2xl border flex flex-col items-center justify-center px-5 text-center box-lid-fold ${
                    lidClosed ? "box-lid-closed" : "box-lid-open"
                  }`}
                  style={{
                    background: vessel.lidBg,
                    borderColor: vessel.borderHex,
                    color: vessel.sealTextColor,
                  }}
                >
                  <Package
                    className="w-7 h-7 mb-2 opacity-85"
                    style={{ color: vessel.accentHex }}
                    aria-hidden="true"
                  />
                  <p className="text-lg sm:text-xl font-extrabold tracking-tight leading-tight line-clamp-2">
                    {vessel.lidBrandText}
                  </p>
                  <span
                    className="mt-2 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border"
                    style={{
                      borderColor: vessel.borderHex,
                      color: vessel.sealTextColor,
                    }}
                  >
                    {vessel.shortLabel}
                  </span>
                </div>
              </div>
              <p
                className="mt-3 text-xs font-semibold flex items-center gap-1.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                {lidClosed ? "Sealed fresh for your bag" : "Packing your selections..."}
              </p>
            </div>
          )}
        </div>

        {/* RIGHT / BOTTOM: Calm Pedestal Panel & Sticky Obsidian Action Bar */}
        <div
          className="lg:col-span-5 flex flex-col flex-1 min-h-0 border-t lg:border-t-0 lg:border-l"
          style={{ borderColor: "var(--border)", background: "var(--surface)" }}
        >
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
            {/* Dish Title + Large Crisp Rolling Price */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold border tabular-nums"
                  style={{
                    background: "var(--surface-muted)",
                    color: "var(--text)",
                    borderColor: "var(--border)",
                  }}
                >
                  {heroMeasureLabel}
                </span>
                {extraCount > 0 && (
                  <span
                    className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums"
                    style={{
                      background: "var(--accent-light)",
                      color: "var(--accent)",
                    }}
                  >
                    {extraCount} added
                  </span>
                )}
              </div>

              <h3 className="text-xl sm:text-2xl font-bold leading-snug heading-tight">
                {cleanHeroName}
              </h3>

              <p className="text-2xl sm:text-3xl font-extrabold tabular-nums tracking-tight">
                <RollingNumber value={batchTotal} prefix="₹" />
              </p>
            </div>

            {beat === "pick_pack" && (
              <div className="space-y-3">
                <p
                  className="text-xs font-semibold uppercase tracking-wide"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Choose {heroMeasure.kind === "weight_g" ? "weight" : "portion"}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2.5">
                  {packSteps.map((step) => {
                    const isSelected = step.qty === heroQty;
                    return (
                      <button
                        key={step.qty}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSelectPackQty(step.qty)}
                        className={`min-h-[56px] px-3 py-2.5 rounded-2xl border flex flex-col items-center justify-center gap-0.5 transition-all active:scale-[0.98] ${
                          isSelected
                            ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white border-[#181512] dark:border-[var(--primary-fill)]"
                            : ""
                        }`}
                        style={
                          !isSelected
                            ? {
                                background: "var(--bg)",
                                borderColor: "var(--border)",
                                color: "var(--text)",
                              }
                            : undefined
                        }
                      >
                        <span className="text-sm font-bold tabular-nums leading-tight">
                          {step.label}
                        </span>
                        <span
                          className={`text-xs font-medium tabular-nums ${
                            isSelected ? "text-white/85" : ""
                          }`}
                          style={
                            !isSelected
                              ? { color: "var(--text-secondary)" }
                              : undefined
                          }
                        >
                          ₹{step.totalPrice}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {beat === "pairings" && (
              <div className="space-y-3">
                {/* Quiet Minimal Underline Pairing Tabs */}
                <div
                  className="flex items-center gap-5 overflow-x-auto scrollbar-none border-b"
                  style={{ borderColor: "var(--border)" }}
                  role="tablist"
                  aria-label="Pairing categories"
                >
                  {pairingTabs.map((tab) => {
                    const isActive = tab.key === activeTab?.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => setActiveTabKey(tab.key)}
                        className={`min-h-[44px] px-1 border-b-2 text-xs sm:text-sm font-semibold whitespace-nowrap flex-shrink-0 transition-colors ${
                          isActive
                            ? "border-[#181512] dark:border-[var(--primary)] text-[var(--text)]"
                            : "border-transparent hover:opacity-80"
                        }`}
                        style={!isActive ? { color: "var(--text-secondary)" } : undefined}
                      >
                        {tab.label}
                        <span className="ml-1 text-[11px] font-normal opacity-75 tabular-nums">
                          {tab.items.length}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Clean Pairing Rows */}
                {!activeTab || activeTab.items.length === 0 ? (
                  <p
                    className="text-sm py-6 text-center rounded-2xl border"
                    style={{
                      background: "var(--bg)",
                      borderColor: "var(--border)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    No extra items in this tab — tap Add to Cart to seal your box.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {activeTab.items.slice(0, 18).map((item) => {
                      const pQty = selectedPairings[item.id] ?? 0;
                      const pMeasure = resolveItemMeasure({
                        name: item.name,
                        measureUnit: item.measureUnit,
                      });
                      const { cleanName: pCleanName } = formatDisplayNameWithMeasure(
                        item.name,
                        pMeasure,
                        Math.max(1, pQty)
                      );
                      const atDistinctCap =
                        pQty === 0 &&
                        !distinctItemIdSet.has(item.id) &&
                        distinctItemIdSet.size >= MAX_CART_DISTINCT_ITEMS;

                      return (
                        <div
                          key={item.id}
                          className="flex items-center gap-3 p-2.5 rounded-2xl border"
                          style={{
                            background: "var(--bg)",
                            borderColor:
                              pQty > 0 ? "var(--text)" : "var(--border)",
                          }}
                        >
                          <div className="relative w-12 h-12 rounded-full overflow-hidden flex-shrink-0 plate-medallion">
                            <SafeFoodImage
                              src={item.imageUrl}
                              alt={pCleanName}
                              sizes="48px"
                              fallbackVariant={fallbackVariantFor(item)}
                              className="object-cover rounded-full"
                            />
                          </div>

                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold truncate">
                              {pCleanName}
                            </p>
                            <p
                              className="text-xs font-medium tabular-nums"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              ₹{item.ourPrice}
                              {pMeasure.explicit ? ` · ${pMeasure.formatForQty(1)}` : ""}
                            </p>
                          </div>

                          {pQty === 0 ? (
                            <button
                              type="button"
                              disabled={atDistinctCap}
                              onClick={() => handleIncrementPairing(item.id)}
                              aria-label={`Add ${item.name} to plate`}
                              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] w-11 h-11 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white disabled:opacity-40"
                            >
                              <Plus className="w-4 h-4" aria-hidden="true" />
                            </button>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDecrementPairing(item.id)}
                                aria-label={`Remove one ${item.name} from plate`}
                                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] w-11 h-11 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
                              >
                                <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <span className="min-w-[24px] text-center text-xs font-bold tabular-nums">
                                {pQty}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleIncrementPairing(item.id)}
                                disabled={pQty >= MAX_CART_ITEM_QTY}
                                aria-label={`Add one more ${item.name} to plate`}
                                className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] w-11 h-11 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white disabled:opacity-40"
                              >
                                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {beat === "sealing" && (
              <div
                className="rounded-2xl p-4 border space-y-1.5"
                style={{
                  background: "var(--bg)",
                  borderColor: "var(--border)",
                }}
              >
                <p className="text-sm font-bold">{vessel.title}</p>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {vessel.description}
                </p>
              </div>
            )}
          </div>

          {/* Sticky Bottom Action Bar — Solid Obsidian Pill CTA */}
          <div
            className="px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] border-t space-y-2 flex-shrink-0"
            style={{ borderColor: "var(--border)", background: "var(--surface)" }}
          >
            {batchDirectSavings > 0 && (
              <p
                className="text-center text-xs font-semibold tabular-nums"
                style={{ color: "var(--accent)" }}
              >
                <RollingNumber value={batchDirectSavings} prefix="Direct savings ₹" />
              </p>
            )}

            {beat === "pick_pack" ? (
              <button
                type="button"
                onClick={() => setBeat("pairings")}
                className="w-full min-h-[52px] px-5 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white font-bold text-sm sm:text-base flex items-center justify-center gap-2 transition-transform active:scale-[0.98]"
              >
                <span>{orderingDisabled ? "Explore Pairings" : "Continue to Pairings"}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                disabled={heroItem.isAvailable === false || beat === "sealing"}
                onClick={handleSealAndAdd}
                className="w-full min-h-[52px] px-5 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white font-bold text-sm sm:text-base flex items-center justify-center gap-2 transition-transform active:scale-[0.98] disabled:opacity-50"
              >
                <span>{finalCtaLabel}</span>
                {!orderingDisabled && heroItem.isAvailable !== false && (
                  <span className="opacity-90">
                    · <RollingNumber value={batchTotal} prefix="₹" />
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
