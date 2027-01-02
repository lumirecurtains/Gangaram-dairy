// ============================================================
// /together — Couples & Friends Pure Client Helpers (Batch 1)
// Zero recurring cost, zero paid APIs, zero fabricated menu items.
// ============================================================

import { MAX_ORDER_NOTES_LENGTH } from "@/lib/kitchen/chefOwnership";
import type {
  LocationResolutionStatus,
  ResolvedBranchDTO,
} from "@/lib/location/types";

export interface TogetherStorefrontCandidate {
  merchantId: string;
  name: string;
  isOnline: boolean;
}

export type TogetherOrderingIneligibilityReason =
  | "LOCATION_UNSET"
  | "LOCATION_RESOLVING"
  | "UNSERVICEABLE"
  | "BRANCH_OFFLINE"
  | "LOCATION_ERROR"
  | "NO_STOREFRONT"
  | "BRANCH_MISMATCH"
  | "STOREFRONT_OFFLINE";

export type TogetherOrderingEligibility =
  | { allowed: true; reason: null; message: null }
  | {
      allowed: false;
      reason: TogetherOrderingIneligibilityReason;
      message: string;
    };

/**
 * Pure serviceability & branch-match guard for /together add-to-cart actions.
 * Permits ordering ONLY when locationStatus === "serviceable", resolvedBranch is present,
 * selectedStorefront matches resolvedBranch.merchantId, and selectedStorefront.isOnline === true.
 */
export function evaluateTogetherOrderingEligibility(params: {
  locationStatus: LocationResolutionStatus;
  resolvedBranch: Pick<ResolvedBranchDTO, "merchantId" | "branchName" | "isOnline"> | null;
  selectedStorefront: TogetherStorefrontCandidate | null;
}): TogetherOrderingEligibility {
  const { locationStatus, resolvedBranch, selectedStorefront } = params;

  if (locationStatus === "unset") {
    return {
      allowed: false,
      reason: "LOCATION_UNSET",
      message: "Set your delivery location first to add items from your local branch.",
    };
  }

  if (locationStatus === "resolving") {
    return {
      allowed: false,
      reason: "LOCATION_RESOLVING",
      message: "Checking delivery availability for your location — please wait a moment.",
    };
  }

  if (locationStatus === "unserviceable") {
    return {
      allowed: false,
      reason: "UNSERVICEABLE",
      message: "We don't deliver to your selected location yet. Choose another location to order.",
    };
  }

  if (locationStatus === "branch_offline") {
    return {
      allowed: false,
      reason: "BRANCH_OFFLINE",
      message: resolvedBranch
        ? `${resolvedBranch.branchName} is currently offline. Change location or try again later.`
        : "Your local branch is currently offline. Change location or try again later.",
    };
  }

  if (locationStatus === "error") {
    return {
      allowed: false,
      reason: "LOCATION_ERROR",
      message: "Could not verify your delivery location. Please retry or select a location.",
    };
  }

  if (!resolvedBranch) {
    return {
      allowed: false,
      reason: "LOCATION_UNSET",
      message: "Set a serviceable delivery location before adding items to cart.",
    };
  }

  if (!selectedStorefront) {
    return {
      allowed: false,
      reason: "NO_STOREFRONT",
      message: "Select your local live restaurant before adding items to cart.",
    };
  }

  if (selectedStorefront.merchantId !== resolvedBranch.merchantId) {
    return {
      allowed: false,
      reason: "BRANCH_MISMATCH",
      message: `Your delivery location is served by ${resolvedBranch.branchName}. Select that branch or change your delivery location to order.`,
    };
  }

  if (selectedStorefront.isOnline !== true) {
    return {
      allowed: false,
      reason: "STOREFRONT_OFFLINE",
      message: `${selectedStorefront.name} is currently offline and not accepting orders.`,
    };
  }

  return { allowed: true, reason: null, message: null };
}

export interface TogetherMenuItem {
  id: string;
  name: string;
  description?: string;
  ourPrice: number;
  /** @deprecated Temporary SPG-2A compatibility for excluded SPG-2B callers; removed in SPG-2B. */
  baseCost?: number;
  /** @deprecated Temporary SPG-2A compatibility for excluded SPG-2B callers; removed in SPG-2B. */
  hotelProfit?: number;
  aggregatorPrice?: number | null;
  isAvailable: boolean;
  category: string;
  imageUrl?: string;
  veg?: boolean;
  sortOrder?: number;
}

