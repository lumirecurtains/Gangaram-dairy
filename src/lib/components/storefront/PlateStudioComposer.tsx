"use client";

import Image from "next/image";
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
  Check,
  Minus,
  Package,
  ShoppingBag,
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
import { useNetworkDelivery } from "@/lib/hooks/useNetworkDelivery";
import {
  SafeFoodImage,
  hasRenderableFoodImage,
} from "@/lib/components/common/SafeFoodImage";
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

export type PlateComposerItem = PlateCandidateItem;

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
  const {
    items: cartItems,
    itemCount: cartItemCount,
    merchantId: cartMerchantId,
    addItems,
    openCartDrawer,
  } = useCart();
  const { tier: hookTier, reducedMotion } = useAdaptiveTierControl();
  const { imageQuality } = useNetworkDelivery();

  // Session-Locked Tier Guard (Anti-Flap Trap #2):
  // Lock detected gear on mount so a mid-session 4G <-> 3G blip never snaps or
  // cancels an active glide, blur, or box seal animation. `reducedMotion` stays live.
  const lockedTierRef = useRef<AdaptiveTier>(sessionTier ?? hookTier);
  const lockedTier = lockedTierRef.current;

  const dialogRef = useRef<HTMLDivElement>(null);
  const sealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const launchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generationRef = useRef<number>(0);
  const sealedOnceRef = useRef<boolean>(false);

  const [beat, setBeat] = useState<ComposerBeat>("pick_pack");
  const isSealingRef = useRef<boolean>(false);
  isSealingRef.current = beat === "sealing";
  const [heroQty, setHeroQty] = useState<number>(1);
  const [plateSlideDir, setPlateSlideDir] = useState<"left" | "right" | null>(null);
  const [plateSlideTick, setPlateSlideTick] = useState<number>(0);
  const [selectedPairings, setSelectedPairings] = useState<Record<string, number>>({});
  const [lidClosed, setLidClosed] = useState<boolean>(false);
  const [boxLaunching, setBoxLaunching] = useState<boolean>(false);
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
    if (launchTimerRef.current !== null) {
      clearTimeout(launchTimerRef.current);
      launchTimerRef.current = null;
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
      if (e.key === "Escape" && !isSealingRef.current) {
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
  const hasPairings = useMemo(
    () => pairingTabs.some((tab) => tab.items.length > 0),
    [pairingTabs]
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
      return {
        itemId: item.id,
        name: item.name,
        ourPrice: item.ourPrice,
        aggregatorPrice: item.aggregatorPrice ?? null,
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
    setBoxLaunching(false);

    sealTimerRef.current = setTimeout(() => {
      if (generationRef.current !== gen) return;
      setLidClosed(true);
    }, allowCinema ? 240 : 120);

    if (allowCinema) {
      launchTimerRef.current = setTimeout(() => {
        if (generationRef.current !== gen) return;
        setBoxLaunching(true);
      }, 760);
    }

    handoffTimerRef.current = setTimeout(() => {
      if (generationRef.current !== gen) return;
      onSealedConfirm(payload);
      onClose();
    }, allowCinema ? 1120 : 480);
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
    !allowMotion || beat !== "pick_pack"
      ? ""
      : plateSlideDir === "right"
        ? "plate-carousel-enter-right"
        : plateSlideDir === "left"
          ? "plate-carousel-enter-left"
          : "plate-slow-reveal";

  const headerTitle =
    beat === "pick_pack"
      ? heroMeasure.kind === "weight_g"
        ? "Pick your pack"
        : "Pick your plate"
      : beat === "pairings"
        ? cleanHeroName
        : `Sealing ${vessel.shortLabel}`;

  const finalCtaLabel =
    heroItem.isAvailable === false
      ? "Currently Unavailable"
      : orderingDisabled
        ? "Select Location to Order"
        : beat === "sealing"
          ? "Packing your box..."
          : "Add to cart";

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
        {/* Minimal video_1.mp4 Header: circular Back (<), centered title + branch, circular Bag */}
        <div
          className="lg:col-span-12 flex items-center justify-between px-4 pt-3 pb-2 flex-shrink-0"
          style={{ background: "var(--bg)" }}
        >
          <button
            type="button"
            disabled={beat === "sealing"}
            onClick={beat === "pairings" ? () => setBeat("pick_pack") : handleSafeClose}
            aria-label={beat === "pairings" ? "Back to pack size" : "Close plate composer"}
            className="inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border shadow-xs flex-shrink-0 transition-transform active:scale-95 disabled:opacity-40"
            style={{
              background: "var(--surface)",
              borderColor: "var(--border)",
              color: "var(--text)",
            }}
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          </button>

          <div className="min-w-0 text-center px-2">
            <h2 className="text-sm sm:text-base font-bold leading-tight truncate heading-tight">
              {headerTitle}
            </h2>
            {beat === "pick_pack" && (
              <p
                className="text-xs font-medium truncate mt-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                {merchantName || "Fresh Kitchen"}
              </p>
            )}
          </div>

          <button
            type="button"
            disabled={beat === "sealing"}
            onClick={() => {
              handleSafeClose();
              openCartDrawer();
            }}
            aria-label={`Open cart, ${cartItemCount} items`}
            className="relative inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border shadow-xs flex-shrink-0 transition-transform active:scale-95 disabled:opacity-40"
            style={{
              background: "var(--surface)",
              borderColor: "var(--border)",
              color: "var(--text)",
            }}
          >
            <ShoppingBag className="w-4 h-4" aria-hidden="true" />
            {cartItemCount > 0 && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white text-[11px] font-bold tabular-nums flex items-center justify-center"
              >
                {cartItemCount > 9 ? "9+" : cartItemCount}
              </span>
            )}
          </button>
        </div>

        {/* LEFT / TOP: Creamy Porcelain Studio Stage & Beat 4 Vessel Box */}
        <div
          className="relative lg:col-span-7 flex flex-col items-center justify-center px-4 py-3 sm:py-5 overflow-hidden flex-shrink-0 min-h-[260px] sm:min-h-[330px] lg:min-h-0 porcelain-stage"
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
            <div className="flex flex-col items-center w-full max-w-[310px] sm:max-w-[360px]">
              <div className="relative w-full aspect-square flex items-center justify-center">
                {/* Gear 2+ Left/Right Peeking Porcelain Plates (visible on mobile + desktop like video_1.mp4 00:05) */}
                {allowMotion && beat === "pick_pack" && prevPeekStep && (
                  <button
                    type="button"
                    onClick={() => handleSelectPackQty(prevPeekStep.qty)}
                    aria-label={`Select ${prevPeekStep.label}`}
                    className="flex absolute -left-12 sm:-left-20 w-20 h-20 sm:w-24 sm:h-24 rounded-full items-center justify-center opacity-55 hover:opacity-85 transition-opacity"
                  >
                    <Image
                      src="/studio/vessels/ceramic-plate.png"
                      alt=""
                      width={640}
                      height={639}
                      sizes="(max-width: 640px) 80px, 96px"
                      quality={imageQuality}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-contain drop-shadow-md"
                    />
                  </button>
                )}
                {allowMotion && beat === "pick_pack" && nextPeekStep && (
                  <button
                    type="button"
                    onClick={() => handleSelectPackQty(nextPeekStep.qty)}
                    aria-label={`Select ${nextPeekStep.label}`}
                    className="flex absolute -right-12 sm:-right-20 w-20 h-20 sm:w-24 sm:h-24 rounded-full items-center justify-center opacity-55 hover:opacity-85 transition-opacity"
                  >
                    <Image
                      src="/studio/vessels/ceramic-plate.png"
                      alt=""
                      width={640}
                      height={639}
                      sizes="(max-width: 640px) 80px, 96px"
                      quality={imageQuality}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-contain drop-shadow-md"
                    />
                  </button>
                )}

                {/* Real Studio Ceramic Porcelain Plate (nudges left when chilled drinks sit beside right rim) */}
                <div
                  key={allowMotion ? plateSlideTick : "static"}
                  className={`relative aspect-square rounded-full flex items-center justify-center transition-transform duration-500 ${
                    plateLayout.besidePlateSlots.length > 0
                      ? "w-[78%] sm:w-[80%] -translate-x-[7%]"
                      : "w-[88%]"
                  } ${plateSlideClass}`}
                >
                  {/* Real studio porcelain plate image with soft ceramic shadow */}
                  <Image
                    src="/studio/vessels/ceramic-plate.png"
                    alt=""
                    aria-hidden="true"
                    fill
                    priority
                    sizes="(max-width: 640px) 275px, 320px"
                    quality={imageQuality}
                    className="pointer-events-none select-none object-contain drop-shadow-[0_22px_36px_rgba(24,21,18,0.18)]"
                  />

                  {/* On-Plate Food Cutouts: non-clipped outer wrapper (Fix #1) + layered fan stack for qty >= 2 */}
                  {plateLayout.onPlateSlots.map((slot) => {
                    const slotItem = itemById.get(slot.itemId);
                    if (!slotItem) return null;
                    const slotQty =
                      slot.itemId === heroItem.id
                        ? heroQty
                        : selectedPairings[slot.itemId] ?? 1;
                    const isPairingMulti =
                      slot.itemId !== heroItem.id && slotQty >= 2;
                    const hasSlotPhoto = hasRenderableFoodImage(slotItem.imageUrl);
                    const basePct =
                      slot.itemId === heroItem.id &&
                      plateLayout.onPlateSlots.length === 1
                        ? 62
                        : 42;
                    return (
                      <div
                        key={slot.itemId}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 ${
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
                        {/* Subtle fanned stack layers for repeated pairings (exact video_1.mp4 00:12-00:13) */}
                        {isPairingMulti && (
                          <div
                            aria-hidden="true"
                            className={`absolute inset-0 ${
                              hasSlotPhoto
                                ? ""
                                : "rounded-full plate-medallion overflow-hidden"
                            } opacity-90`}
                            style={{
                              transform: "translate3d(-7px, -4px, 0) rotate(-8deg)",
                            }}
                          >
                            <SafeFoodImage
                              src={slotItem.imageUrl}
                              alt=""
                              sizes="180px"
                              fallbackVariant={fallbackVariantFor(slotItem)}
                              fallbackShape="circle"
                              className={
                                hasSlotPhoto
                                  ? "object-contain drop-shadow-[0_6px_12px_rgba(24,21,18,0.2)]"
                                  : "object-cover rounded-full"
                              }
                            />
                          </div>
                        )}
                        {isPairingMulti && slotQty >= 3 && (
                          <div
                            aria-hidden="true"
                            className={`absolute inset-0 ${
                              hasSlotPhoto
                                ? ""
                                : "rounded-full plate-medallion overflow-hidden"
                            } opacity-80`}
                            style={{
                              transform: "translate3d(-13px, -8px, 0) rotate(-14deg)",
                            }}
                          >
                            <SafeFoodImage
                              src={slotItem.imageUrl}
                              alt=""
                              sizes="180px"
                              fallbackVariant={fallbackVariantFor(slotItem)}
                              fallbackShape="circle"
                              className={
                                hasSlotPhoto
                                  ? "object-contain drop-shadow-[0_6px_12px_rgba(24,21,18,0.2)]"
                                  : "object-cover rounded-full"
                              }
                            />
                          </div>
                        )}

                        {/* Real food cutout floats directly on porcelain plate; fallback stays strictly circular */}
                        <div
                          className={`relative w-full h-full ${
                            hasSlotPhoto
                              ? ""
                              : "rounded-full plate-medallion overflow-hidden"
                          }`}
                        >
                          <SafeFoodImage
                            src={slotItem.imageUrl}
                            alt={slotItem.name}
                            sizes="180px"
                            priority={slot.itemId === heroItem.id}
                            fallbackVariant={fallbackVariantFor(slotItem)}
                            fallbackShape="circle"
                            className={
                              hasSlotPhoto
                                ? "object-contain drop-shadow-[0_10px_18px_rgba(24,21,18,0.24)]"
                                : "object-cover rounded-full"
                            }
                          />
                        </div>

                        {/* Unclipped outer ×N count badge (Fix #1) */}
                        {slotQty > 1 && (
                          <span
                            key={`${slot.itemId}-qty-${slotQty}`}
                            className={`absolute -top-1 -right-1 z-30 min-w-[24px] h-6 px-1.5 rounded-full text-[11px] font-bold tabular-nums bg-[#181512] dark:bg-[var(--primary-fill)] text-white border-2 border-white dark:border-[#1C1A22] shadow-md flex items-center justify-center ${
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

                {/* Chilled Drinks outside right rim (non-clipped badge + direct cutout float) */}
                {plateLayout.besidePlateSlots.map((slot) => {
                  const drinkItem = itemById.get(slot.itemId);
                  if (!drinkItem) return null;
                  const drinkQty = selectedPairings[slot.itemId] ?? 1;
                  const hasDrinkPhoto = hasRenderableFoodImage(drinkItem.imageUrl);
                  return (
                    <div
                      key={slot.itemId}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 ${
                        allowMotion ? "plate-medallion-enter" : ""
                      }`}
                      style={{
                        left: `${slot.xPct}%`,
                        top: `${slot.yPct}%`,
                        width: `${Math.round(slot.scale * 52)}%`,
                        aspectRatio: "1 / 1",
                        zIndex: slot.zIndex,
                      }}
                    >
                      <div
                        className={`relative w-full h-full ${
                          hasDrinkPhoto
                            ? ""
                            : "rounded-full plate-medallion overflow-hidden"
                        }`}
                      >
                        <SafeFoodImage
                          src={drinkItem.imageUrl}
                          alt={drinkItem.name}
                          sizes="110px"
                          fallbackVariant={fallbackVariantFor(drinkItem)}
                          fallbackShape="circle"
                          className={
                            hasDrinkPhoto
                              ? "object-contain drop-shadow-[0_10px_18px_rgba(24,21,18,0.22)]"
                              : "object-cover rounded-full"
                          }
                        />
                      </div>
                      {drinkQty > 1 && (
                        <span
                          key={`${slot.itemId}-qty-${drinkQty}`}
                          className={`absolute -top-1 -right-1 z-30 min-w-[22px] h-[22px] px-1 rounded-full text-[11px] font-bold tabular-nums bg-[#181512] dark:bg-[var(--primary-fill)] text-white border-2 border-white dark:border-[#1C1A22] shadow-md flex items-center justify-center ${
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
            </div>
          ) : (
            /* Beat 4–5: Exact-aspect Real Studio Cream-Gold Mithai / Open Kraft Box Seal, 3D Lid Fold & Launch Up */
            <div
              className={`relative w-full flex flex-col items-center justify-center py-2 ${
                boxLaunching && allowMotion ? "box-launch-up" : ""
              }`}
            >
              <div
                className={`relative mx-auto flex items-center justify-center ${
                  vessel.mode === "mithai_velvet_box"
                    ? "w-[144px] sm:w-[156px] aspect-[314/601]"
                    : "w-[158px] sm:w-[172px] aspect-[377/671]"
                }`}
              >
                {/* Tight-cropped edge-to-edge Open Kraft (377×671) or Mithai Box (314×601) */}
                <Image
                  src={
                    vessel.mode === "mithai_velvet_box"
                      ? "/studio/vessels/mithai-box-open.png"
                      : "/studio/vessels/kraft-box-open.png"
                  }
                  alt={vessel.title}
                  width={vessel.mode === "mithai_velvet_box" ? 314 : 377}
                  height={vessel.mode === "mithai_velvet_box" ? 601 : 671}
                  priority
                  sizes="(max-width: 640px) 158px, 172px"
                  quality={imageQuality}
                  className="w-full h-full object-fill drop-shadow-[0_18px_32px_rgba(24,21,18,0.22)]"
                />

                {/* Food cutouts settled neatly inside the open lower cavity — zero overhang */}
                <div className="absolute inset-x-[12%] bottom-[8%] top-[53%] flex items-center justify-center gap-1 flex-wrap">
                  {batchCartItems.slice(0, 4).map((item) => {
                    const hasItemPhoto = hasRenderableFoodImage(item.imageUrl);
                    return (
                      <div
                        key={item.itemId}
                        className={`relative w-10 h-10 sm:w-12 sm:h-12 transition-transform duration-500 ${
                          hasItemPhoto
                            ? ""
                            : "rounded-full overflow-hidden border-2 border-white/60"
                        }`}
                        style={{
                          transform: lidClosed ? "scale(0.84) translateY(8px)" : "scale(1)",
                        }}
                      >
                        <SafeFoodImage
                          src={item.imageUrl}
                          alt={item.name}
                          sizes="56px"
                          fallbackVariant={fallbackVariantFor(item)}
                          fallbackShape="circle"
                          className={
                            hasItemPhoto
                              ? "object-contain drop-shadow-md"
                              : "object-cover rounded-full"
                          }
                        />
                      </div>
                    );
                  })}
                </div>

                {/* Folding Branded Lid aligned strictly inside vessel walls — zero left/right overhang */}
                <div
                  className={`absolute inset-x-[5%] bottom-[3%] top-[50%] rounded-xl border flex flex-col items-center justify-center px-2.5 text-center shadow-xl box-lid-fold ${
                    lidClosed ? "box-lid-closed" : "box-lid-open"
                  }`}
                  style={{
                    background: vessel.lidBg,
                    borderColor: vessel.borderHex,
                    color: vessel.sealTextColor,
                  }}
                >
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#181512] text-white text-[11px] sm:text-xs font-bold tracking-tight shadow-md max-w-full">
                    <Package className="w-3 h-3 flex-shrink-0 opacity-85" aria-hidden="true" />
                    <span className="truncate">{vessel.lidBrandText}</span>
                  </span>
                  <span
                    className="mt-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border max-w-full truncate"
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
                className="mt-2 text-xs font-semibold flex items-center gap-1.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                {lidClosed ? "Sealed fresh for your bag" : "Packing your selections..."}
              </p>
            </div>
          )}
        </div>

        {/* RIGHT / BOTTOM: Floating Pure White Vertical Pedestal Card with clean margins (video_1.mp4 00:05) */}
        <div
          className={`lg:col-span-5 flex flex-col flex-1 min-h-0 mx-3 mb-3 lg:mx-0 lg:mb-0 rounded-[32px] lg:rounded-none shadow-[0_8px_32px_rgba(24,21,18,0.08)] lg:shadow-none lg:border-l overflow-hidden ${
            allowMotion ? "plate-pedestal-rise" : ""
          }`}
          style={{ borderColor: "var(--border)", background: "var(--surface)" }}
        >
          <div className="flex-1 overflow-y-auto px-5 pt-5 pb-3 space-y-4">
            {/* Centered Dish Title + Subtitle + Rolling Price (video_1.mp4 symmetry) */}
            <div className="text-center space-y-1">
              {beat === "pick_pack" && (
                <>
                  <h3 className="text-xl sm:text-2xl font-bold leading-snug heading-tight">
                    {cleanHeroName}
                  </h3>
                  {heroItem.description && (
                    <p
                      className="text-xs sm:text-sm line-clamp-1 max-w-xs mx-auto"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {heroItem.description}
                    </p>
                  )}
                </>
              )}

              <p className="text-3xl font-extrabold tabular-nums tracking-tight pt-0.5">
                <RollingNumber value={batchTotal} prefix="₹" />
              </p>

              {beat !== "pick_pack" && (
                <p
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {heroMeasureLabel}
                  {heroItem.description ? ` · ${heroItem.description}` : ""}
                </p>
              )}
            </div>

            {beat === "pick_pack" && (
              <div className="grid grid-cols-4 gap-2.5 pt-1">
                {packSteps.map((step) => {
                  const isSelected = step.qty === heroQty;
                  return (
                    <button
                      key={step.qty}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleSelectPackQty(step.qty)}
                      className="flex flex-col items-center gap-1.5 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] rounded-2xl transition-transform active:scale-95"
                    >
                      <span
                        className={`w-full aspect-square max-w-[68px] rounded-2xl flex flex-col items-center justify-center px-1 transition-all ${
                          isSelected
                            ? "border-2 border-[#181512] dark:border-white shadow-xs"
                            : "border border-transparent"
                        }`}
                        style={{
                          background: isSelected ? "var(--surface)" : "var(--bg)",
                          color: "var(--text)",
                        }}
                      >
                        <span className="text-xs sm:text-sm font-bold tabular-nums leading-tight">
                          {step.label}
                        </span>
                        <span
                          className="text-[11px] font-medium tabular-nums mt-0.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          ₹{step.totalPrice}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {beat === "pairings" && (
              <div className="space-y-3.5">
                {/* Exact video_1.mp4 Pill Tabs + right-side "Tap to add" / "N added" */}
                <div className="flex items-center justify-between gap-2">
                  <div
                    className="flex items-center gap-1.5 overflow-x-auto scrollbar-none"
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
                          className={`min-h-[44px] px-3.5 rounded-full text-xs font-semibold whitespace-nowrap flex-shrink-0 transition-colors ${
                            isActive
                              ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
                              : "hover:opacity-80"
                          }`}
                          style={
                            !isActive
                              ? {
                                  background: "var(--bg)",
                                  color: "var(--text-secondary)",
                                }
                              : undefined
                          }
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  <span
                    className="text-xs font-medium whitespace-nowrap flex-shrink-0 tabular-nums"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {extraCount > 0 ? `${extraCount} added` : "Tap to add"}
                  </span>
                </div>

                {/* Horizontal Circular Pairing Carousel (exact video_1.mp4 00:09.5-00:18.5) */}
                {!activeTab || activeTab.items.length === 0 ? (
                  <p
                    className="text-xs sm:text-sm py-5 text-center rounded-2xl border"
                    style={{
                      background: "var(--bg)",
                      borderColor: "var(--border)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    No extra items in this tab — tap Add to cart to seal your box.
                  </p>
                ) : (
                  <div className="flex items-start gap-3 overflow-x-auto pb-2 pt-1.5 scrollbar-none">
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
                          className="flex flex-col items-center gap-1 flex-shrink-0 w-[76px]"
                        >
                          <div className="relative">
                            <button
                              type="button"
                              disabled={atDistinctCap || pQty >= MAX_CART_ITEM_QTY}
                              onClick={() => handleIncrementPairing(item.id)}
                              aria-label={`Add ${item.name} to plate`}
                              className={`relative w-[68px] h-[68px] rounded-2xl p-1.5 flex items-center justify-center transition-transform active:scale-95 disabled:opacity-40 ${
                                pQty > 0
                                  ? "border-2 border-[#181512] dark:border-white"
                                  : "border border-transparent"
                              }`}
                              style={{ background: "var(--bg)" }}
                            >
                              <div className="relative w-full h-full flex items-center justify-center">
                                <SafeFoodImage
                                  src={item.imageUrl}
                                  alt={pCleanName}
                                  sizes="64px"
                                  fallbackVariant={fallbackVariantFor(item)}
                                  fallbackShape="circle"
                                  className={
                                    hasRenderableFoodImage(item.imageUrl)
                                      ? "object-contain drop-shadow-sm"
                                      : "object-cover rounded-full"
                                  }
                                />
                              </div>
                            </button>

                            {/* Unclipped top-right obsidian count badge (1, 2, 3) */}
                            {pQty > 0 && (
                              <span
                                aria-hidden="true"
                                className="absolute -top-1.5 -right-1.5 z-20 min-w-[22px] h-[22px] px-1 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white text-[11px] font-bold tabular-nums flex items-center justify-center shadow-sm"
                              >
                                {pQty}
                              </span>
                            )}
                          </div>

                          <span
                            className="text-xs font-semibold text-center leading-tight line-clamp-1 w-full"
                            style={{ color: "var(--text)" }}
                          >
                            {pCleanName}
                          </span>
                          <span
                            className="text-[11px] font-medium tabular-nums"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            ₹{item.ourPrice}
                          </span>

                          {pQty > 0 && (
                            <button
                              type="button"
                              onClick={() => handleDecrementPairing(item.id)}
                              aria-label={`Remove one ${item.name} from plate`}
                              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] px-2.5 rounded-full border text-xs font-semibold mt-0.5"
                              style={{
                                background: "var(--bg)",
                                borderColor: "var(--border)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              <Minus className="w-3.5 h-3.5 mr-0.5" aria-hidden="true" />
                              1
                            </button>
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
                className="rounded-2xl p-4 border space-y-1 text-center"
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

          {/* Sticky Bottom Action Bar — Exact video_1.mp4 Solid Obsidian Pill ("Add to cart  ₹Total") */}
          <div
            className="px-5 pt-2.5 pb-[max(16px,env(safe-area-inset-bottom))] space-y-1.5 flex-shrink-0"
            style={{ background: "var(--surface)" }}
          >
            {batchDirectSavings > 0 && (
              <p
                className="text-center text-xs font-semibold tabular-nums"
                style={{ color: "var(--accent)" }}
              >
                <RollingNumber value={batchDirectSavings} prefix="Direct savings ₹" />
              </p>
            )}

            {/* Single persistent CTA button across beats so useFocusTrap cached lastElement never breaks */}
            <button
              type="button"
              disabled={heroItem.isAvailable === false || beat === "sealing"}
              onClick={() => {
                if (beat === "pick_pack" && hasPairings) {
                  setBeat("pairings");
                } else {
                  handleSealAndAdd();
                }
              }}
              className="w-full min-h-[54px] px-6 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white font-semibold text-sm sm:text-base flex items-center justify-center gap-2.5 transition-transform active:scale-[0.98] disabled:opacity-50"
            >
              <span>
                {heroItem.isAvailable === false
                  ? "Currently Unavailable"
                  : beat === "pick_pack" && hasPairings
                    ? orderingDisabled
                      ? "Explore Pairings"
                      : "Add to cart"
                    : finalCtaLabel}
              </span>
              {!orderingDisabled && heroItem.isAvailable !== false && (
                <span className="text-white/90 tabular-nums font-medium">
                  <RollingNumber value={batchTotal} prefix="₹" />
                </span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
