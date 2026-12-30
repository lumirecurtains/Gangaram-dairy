"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { Compass, Plus, Sparkles, X } from "lucide-react";
import { useCart } from "@/lib/contexts";
import { useAdaptiveTierControl } from "@/lib/hooks/useAdaptiveTier";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import {
  rankMenuByCompass,
  type PackingZone,
  type TasteProfile,
} from "@/lib/storefront/culinaryMetadata";
import type { PlateComposerItem } from "@/lib/components/storefront/PlateStudioComposer";

export interface TasteCompassSheetProps {
  menuItems: ReadonlyArray<PlateComposerItem & { tasteProfile?: TasteProfile | null }>;
  merchantId: string;
  merchantName: string;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
  onInspectItem: (item: PlateComposerItem) => void;
  onClose: () => void;
}

const COMPASS_QUADRANTS: ReadonlyArray<{
  id: string;
  label: string;
  subtitle: string;
  target: TasteProfile;
}> = [
  {
    id: "sweet_light",
    label: "Sweet & Light",
    subtitle: "Drinks & delicate bites",
    target: { sweetSpicy: 18, lightFeast: 25 },
  },
  {
    id: "sweet_feast",
    label: "Sweet Gift Box",
    subtitle: "Rich mithai assortments",
    target: { sweetSpicy: 16, lightFeast: 80 },
  },
  {
    id: "spicy_snack",
    label: "Spicy Snack",
    subtitle: "Crisp & chatpata cravings",
    target: { sweetSpicy: 82, lightFeast: 28 },
  },
  {
    id: "hearty_feast",
    label: "Hearty Feast",
    subtitle: "Filling meals & mains",
    target: { sweetSpicy: 76, lightFeast: 82 },
  },
];

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function TasteCompassSheet({
  menuItems,
  merchantId,
  merchantName,
  orderingDisabled = false,
  onBlockedAdd,
  onInspectItem,
  onClose,
}: TasteCompassSheetProps) {
  const { addItem } = useCart();
  const { tier, reducedMotion } = useAdaptiveTierControl();
  const dialogRef = useRef<HTMLDivElement>(null);
  const padRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [target, setTarget] = useState<TasteProfile>({
    sweetSpicy: 28,
    lightFeast: 42,
  });

  const allowMotion = tier !== "light" && !reducedMotion;

  useFocusTrap(dialogRef, true);

  useEffect(() => {
    const prevOverflow =
      typeof document !== "undefined" ? document.body.style.overflow : "";
    if (typeof document !== "undefined") {
      document.body.style.overflow = "hidden";
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (
        typeof document !== "undefined" &&
        !document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        document.body.style.overflow = prevOverflow === "hidden" ? "" : prevOverflow;
      }
    };
  }, [onClose]);

  const rankedItems = useMemo(
    () => rankMenuByCompass(menuItems, target, 4),
    [menuItems, target]
  );

  const updateFromPointer = useCallback((clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = clampPercent(((clientX - rect.left) / rect.width) * 100);
    const yPct = clampPercent(((rect.bottom - clientY) / rect.height) * 100);
    setTarget({ sweetSpicy: xPct, lightFeast: yPct });
  }, []);

  const handlePadPointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      setDragging(true);
      updateFromPointer(e.clientX, e.clientY);
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic events
      }
    },
    [updateFromPointer]
  );

  const handlePadPointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!dragging) return;
      updateFromPointer(e.clientX, e.clientY);
    },
    [dragging, updateFromPointer]
  );

  const handlePadPointerUp = useCallback(() => {
    setDragging(false);
  }, []);

  const handleQuickAdd = useCallback(
    (item: PlateComposerItem) => {
      if (item.isAvailable === false) return;
      if (orderingDisabled) {
        onClose();
        onBlockedAdd?.();
        return;
      }
      const safeBaseCost =
        typeof item.baseCost === "number" && Number.isFinite(item.baseCost)
          ? item.baseCost
          : 0;
      const safeHotelProfit =
        typeof item.hotelProfit === "number" && Number.isFinite(item.hotelProfit)
          ? item.hotelProfit
          : 0;
      addItem(
        {
          itemId: item.id,
          name: item.name,
          ourPrice: item.ourPrice,
          aggregatorPrice: item.aggregatorPrice ?? null,
          baseCost: safeBaseCost,
          hotelProfit: safeHotelProfit,
          qty: 1,
          imageUrl: item.imageUrl ?? "",
          veg: item.veg ?? true,
          ...(item.category ? { category: item.category } : {}),
          ...(item.measureUnit !== undefined
            ? { measureUnit: item.measureUnit }
            : {}),
          ...(item.packingZone !== undefined
            ? { packingZone: item.packingZone as PackingZone | null }
            : {}),
        },
        merchantId,
        merchantName
      );
    },
    [addItem, merchantId, merchantName, onBlockedAdd, onClose, orderingDisabled]
  );

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4 bg-black/55 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Living Taste Compass"
        className="w-full max-h-[92dvh] sm:max-w-2xl rounded-t-3xl sm:rounded-3xl overflow-hidden flex flex-col border shadow-2xl"
        style={{
          background: "var(--surface)",
          borderColor: "var(--border)",
          color: "var(--text)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-2 px-5 py-3.5 border-b flex-shrink-0"
          style={{ borderColor: "var(--border)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Compass
              className="w-5 h-5 flex-shrink-0"
              style={{ color: "var(--brass-text)" }}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold leading-tight heading-tight">
                Living Taste Compass
              </h2>
              <p
                className="text-xs truncate"
                style={{ color: "var(--text-secondary)" }}
              >
                Slide or pick a mood to discover matching dishes instantly
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Taste Compass"
            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -mr-2 rounded-xl hover:opacity-80"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 pb-[max(16px,env(safe-area-inset-bottom))] space-y-4">
          {/* 4 Keyboard-Accessible Quadrant Presets */}
          <div className="grid grid-cols-2 gap-2">
            {COMPASS_QUADRANTS.map((q) => {
              const isNear =
                Math.abs(target.sweetSpicy - q.target.sweetSpicy) <= 10 &&
                Math.abs(target.lightFeast - q.target.lightFeast) <= 10;
              return (
                <button
                  key={q.id}
                  type="button"
                  aria-pressed={isNear}
                  onClick={() => setTarget(q.target)}
                  className="min-h-[48px] px-3 py-2 rounded-2xl border text-left transition-colors"
                  style={
                    isNear
                      ? {
                          background: "var(--brass-rail)",
                          borderColor: "var(--brass-text)",
                          color: "var(--brass-text)",
                        }
                      : {
                          background: "var(--bg)",
                          borderColor: "var(--border)",
                          color: "var(--text)",
                        }
                  }
                >
                  <span className="block text-xs sm:text-sm font-bold leading-tight">
                    {q.label}
                  </span>
                  <span
                    className="block text-[11px] leading-tight mt-0.5"
                    style={{
                      color: isNear ? "var(--brass-text)" : "var(--text-secondary)",
                    }}
                  >
                    {q.subtitle}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Visual 2D Pointer Pad (aria-hidden; accessible twin range sliders below) */}
          <div
            ref={padRef}
            aria-hidden="true"
            onPointerDown={handlePadPointerDown}
            onPointerMove={handlePadPointerMove}
            onPointerUp={handlePadPointerUp}
            onPointerCancel={handlePadPointerUp}
            className="relative h-36 sm:h-44 rounded-2xl border overflow-hidden cursor-crosshair select-none porcelain-stage"
            style={{
              touchAction: "none",
              borderColor: "var(--brass-border)",
            }}
          >
            {/* Crosshair hairlines */}
            <div
              className="absolute inset-x-0 top-1/2 h-px opacity-30"
              style={{ background: "var(--brass-text)" }}
            />
            <div
              className="absolute inset-y-0 left-1/2 w-px opacity-30"
              style={{ background: "var(--brass-text)" }}
            />

            {/* Axis Labels */}
            <span
              className="absolute top-2 left-1/2 -translate-x-1/2 text-[11px] font-semibold"
              style={{ color: "var(--brass-text)" }}
            >
              Feast
            </span>
            <span
              className="absolute bottom-2 left-1/2 -translate-x-1/2 text-[11px] font-semibold"
              style={{ color: "var(--brass-text)" }}
            >
              Light
            </span>
            <span
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold"
              style={{ color: "var(--brass-text)" }}
            >
              Sweet
            </span>
            <span
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold"
              style={{ color: "var(--brass-text)" }}
            >
              Spicy
            </span>

            {/* Draggable Orb */}
            <div
              className={`absolute w-9 h-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-lg flex items-center justify-center ${
                allowMotion && !dragging
                  ? "transition-[left,top] duration-150 ease-out"
                  : ""
              }`}
              style={{
                left: `${target.sweetSpicy}%`,
                top: `${100 - target.lightFeast}%`,
                background: "var(--primary-fill)",
                borderColor: "#FFFFFF",
              }}
            >
              <Sparkles className="w-4 h-4 text-white" />
            </div>
          </div>

          {/* Two Real Accessible Range Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1.5">
              <span className="flex items-center justify-between text-xs font-semibold">
                <span>Sweet to Spicy balance</span>
                <span className="tabular-nums" style={{ color: "var(--brass-text)" }}>
                  {target.sweetSpicy}%
                </span>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={target.sweetSpicy}
                onChange={(e) =>
                  setTarget((prev) => ({
                    ...prev,
                    sweetSpicy: clampPercent(Number(e.target.value)),
                  }))
                }
                className="w-full min-h-[44px] accent-[#BC340E] cursor-pointer"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="flex items-center justify-between text-xs font-semibold">
                <span>Light snack to Full feast</span>
                <span className="tabular-nums" style={{ color: "var(--brass-text)" }}>
                  {target.lightFeast}%
                </span>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={target.lightFeast}
                onChange={(e) =>
                  setTarget((prev) => ({
                    ...prev,
                    lightFeast: clampPercent(Number(e.target.value)),
                  }))
                }
                className="w-full min-h-[44px] accent-[#BC340E] cursor-pointer"
              />
            </label>
          </div>

          {/* Top 4 Circular Frosted-Glass Medallion Matches */}
          <div className="space-y-2">
            <h3
              className="text-xs font-semibold uppercase tracking-wide"
              style={{ color: "var(--text-secondary)" }}
            >
              Closest matches
            </h3>
            {rankedItems.length === 0 ? (
              <p
                className="text-sm text-center py-6 rounded-2xl border"
                style={{
                  background: "var(--bg)",
                  borderColor: "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                No available dishes match right now.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {rankedItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center gap-3 p-2.5 rounded-2xl border"
                    style={{
                      background: "var(--bg)",
                      borderColor: "var(--border)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onInspectItem(item);
                      }}
                      aria-label={`View plate for ${item.name}`}
                      className="relative w-14 h-14 rounded-full overflow-hidden flex-shrink-0 plate-medallion"
                    >
                      <SafeFoodImage
                        src={item.imageUrl}
                        alt={item.name}
                        sizes="56px"
                        fallbackVariant={
                          item.veg === true
                            ? "veg"
                            : item.veg === false
                              ? "non_veg"
                              : "neutral"
                        }
                        className="object-cover rounded-full"
                      />
                    </button>

                    <div className="flex-1 min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onInspectItem(item);
                        }}
                        className="text-left block w-full min-h-[44px]"
                      >
                        <span className="block text-sm font-semibold truncate">
                          {item.name}
                        </span>
                        <span
                          className="block text-xs font-medium tabular-nums"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          ₹{item.ourPrice} · View Plate
                        </span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleQuickAdd(item)}
                      aria-label={
                        orderingDisabled
                          ? `Select delivery location to add ${item.name}`
                          : `Add ${item.name} to cart`
                      }
                      className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-xl text-white flex-shrink-0"
                      style={{ background: "var(--primary-fill)" }}
                    >
                      <Plus className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