export type CravingKey =
  | "spicy"
  | "sweet"
  | "veg"
  | "non_veg"
  | "comfort"
  | "starters"
  | "biryani_rice"
  | "budget";

export interface CravingOption {
  key: CravingKey;
  label: string;
  emoji: string;
}

export const CRAVING_OPTIONS: CravingOption[] = [
  { key: "spicy", label: "Spicy & Bold", emoji: "🌶️" },
  { key: "sweet", label: "Sweet & Dessert", emoji: "🍨" },
  { key: "veg", label: "Pure Veg", emoji: "🥗" },
  { key: "non_veg", label: "Non-Veg Feast", emoji: "🍗" },
  { key: "comfort", label: "Comfort Main", emoji: "🍛" },
  { key: "starters", label: "Crispy Starters", emoji: "🍟" },
  { key: "biryani_rice", label: "Biryani & Rice", emoji: "🍚" },
  { key: "budget", label: "Pocket Friendly (≤₹199)", emoji: "💸" },
];

export const BUDGET_DATE_BOX_PRICES = [299, 499] as const;

export const DATE_BOX_PRESETS = [
  {
    price: 299,
    name: "Date Box ₹299 (Combo for Two)",
    category: "Date Boxes",
    description: "Curated budget meal combo for two — customize included dishes in description.",
    ourPrice: 299,
    baseCost: 160,
    veg: true,
  },
  {
    price: 499,
    name: "Date Box ₹499 (Feast for Two)",
    category: "Date Boxes",
    description: "Full feast combo for two with starter, main, breads & dessert.",
    ourPrice: 499,
    baseCost: 270,
    veg: true,
  },
] as const;

export const DISCREET_MODE_NOTE =
  "Please pack discreetly in plain packaging if available.";

