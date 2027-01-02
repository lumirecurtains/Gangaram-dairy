"use client";

// ============================================================
// GEAR 1 ("light") INSTANT 0-MS QUICK-ADD SHEET
// Inline lightweight sheet rendered ONLY when activeAdaptiveTier === "light"
// (2G / 3G / Save-Data / <= 2GB RAM / prefers-reduced-motion / low battery).
// Zero lazy chunk download, zero backdrop-blur, zero heavy keyframes —
// keeps home cards 100% video_1.mp4 clean with ZERO "+" button clutter!
// ============================================================

import { useEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { useCart } from "@/lib/contexts";
import { MAX_CART_DISTINCT_ITEMS, MAX_CART_ITEM_QTY, type CartItem } from "@/lib/contexts/CartContext";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { VegIndicator } from "@/lib/components/menu/DishCardShell";
import {
  formatDisplayNameWithMeasure,
  getPackingModeMeta,
  resolveCartPackingMode,
  resolveItemMeasure,
  type PackingZone,
} from "@/lib/storefront/culinaryMetadata";
import {
  clearQuickAddDraft,
  formatPackMeasurementSummary,
  readQuickAddDraft,
  readStudioDraft,
  validateCompositionCartBounds,
  writeQuickAddDraft,
} from "@/lib/storefront/plateComposerHelpers";
import type { PlateSealConfirmPayload } from "@/lib/components/storefront/PlateStudioComposer";

export interface QuickAddSheetItem {
  id: string;
  name: string;
  description?: string;
  ourPrice: number;
  aggregatorPrice?: number | null;
  category?: string;
  imageUrl?: string;
  veg?: boolean;
  isAvailable?: boolean;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
}

export interface QuickAddSheetProps {
  item: QuickAddSheetItem;
  merchantId: string;
  merchantName: string;
  orderingDisabled?: boolean;
  onBlockedAdd?: () => void;
  onClose: () => void;
  onConfirmAdded: (payload: PlateSealConfirmPayload) => void;
}

export function QuickAddSheet({
  item,
  merchantId,
  merchantName,
  orderingDisabled = false,
  onBlockedAdd,
  onClose,
  onConfirmAdded,
}: QuickAddSheetProps) {
  const { addItems, merchantId: cartMerchantId, items: cartItems } = useCart();

  const initialQuickQty = useMemo(() => {
    const isAvail = item.isAvailable !== false;
    const quick = readQuickAddDraft({
      merchantId,
      itemId: item.id,
      isHeroAvailable: isAvail,
    });
    const studio = readStudioDraft({
      merchantId,
      itemId: item.id,
      isHeroAvailable: isAvail,
      allMenuItems: [item],
    });
    if (quick && studio && studio.updatedAtMs > quick.updatedAtMs) {
      return { qty: studio.heroQty, hadQuickDraft: true };
    }
    if (quick) return { qty: quick.selectedQty, hadQuickDraft: true };
    if (studio) return { qty: studio.heroQty, hadQuickDraft: false };

    return { qty: 1, hadQuickDraft: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasTouchedQuickDraftRef = useRef<boolean>(initialQuickQty.hadQuickDraft);
  const [selectedQty, setSelectedQty] = useState(initialQuickQty.qty);
  const [boundsAlertMessage, setBoundsAlertMessage] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, true);

  const measure = useMemo(
    () => resolveItemMeasure({ name: item.name, measureUnit: item.measureUnit }),
    [item.name, item.measureUnit]
  );

  const packSummary = useMemo(
    () => formatPackMeasurementSummary(measure, selectedQty),
    [measure, selectedQty]
  );

  const { cleanName } = useMemo(
    () => formatDisplayNameWithMeasure(item.name, measure, selectedQty),
    [item.name, measure, selectedQty]
  );

  const totalPrice = Math.round(item.ourPrice * selectedQty * 100) / 100;
  const directSavings =
    typeof item.aggregatorPrice === "number" && item.aggregatorPrice > item.ourPrice
      ? Math.round((item.aggregatorPrice - item.ourPrice) * selectedQty)
      : 0;

  const packingMode = useMemo(
    () =>
      resolveCartPackingMode([
        {
          name: item.name,
          category: item.category,
          packingZone: item.packingZone,
        },
      ]),
    [item.category, item.name, item.packingZone]
  );
  const packingMeta = useMemo(() => getPackingModeMeta(packingMode), [packingMode]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
        document.body.style.overflow = prevOverflow === "hidden" ? "" : prevOverflow;
      }
    };
  }, [onClose]);

  const hasKnownCartMerchant =
    typeof cartMerchantId === "string" && cartMerchantId.trim().length > 0;
  const isCrossBranchCart =
    Boolean(hasKnownCartMerchant) && cartItems.length > 0 && cartMerchantId !== merchantId;

  const compositionBounds = useMemo(
    () =>
      validateCompositionCartBounds({
        existingCartItems: Array.isArray(cartItems) ? cartItems : [],
        existingCartMerchantId: cartMerchantId,
        targetMerchantId: merchantId,
        compositionItems: [{ itemId: item.id, name: cleanName, qty: selectedQty }],
        maxItemQty: MAX_CART_ITEM_QTY,
        maxDistinctItems: MAX_CART_DISTINCT_ITEMS,
      }),
    [cartItems, cartMerchantId, cleanName, item.id, merchantId, selectedQty]
  );

  useEffect(() => {
    if (compositionBounds.ok) {
      setBoundsAlertMessage(null);
    } else {
      setBoundsAlertMessage(compositionBounds.message);
    }
  }, [compositionBounds]);

  useEffect(() => {
    if (!hasTouchedQuickDraftRef.current || item.isAvailable === false) return;
    writeQuickAddDraft({
      merchantId,
      itemId: item.id,
      selectedQty,
    });
  }, [item.id, item.isAvailable, merchantId, selectedQty]);

  const handleSelectQty = (nextRaw: number) => {
    const nextQty = Math.max(
      1,
      Math.min(MAX_CART_ITEM_QTY, Number.isFinite(nextRaw) ? Math.floor(nextRaw) : 1)
    );
    if (nextQty === selectedQty) return;
    hasTouchedQuickDraftRef.current = true;
    setSelectedQty(nextQty);
  };

  const handleConfirm = () => {
    if (item.isAvailable === false) return;
    if (orderingDisabled) {
      onClose();
      onBlockedAdd?.();
      return;
    }

    const preAddBounds = validateCompositionCartBounds({
      existingCartItems: Array.isArray(cartItems) ? cartItems : [],
      existingCartMerchantId: cartMerchantId,
      targetMerchantId: merchantId,
      compositionItems: [{ itemId: item.id, name: cleanName, qty: selectedQty }],
      maxItemQty: MAX_CART_ITEM_QTY,
      maxDistinctItems: MAX_CART_DISTINCT_ITEMS,
    });
    if (!preAddBounds.ok) {
      setBoundsAlertMessage(preAddBounds.message);
      return;
    }

    const cartEntry: CartItem = {
      itemId: item.id,
      name: item.name,
      ourPrice: item.ourPrice,
      aggregatorPrice:
        typeof item.aggregatorPrice === "number" ? item.aggregatorPrice : null,
      qty: selectedQty,
      imageUrl: item.imageUrl || "",
      veg: item.veg !== false,
      ...(item.category ? { category: item.category } : {}),
      ...(item.measureUnit !== undefined ? { measureUnit: item.measureUnit } : {}),
      ...(item.packingZone !== undefined ? { packingZone: item.packingZone } : {}),
    };

    hasTouchedQuickDraftRef.current = false;
    clearQuickAddDraft(merchantId, item.id);
    addItems([cartEntry], merchantId, merchantName, "single_item");

    if (!isCrossBranchCart) {
      onConfirmAdded({
        heroName: cleanName,
        extraCount: 0,
        modeLabel: packingMeta.shortLabel,
      });
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Quick add ${cleanName}`}
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 pb-[max(20px,env(safe-area-inset-bottom))] space-y-4 shadow-2xl border"
        style={{
          background: "var(--surface)",
          borderColor: "var(--border)",
          color: "var(--text)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start gap-3">
          <div
            className="relative w-16 h-16 rounded-2xl overflow-hidden flex-shrink-0 border"
            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
          >
            <SafeFoodImage
              src={item.imageUrl}
              alt={cleanName}
              sizes="64px"
              fallbackVariant={item.veg === false ? "non_veg" : "veg"}
              className="object-cover"
            />
          </div>

          <div className="flex-1 min-w-0 pt-0.5">
            <div className="flex items-center gap-1.5">
              <VegIndicator veg={item.veg !== false} />
              {item.category && (
                <span
                  className="text-xs font-medium truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {item.category}
                </span>
              )}
            </div>
            <h2 className="text-lg font-bold leading-snug mt-0.5 truncate">
              {cleanName}
            </h2>
            {item.description && (
              <p
                className="text-xs line-clamp-2 mt-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                {item.description}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick add"
            className="inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] -mt-1 -mr-1 rounded-full"
            style={{ color: "var(--text)" }}
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Honest Single Selling Unit + Independent Pack Quantity */}
        <div className="space-y-3">
          <div
            className="rounded-2xl px-3.5 py-2 border flex items-center justify-between gap-2"
            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
          >
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              {measure.kind === "count" ? "Standard serving" : "Selling unit"}
            </span>
            <span className="text-sm font-bold tabular-nums">
              {packSummary.unitDisplay}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div>
              <p
                className="text-xs font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-secondary)" }}
              >
                Pack quantity
              </p>
              <p className="text-xs font-semibold tabular-nums mt-0.5">
                {packSummary.equationLabel}
              </p>
            </div>
            <div
              className="inline-flex items-center gap-1 rounded-full border p-0.5"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <button
                type="button"
                disabled={selectedQty <= 1}
                onClick={() => handleSelectQty(selectedQty - 1)}
                aria-label="Decrease pack quantity"
                className="inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-[var(--surface)] border border-[var(--border)] disabled:opacity-40"
              >
                <Minus className="w-4 h-4" aria-hidden="true" />
              </button>
              <span className="min-w-[32px] text-center text-sm font-bold tabular-nums">
                {selectedQty}
              </span>
              <button
                type="button"
                disabled={selectedQty >= MAX_CART_ITEM_QTY}
                onClick={() => handleSelectQty(selectedQty + 1)}
                aria-label="Increase pack quantity"
                className="inline-flex items-center justify-center w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white disabled:opacity-40"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {[1, 2, 3, 4].map((packCount) => {
              const selected = packCount === selectedQty;
              const packLabel = packCount === 1 ? "1 pack" : `${packCount} packs`;
              const stepPrice = Math.round(item.ourPrice * packCount * 100) / 100;
              return (
                <button
                  key={packCount}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleSelectQty(packCount)}
                  className={`min-h-[48px] px-2 py-2 rounded-2xl border flex flex-col items-center justify-center ${
                    selected
                      ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white border-[#181512] dark:border-[var(--primary-fill)]"
                      : ""
                  }`}
                  style={
                    !selected
                      ? {
                          background: "var(--bg)",
                          borderColor: "var(--border)",
                          color: "var(--text)",
                        }
                      : undefined
                  }
                >
                  <span className="text-xs font-bold tabular-nums leading-tight">
                    {packLabel}
                  </span>
                  <span
                    className={`text-[11px] tabular-nums ${
                      selected ? "text-white/85" : ""
                    }`}
                    style={!selected ? { color: "var(--text-secondary)" } : undefined}
                  >
                    ₹{stepPrice}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-center text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
            ₹{item.ourPrice} per pack × {selectedQty} = ₹{totalPrice}
          </p>
        </div>

        {boundsAlertMessage && (
          <div
            role="alert"
            className="rounded-2xl px-3.5 py-2 text-xs font-semibold border"
            style={{
              background: "var(--error-light)",
              borderColor: "var(--error)",
              color: "var(--error)",
            }}
          >
            {boundsAlertMessage}
          </div>
        )}

        {directSavings > 0 && (
          <p
            className="text-center text-xs font-semibold tabular-nums"
            style={{ color: "var(--accent)" }}
          >
            Direct savings ₹{directSavings}
          </p>
        )}

        {/* Solid Obsidian Pill CTA */}
        <button
          type="button"
          disabled={
            item.isAvailable === false || (!orderingDisabled && !compositionBounds.ok)
          }
          onClick={handleConfirm}
          className="w-full min-h-[52px] px-5 rounded-full bg-[#181512] dark:bg-[var(--primary-fill)] text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-45"
        >
          <span>
            {item.isAvailable === false
              ? "Currently Unavailable"
              : orderingDisabled
                ? "Select Location to Order"
                : "Add to cart"}
          </span>
          {!orderingDisabled && item.isAvailable !== false && (
            <span className="text-white/90 tabular-nums">₹{totalPrice}</span>
          )}
        </button>
      </div>
    </div>
  );
}
