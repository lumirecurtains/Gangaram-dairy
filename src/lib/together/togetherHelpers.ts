// ============================================================
// /together — Couples & Friends Pure Client Helpers (Batch 1)
// Zero recurring cost, zero paid APIs, zero fabricated menu items.
// ============================================================

import { MAX_ORDER_NOTES_LENGTH } from "@/lib/kitchen/chefOwnership";

export interface TogetherMenuItem {
  id: string;
  name: string;
  description?: string;
  ourPrice: number;
  baseCost?: number;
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
  baseCost: number;
  hotelProfit: number;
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
    if (!Number.isFinite(live.ourPrice) || live.ourPrice < 0) {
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

    const baseCost = Number(live.baseCost ?? 0);
    const hotelProfit = Number(live.hotelProfit ?? live.ourPrice - baseCost);

    validItems.push({
      itemId: live.id,
      name: live.name,
      ourPrice: live.ourPrice,
      aggregatorPrice: live.aggregatorPrice ?? null,
      baseCost,
      hotelProfit,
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