function normalizeText(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

/**
 * Matches a craving preference strictly against real, currently available menu items.
 * Never fabricates items or prices.
 */
export function filterItemsByCraving(
  menuItems: ReadonlyArray<TogetherMenuItem>,
  craving: CravingKey
): TogetherMenuItem[] {
  const available = menuItems.filter(
    (item) => item.isAvailable === true && Number.isFinite(item.ourPrice) && item.ourPrice > 0
  );

  const matched = available.filter((item) => {
    const haystack = `${normalizeText(item.name)} ${normalizeText(item.category)} ${normalizeText(item.description)}`;
    switch (craving) {
      case "veg":
        return item.veg === true;
      case "non_veg":
        return item.veg === false;
      case "budget":
        return item.ourPrice <= 199;
      case "sweet":
        return /sweet|dessert|gulab|rasgulla|kheer|ice|cake|halwa|ladoo|jalebi|rabri|barfi|mithai|shake|lassi/.test(
          haystack
        );
      case "spicy":
        return /spicy|tikka|chilli|chili|masala|tandoor|kadai|kadhai|peri|pepper|manchurian|schezwan|vindaloo|65/.test(
          haystack
        );
      case "starters":
        return /starter|snack|chaat|roll|tikka|fry|pakora|kebab|kabab|momos|fries|manchurian|samosa/.test(
          haystack
        );
      case "biryani_rice":
        return /biryani|pulao|rice|fried rice|khichdi/.test(haystack);
      case "comfort":
        return /main|curry|dal|paneer|thali|combo|butter|makhani|roti|naan|paratha|dosa|noodle/.test(
          haystack
        );
      default:
        return true;
    }
  });

  return matched.sort((a, b) => a.ourPrice - b.ourPrice);
}

/**
 * Builds an Opposite-Craving recommendation pair strictly from real available merchant items.
 * Prefers two distinct items when available.
 */
export function buildOppositeCravingPair(
  menuItems: ReadonlyArray<TogetherMenuItem>,
  personACraving: CravingKey,
  personBCraving: CravingKey
): {
  personAOptions: TogetherMenuItem[];
  personBOptions: TogetherMenuItem[];
  suggestedPair: [TogetherMenuItem, TogetherMenuItem] | null;
} {
  const personAOptions = filterItemsByCraving(menuItems, personACraving);
  const personBOptions = filterItemsByCraving(menuItems, personBCraving);

  let suggestedPair: [TogetherMenuItem, TogetherMenuItem] | null = null;
  if (personAOptions.length > 0 && personBOptions.length > 0) {
    const pickA = personAOptions[0];
    const distinctB = personBOptions.find((item) => item.id !== pickA.id) ?? personBOptions[0];
    suggestedPair = [pickA, distinctB];
  }

  return {
    personAOptions: personAOptions.slice(0, 6),
    personBOptions: personBOptions.slice(0, 6),
    suggestedPair,
  };
}

export interface CravingPairSummary {
  isSharedSingleMatch: boolean;
  label: string;
  headline: string;
  subtitle: string | null;
  buttonLabel: string;
  totalPrice: number;
}

/**
 * Formats the Opposite-Craving Builder recommendation banner and button text.
 * Collapses overlapping matches (a.id === b.id) into a single shared-match dish.
 */
export function formatCravingPairSummary(
  pair: readonly [TogetherMenuItem, TogetherMenuItem]
): CravingPairSummary {
  const [a, b] = pair;
  if (a.id === b.id) {
    return {
      isSharedSingleMatch: true,
      label: "Shared Craving Match",
      headline: `Shared Match: ${a.name} (₹${a.ourPrice})`,
      subtitle: "Both cravings matched this dish",
      buttonLabel: `Add Dish · ₹${a.ourPrice}`,
      totalPrice: a.ourPrice,
    };
  }

  const totalPrice = a.ourPrice + b.ourPrice;
  return {
    isSharedSingleMatch: false,
    label: "Suggested Duo Match",
    headline: `${a.name} (₹${a.ourPrice}) + ${b.name} (₹${b.ourPrice})`,
    subtitle: null,
    buttonLabel: `Add Pair · ₹${totalPrice}`,
    totalPrice,
  };
}

/**
 * Aggregates per-guest room picks by itemId before live menu revalidation.
 */
export function aggregateRoomItemsForRevalidation(
  roomItems: ReadonlyArray<{ itemId: string; name: string; ourPrice: number; qty: number }>
): PastOrderItemLike[] {
  const byId = new Map<string, PastOrderItemLike>();
  for (const item of roomItems) {
    const id = typeof item.itemId === "string" ? item.itemId.trim() : "";
    if (!id) continue;
    const qty = Math.max(1, Math.floor(Number(item.qty) || 1));
    const existing = byId.get(id);
    if (existing) {
      existing.qty += qty;
    } else {
      byId.set(id, {
        itemId: id,
        name: item.name,
        ourPrice: item.ourPrice,
        qty,
      });
    }
  }
  return Array.from(byId.values());
}

/**
 * Finds real merchant-provisioned ₹299 / ₹499 Budget Date Box combo MenuItems.
 * Strictly returns only real available MenuItems stored in merchants/{merchantId}/menus.
 */
export function findBudgetDateBoxes(
  menuItems: ReadonlyArray<TogetherMenuItem>
): TogetherMenuItem[] {
  return menuItems
    .filter((item) => {
      if (item.isAvailable !== true) return false;
      const isTargetPrice = item.ourPrice === 299 || item.ourPrice === 499;
      if (!isTargetPrice) return false;
      const text = `${normalizeText(item.name)} ${normalizeText(item.category)} ${normalizeText(item.description)}`;
      return /date|box|combo|couple|together|for two|duo|meal/.test(text);
    })
    .sort((a, b) => a.ourPrice - b.ourPrice || a.name.localeCompare(b.name));
}

export const WHEEL_SLICE_COLORS = [
  "#BC340E",
  "#BE185D",
  "#6D28D9",
  "#0369A1",
  "#047857",
  "#9A4407",
  "#B91C1C",
  "#0F766E",
] as const;

export const MAX_WHEEL_LABEL_LENGTH = 14;

export interface WheelSliceGeometry {
  index: number;
  fullLabel: string;
  label: string;
  fill: string;
  textColor: "#FFFFFF";
  startAngleDeg: number;
  endAngleDeg: number;
  midAngleDeg: number;
  pathD: string;
  textX: number;
  textY: number;
  textRotationDeg: number;
}

function truncateWheelLabel(raw: string, maxLen = MAX_WHEEL_LABEL_LENGTH): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Pure SVG geometry builder for the Spin-the-Wheel picker (TWP-006).
 * - Targets `viewBox="0 0 240 240"` (center 120,120; radius 114).
 * - Slice 0 starts cleanly at 12 o'clock (0 deg) and sweeps clockwise, matching
 *   the wheel rotation math (`360 - picked.index * sliceDeg - sliceDeg / 2`).
 * - Handles 1..8 slices safely: 1 slice uses two 180-degree arcs (never a degenerate 360-degree arc).
 */
export function buildWheelSliceGeometry(
  labels: ReadonlyArray<string>,
  options?: { center?: number; radius?: number; labelRadius?: number }
): WheelSliceGeometry[] {
  const capped = labels.slice(0, 8);
  const count = capped.length;
  if (count === 0) return [];

  const cx = options?.center ?? 120;
  const cy = options?.center ?? 120;
  const r = options?.radius ?? 114;
  const labelRadius = options?.labelRadius ?? 74;

  if (count === 1) {
    const fullLabel = String(capped[0] ?? "");
    const topY = (cy - r).toFixed(2);
    const botY = (cy + r).toFixed(2);
    const cxStr = cx.toFixed(2);
    const rStr = r.toFixed(2);
    return [
      {
        index: 0,
        fullLabel,
        label: truncateWheelLabel(fullLabel),
        fill: WHEEL_SLICE_COLORS[0],
        textColor: "#FFFFFF",
        startAngleDeg: 0,
        endAngleDeg: 360,
        midAngleDeg: 0,
        pathD: `M ${cxStr} ${topY} A ${rStr} ${rStr} 0 1 1 ${cxStr} ${botY} A ${rStr} ${rStr} 0 1 1 ${cxStr} ${topY} Z`,
        textX: cx,
        textY: Number((cy - labelRadius * 0.78).toFixed(2)),
        textRotationDeg: 0,
      },
    ];
  }

  const sliceDeg = 360 / count;
  const toPoint = (angleDeg: number, radDist: number) => {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return {
      x: Number((cx + radDist * Math.cos(rad)).toFixed(2)),
      y: Number((cy + radDist * Math.sin(rad)).toFixed(2)),
    };
  };

  return capped.map((rawLabel, index) => {
    const fullLabel = String(rawLabel ?? "");
    const startAngleDeg = index * sliceDeg;
    const endAngleDeg = (index + 1) * sliceDeg;
    const midAngleDeg = startAngleDeg + sliceDeg / 2;
    const p1 = toPoint(startAngleDeg, r);
    const p2 = toPoint(endAngleDeg, r);
    const largeArcFlag = sliceDeg > 180 ? 1 : 0;
    const pathD = `M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${largeArcFlag} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} Z`;

    const textPt = toPoint(midAngleDeg, labelRadius);
    const textRotationDeg = Number(
      (midAngleDeg > 180 ? midAngleDeg + 90 : midAngleDeg - 90).toFixed(2)
    );

    return {
      index,
      fullLabel,
      label: truncateWheelLabel(fullLabel),
      fill: WHEEL_SLICE_COLORS[index % WHEEL_SLICE_COLORS.length],
      textColor: "#FFFFFF",
      startAngleDeg,
      endAngleDeg,
      midAngleDeg,
      pathD,
      textX: textPt.x,
      textY: textPt.y,
      textRotationDeg,
    };
  });
}

/**
 * Pure client-side wheel outcome picker (no API calls, no Firestore writes).
 */
export function pickWheelOption<T>(
  options: ReadonlyArray<T>,
  randomUnit: number = Math.random()
): { index: number; item: T } | null {
  if (options.length === 0) return null;
  const clamped = Number.isFinite(randomUnit)
    ? Math.min(0.999999, Math.max(0, randomUnit))
    : 0;
  const index = Math.floor(clamped * options.length);
  return { index, item: options[index] };
}

export interface PastOrderItemLike {
  itemId: string;
  name: string;
  qty: number;
  ourPrice: number;
}

export interface RevalidatedCartItem {
  itemId: string;
  name: string;
  ourPrice: number;
  aggregatorPrice: number | null;
  qty: number;
  imageUrl?: string;
}

export interface ReplayRevalidationResult {
  validItems: RevalidatedCartItem[];
  removedItems: Array<{ itemId: string; name: string; reason: string }>;
  priceChanges: Array<{ itemId: string; name: string; oldPrice: number; newPrice: number }>;
}

/**
 * Revalidates every item from a past order against live merchant menu data.
 * - Drops items that no longer exist or have isAvailable !== true.
 * - Replaces stale historical prices with current live ourPrice (never reuses stale prices).
 */
export function revalidateReplayItems(
  pastItems: ReadonlyArray<PastOrderItemLike>,
  liveMenu: ReadonlyArray<TogetherMenuItem>
): ReplayRevalidationResult {
  const byId = new Map<string, TogetherMenuItem>();
  for (const item of liveMenu) {
    byId.set(item.id, item);
  }

  const validItems: RevalidatedCartItem[] = [];
  const removedItems: ReplayRevalidationResult["removedItems"] = [];
  const priceChanges: ReplayRevalidationResult["priceChanges"] = [];

  for (const past of pastItems) {
    const live = byId.get(past.itemId);
    if (!live) {
      removedItems.push({
        itemId: past.itemId,
        name: past.name,
        reason: "No longer on the menu",
      });
      continue;
    }
    if (live.isAvailable !== true) {
      removedItems.push({
        itemId: past.itemId,
        name: live.name || past.name,
        reason: "Currently out of stock",
      });
      continue;
    }
    if (typeof live.ourPrice !== "number" || !Number.isFinite(live.ourPrice) || live.ourPrice < 0) {
      removedItems.push({
        itemId: past.itemId,
        name: live.name || past.name,
        reason: "Invalid live price",
      });
      continue;
    }

    if (live.ourPrice !== past.ourPrice) {
      priceChanges.push({
        itemId: past.itemId,
        name: live.name,
        oldPrice: past.ourPrice,
        newPrice: live.ourPrice,
      });
    }

    validItems.push({
      itemId: live.id,
      name: live.name,
      ourPrice: live.ourPrice,
      aggregatorPrice: live.aggregatorPrice ?? null,
      qty: Math.max(1, Math.min(99, Math.floor(Number(past.qty) || 1))),
      imageUrl: live.imageUrl,
    });
  }

  return { validItems, removedItems, priceChanges };
}

/**
 * Safely appends the Discreet Mode kitchen request to customer orderNotes
 * while preserving existing notes and respecting the 300-char server limit.
 */
export function composeOrderNotesWithDiscreet(
  customerNotes: string,
  discreetMode: boolean
): { note: string | null; truncated: boolean } {
  const cleanCustomer = customerNotes.replace(/\s+/g, " ").trim();
  if (!discreetMode) {
    return {
      note: cleanCustomer ? cleanCustomer.slice(0, MAX_ORDER_NOTES_LENGTH) : null,
      truncated: cleanCustomer.length > MAX_ORDER_NOTES_LENGTH,
    };
  }

  if (cleanCustomer.toLowerCase().includes(DISCREET_MODE_NOTE.toLowerCase())) {
    return {
      note: cleanCustomer.slice(0, MAX_ORDER_NOTES_LENGTH),
      truncated: cleanCustomer.length > MAX_ORDER_NOTES_LENGTH,
    };
  }

  if (!cleanCustomer) {
    return { note: DISCREET_MODE_NOTE, truncated: false };
  }

  const separator = " | ";
  const maxCustomerLen = MAX_ORDER_NOTES_LENGTH - DISCREET_MODE_NOTE.length - separator.length;
  const truncated = cleanCustomer.length > maxCustomerLen;
  const keptCustomer = truncated ? cleanCustomer.slice(0, Math.max(0, maxCustomerLen)).trim() : cleanCustomer;
  const combined = keptCustomer ? `${keptCustomer}${separator}${DISCREET_MODE_NOTE}` : DISCREET_MODE_NOTE;
  return { note: combined, truncated };
}

export const MIN_SPLIT_TOTAL = 1;
export const MAX_SPLIT_TOTAL = 50000;
export const SPLIT_TOTAL_RANGE_ERROR = "Enter a bill amount between ₹1 and ₹50,000.";

export type SplitTotalValidationResult =
  | {
      valid: true;
      effectiveTotal: number;
      usingFallback: boolean;
      fallbackSource: "cart" | "sample" | null;
      roundedFrom: number | null;
      error: null;
    }
  | {
      valid: false;
      effectiveTotal: null;
      usingFallback: false;
      fallbackSource: null;
      roundedFrom: null;
      error: string;
    };

/**
 * Strict bill total validator for the 50/50 Split Calculator (TWP-007).
 * - Empty input falls back transparently to cart grand total (if > 0) or ₹499 sample.
 * - Rejects non-numeric, negative, scientific notation, < ₹1, or > ₹50,000 inputs.
 * - Rounds valid decimals with Math.round() and surfaces `roundedFrom` for UI disclosure.
 */
export function validateSplitTotalInput(
  raw: string,
  fallbackTotal: number
): SplitTotalValidationResult {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed === "") {
    const hasCart = Number.isFinite(fallbackTotal) && fallbackTotal > 0;
    const effectiveTotal = Math.round(hasCart ? fallbackTotal : 499);
    return {
      valid: true,
      effectiveTotal,
      usingFallback: true,
      fallbackSource: hasCart ? "cart" : "sample",
      roundedFrom: null,
      error: null,
    };
  }

  // Strictly plain positive decimal digits (rejects letters, signs, scientific notation, Infinity, NaN)
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return {
      valid: false,
      effectiveTotal: null,
      usingFallback: false,
      fallbackSource: null,
      roundedFrom: null,
      error: SPLIT_TOTAL_RANGE_ERROR,
    };
  }

  const parsed = Number(trimmed);
  if (
    !Number.isFinite(parsed) ||
    parsed < MIN_SPLIT_TOTAL ||
    parsed > MAX_SPLIT_TOTAL
  ) {
    return {
      valid: false,
      effectiveTotal: null,
      usingFallback: false,
      fallbackSource: null,
      roundedFrom: null,
      error: SPLIT_TOTAL_RANGE_ERROR,
    };
  }

  const effectiveTotal = Math.round(parsed);
  if (effectiveTotal < MIN_SPLIT_TOTAL || effectiveTotal > MAX_SPLIT_TOTAL) {
    return {
      valid: false,
      effectiveTotal: null,
      usingFallback: false,
      fallbackSource: null,
      roundedFrom: null,
      error: SPLIT_TOTAL_RANGE_ERROR,
    };
  }

  return {
    valid: true,
    effectiveTotal,
    usingFallback: false,
    fallbackSource: null,
    roundedFrom: effectiveTotal !== parsed ? parsed : null,
    error: null,
  };
}

export interface SplitBillResult {
  total: number;
  peopleCount: number;
  shares: number[];
  primaryShare: number;
  partnerShare: number;
}

/**
 * Calculates exact integer rupee shares so sum(shares) === Math.round(total).
 * For 50/50 split on an odd rupee total (e.g. ₹299), primaryShare = ₹150 and partnerShare = ₹149.
 */
export function calculateSplitBill(totalAmount: number, peopleCount: number = 2): SplitBillResult {
  const safeTotal = Number.isFinite(totalAmount) && totalAmount > 0 ? Math.round(totalAmount) : 0;
  const safePeople = Number.isInteger(peopleCount)
    ? Math.max(2, Math.min(6, peopleCount))
    : 2;

  const base = Math.floor(safeTotal / safePeople);
  const remainder = safeTotal % safePeople;
  const shares = Array.from({ length: safePeople }, (_, idx) =>
    idx < remainder ? base + 1 : base
  );

  return {
    total: safeTotal,
    peopleCount: safePeople,
    shares,
    primaryShare: shares[0] ?? 0,
    partnerShare: shares[1] ?? 0,
  };
}

/**
 * Generates a standard WhatsApp wa.me share URL and plain-text message for 50/50 bill splitting.
 * Uses zero paid WhatsApp APIs and creates no secondary payment or escrow.
 */
export function buildSplitWhatsAppShare(params: {
  totalAmount: number;
  peopleCount?: number;
  orderCode?: string | null;
  restaurantName?: string | null;
}): { text: string; url: string; split: SplitBillResult } {
  const split = calculateSplitBill(params.totalAmount, params.peopleCount ?? 2);
  const header = params.orderCode
    ? `🍽️ Gangaram Order #${params.orderCode} — Split Bill`
    : params.restaurantName
      ? `🍽️ Gangaram Together (${params.restaurantName}) — Split Bill`
      : `🍽️ Gangaram Together — Split Bill`;

  const shareSummary =
    split.peopleCount === 2
      ? split.primaryShare === split.partnerShare
        ? `50/50 Split: ₹${split.partnerShare} each`
        : `50/50 Split: Host ₹${split.primaryShare} | Your share ₹${split.partnerShare}`
      : `${split.peopleCount}-way Split: ${split.shares.map((s, i) => `P${i + 1} ₹${s}`).join(" · ")}`;

  const text = `${header}\nTotal: ₹${split.total}\n${shareSummary}\n\nSend your share via your UPI app when convenient!`;
  const url = `https://wa.me/?text=${encodeURIComponent(text)}`;
  return { text, url, split };
}
