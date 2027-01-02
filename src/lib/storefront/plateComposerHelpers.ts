// ============================================================
// PURE PLATE-TO-BOX COMPOSER & PAIRING ENGINE
// Stage 5 (Trendsetter Edition) — Batch 3B-1
// Zero React imports, zero Firestore SDK imports.
// Safe across SSR, Client, API & Vitest node environment.
// ============================================================

import {
  getPackingModeMeta,
  resolveItemMeasure,
  resolvePackingZone,
  type CombinedPackingMode,
  type PackingZone,
  type ResolvedItemMeasure,
} from "@/lib/storefront/culinaryMetadata";

export const PLATE_MAX_CART_QTY = 99;
export const PLATE_MAX_DISTINCT_ITEMS = 50;
export const PLATE_MAX_VISIBLE_ON_PLATE = 6;
export const PLATE_MAX_VISIBLE_BESIDE_PLATE = 2;
export const PLATE_DRAFT_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours
export const PLATE_DRAFT_FUTURE_SKEW_MS = 60 * 1000; // 60 seconds
export const MAX_IN_MEMORY_DRAFTS = 50;
export const PLATE_STUDIO_DRAFT_PREFIX = "gangaram_plate_studio_draft:";
export const QUICK_ADD_DRAFT_PREFIX = "gangaram_quick_add_draft:";

export type PlatePairingTabKey =
  | "more_mithai"
  | "chilled"
  | "snacks"
  | "sides"
  | "drinks"
  | "extras";

export interface PlateCandidateItem {
  id: string;
  name: string;
  description?: string;
  ourPrice: number;
  aggregatorPrice?: number | null;
  category?: string | null;
  imageUrl?: string | null;
  veg?: boolean;
  isAvailable?: boolean;
  sortOrder?: number | null;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
  purityNote?: string | null;
  freshBatchAtMs?: number | null;
}

export interface PlatePairingTab<T extends PlateCandidateItem = PlateCandidateItem> {
  key: PlatePairingTabKey;
  label: string;
  items: T[];
}

export interface PackStepOption {
  qty: number;
  label: string;
  unitPrice: number;
  totalPrice: number;
}

export interface PlateSlotEntry {
  itemId: string;
  xPct: number;
  yPct: number;
  scale: number;
  zIndex: number;
  slotKind: "on_plate" | "beside_plate";
}

export interface PlateSlotLayout {
  onPlateSlots: PlateSlotEntry[];
  besidePlateSlots: PlateSlotEntry[];
  overflowCount: number;
}

export interface BoxVesselVisual {
  mode: CombinedPackingMode;
  title: string;
  shortLabel: string;
  description: string;
  lidBrandText: string;
  surfaceBg: string;
  innerWellBg: string;
  lidBg: string;
  accentHex: string;
  borderHex: string;
  sealTextColor: string;
}

function compareByOrderThenName(
  a: PlateCandidateItem,
  b: PlateCandidateItem
): number {
  const orderA =
    typeof a.sortOrder === "number" && Number.isFinite(a.sortOrder)
      ? a.sortOrder
      : 0;
  const orderB =
    typeof b.sortOrder === "number" && Number.isFinite(b.sortOrder)
      ? b.sortOrder
      : 0;
  if (orderA !== orderB) return orderA - orderB;
  return String(a.name ?? "").localeCompare(String(b.name ?? ""));
}

/**
 * Dynamic zero-hardcode pairing tabs derived solely from live available menu items
 * and `resolvePackingZone`. Never drops unknown/new custom categories.
 */
export function buildPairingTabs<T extends PlateCandidateItem>(
  heroItem: PlateCandidateItem,
  allMenuItems: ReadonlyArray<T>
): PlatePairingTab<T>[] {
  const heroZone = resolvePackingZone(heroItem);
  const candidates = allMenuItems
    .filter((item) => item && item.id !== heroItem.id && item.isAvailable !== false)
    .slice()
    .sort(compareByOrderThenName);

  if (heroZone === "mithai_box") {
    const moreMithai: T[] = [];
    const chilled: T[] = [];
    const snacks: T[] = [];

    for (const item of candidates) {
      const zone = resolvePackingZone(item);
      if (zone === "mithai_box") {
        moreMithai.push(item);
      } else if (zone === "chilled_dairy") {
        chilled.push(item);
      } else {
        // hot_meal, snack_pouch, and any new custom categories land cleanly here
        snacks.push(item);
      }
    }

    return [
      { key: "more_mithai", label: "More Mithai", items: moreMithai },
      { key: "chilled", label: "Chilled", items: chilled },
      { key: "snacks", label: "Snacks", items: snacks },
    ];
  }

  const sides: T[] = [];
  const drinks: T[] = [];
  const extras: T[] = [];

  for (const item of candidates) {
    const zone = resolvePackingZone(item);
    if (zone === "chilled_dairy") {
      drinks.push(item);
    } else if (zone === "hot_meal" || zone === "snack_pouch") {
      sides.push(item);
    } else {
      // mithai_box and any remaining custom categories land cleanly in Extras
      extras.push(item);
    }
  }

  return [
    { key: "sides", label: "Sides", items: sides },
    { key: "drinks", label: "Drinks", items: drinks },
    { key: "extras", label: "Extras", items: extras },
  ];
}

/**
 * Single-Measure Rule pack step builder using `resolveItemMeasure`.
 * Server-authoritative billing remains `ourPrice * qty` (qty bounded 1..99).
 */
export function buildPackStepOptions(
  heroItem: {
    name?: string | null;
    ourPrice: number;
    measureUnit?: string | null;
  },
  steps: ReadonlyArray<number> = [1, 2, 3, 4]
): PackStepOption[] {
  const measure = resolveItemMeasure({
    name: heroItem.name,
    measureUnit: heroItem.measureUnit,
  });
  const safeUnitPrice =
    typeof heroItem.ourPrice === "number" && Number.isFinite(heroItem.ourPrice)
      ? Math.max(0, heroItem.ourPrice)
      : 0;

  return steps
    .map((raw) => Math.floor(raw))
    .filter((q) => Number.isFinite(q) && q >= 1 && q <= PLATE_MAX_CART_QTY)
    .map((qty) => ({
      qty,
      label: measure.formatForQty(qty),
      unitPrice: safeUnitPrice,
      totalPrice: Math.round(safeUnitPrice * qty * 100) / 100,
    }));
}

const ON_PLATE_PRESETS: Record<number, ReadonlyArray<{ x: number; y: number; scale: number; z: number }>> = {
  1: [{ x: 50, y: 50, scale: 1, z: 10 }],
  2: [
    { x: 38, y: 50, scale: 0.86, z: 10 },
    { x: 65, y: 50, scale: 0.72, z: 12 },
  ],
  3: [
    { x: 48, y: 34, scale: 0.76, z: 10 },
    { x: 70, y: 60, scale: 0.58, z: 12 },
    { x: 30, y: 62, scale: 0.58, z: 14 },
  ],
  4: [
    { x: 50, y: 36, scale: 0.72, z: 10 },
    { x: 70, y: 54, scale: 0.56, z: 12 },
    { x: 30, y: 54, scale: 0.56, z: 13 },
    { x: 50, y: 70, scale: 0.56, z: 14 },
  ],
  5: [
    { x: 50, y: 46, scale: 0.68, z: 10 },
    { x: 26, y: 36, scale: 0.5, z: 11 },
    { x: 74, y: 36, scale: 0.5, z: 12 },
    { x: 28, y: 68, scale: 0.5, z: 13 },
    { x: 72, y: 68, scale: 0.5, z: 14 },
  ],
  6: [
    { x: 50, y: 50, scale: 0.66, z: 10 },
    { x: 50, y: 21, scale: 0.46, z: 11 },
    { x: 76, y: 36, scale: 0.46, z: 12 },
    { x: 76, y: 64, scale: 0.46, z: 13 },
    { x: 50, y: 79, scale: 0.46, z: 14 },
    { x: 24, y: 64, scale: 0.46, z: 15 },
  ],
};

const BESIDE_PLATE_PRESETS: ReadonlyArray<{ x: number; y: number; scale: number; z: number }> = [
  { x: 84, y: 58, scale: 0.48, z: 18 },
  { x: 84, y: 31, scale: 0.44, z: 17 },
];

/**
 * Computes balanced polar/ring coordinates for circular ceramic medallions on the
 * porcelain plate, plus strictly outside-right-rim coordinates for chilled drinks.
 */
export function computePlateSlotLayout(
  plateItems: ReadonlyArray<{
    itemId: string;
    name?: string | null;
    category?: string | null;
    packingZone?: unknown;
  }>
): PlateSlotLayout {
  if (!Array.isArray(plateItems) || plateItems.length === 0) {
    return { onPlateSlots: [], besidePlateSlots: [], overflowCount: 0 };
  }

  const foodItems: Array<{ itemId: string }> = [];
  const drinkItems: Array<{ itemId: string }> = [];

  for (let i = 0; i < plateItems.length; i++) {
    const item = plateItems[i];
    if (!item || !item.itemId) continue;
    // Hero item (index 0) always anchors on the plate even if it's a chilled beverage
    if (i > 0 && resolvePackingZone(item) === "chilled_dairy") {
      drinkItems.push({ itemId: item.itemId });
    } else {
      foodItems.push({ itemId: item.itemId });
    }
  }

  const visibleFood = foodItems.slice(0, PLATE_MAX_VISIBLE_ON_PLATE);
  const visibleDrinks = drinkItems.slice(0, PLATE_MAX_VISIBLE_BESIDE_PLATE);
  const overflowCount =
    Math.max(0, foodItems.length - PLATE_MAX_VISIBLE_ON_PLATE) +
    Math.max(0, drinkItems.length - PLATE_MAX_VISIBLE_BESIDE_PLATE);

  const foodCoords = ON_PLATE_PRESETS[visibleFood.length] ?? ON_PLATE_PRESETS[6];

  const onPlateSlots: PlateSlotEntry[] = visibleFood.map((item, idx) => ({
    itemId: item.itemId,
    xPct: foodCoords[idx].x,
    yPct: foodCoords[idx].y,
    scale: foodCoords[idx].scale,
    zIndex: foodCoords[idx].z,
    slotKind: "on_plate",
  }));

  const besidePlateSlots: PlateSlotEntry[] = visibleDrinks.map((item, idx) => ({
    itemId: item.itemId,
    xPct: BESIDE_PLATE_PRESETS[idx].x,
    yPct: BESIDE_PLATE_PRESETS[idx].y,
    scale: BESIDE_PLATE_PRESETS[idx].scale,
    zIndex: BESIDE_PLATE_PRESETS[idx].z,
    slotKind: "beside_plate",
  }));

  return {
    onPlateSlots,
    besidePlateSlots,
    overflowCount,
  };
}

/**
 * Dynamic category-smart vessel visuals for Beat 4 (Box Seal & Lid Close).
 * Strictly uses live `merchantName` on the lid (zero hardcoded branch name).
 */
export function getBoxVesselVisual(
  mode: CombinedPackingMode,
  merchantName?: string | null
): BoxVesselVisual {
  const meta = getPackingModeMeta(mode);
  const lidBrandText =
    typeof merchantName === "string" && merchantName.trim().length > 0
      ? merchantName.trim()
      : "Fresh Kitchen";

  switch (mode) {
    case "mithai_velvet_box":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#F7F1E3",
        innerWellBg: "#EFE6D2",
        lidBg: "#FBF7EE",
        accentHex: "#B8893A",
        borderHex: "rgba(184, 137, 58, 0.55)",
        sealTextColor: "#2A2118",
      };
    case "chilled_dairy_caddy":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#E8F1F5",
        innerWellBg: "#D5E6EE",
        lidBg: "#F2F8FB",
        accentHex: "#1C4354",
        borderHex: "rgba(28, 67, 84, 0.28)",
        sealTextColor: "#15323F",
      };
    case "eco_snack_pouch":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#CCA777",
        innerWellBg: "#A98355",
        lidBg: "#D8B88C",
        accentHex: "#1E1916",
        borderHex: "rgba(30, 25, 22, 0.28)",
        sealTextColor: "#1E1916",
      };
    case "dual_zone_hamper":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#231F26",
        innerWellBg: "#17141A",
        lidBg: "#2D2832",
        accentHex: "#E5B96F",
        borderHex: "rgba(229, 185, 111, 0.45)",
        sealTextColor: "#FAF6F0",
      };
    case "hot_thermal_box":
    default:
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#CCA777",
        innerWellBg: "#A98355",
        lidBg: "#D8B88C",
        accentHex: "#1E1916",
        borderHex: "rgba(30, 25, 22, 0.28)",
        sealTextColor: "#1E1916",
      };
  }
}

// ============================================================
// BATCH 4: MEASUREMENT SUMMARY, CART BOUNDS & DUAL-STORE DRAFTS
// ============================================================

export interface PackMeasurementSummary {
  unitDisplay: string;
  packCount: number;
  totalDisplay: string;
  equationLabel: string;
  packLabel: string;
}

/**
 * Formats an honest selling-unit + pack-quantity summary without ever
 * fabricating measurements on unmeasured legacy menu items.
 */
export function formatPackMeasurementSummary(
  measure: ResolvedItemMeasure,
  rawPackQty: number
): PackMeasurementSummary {
  const packCount = Math.max(
    1,
    Math.min(
      PLATE_MAX_CART_QTY,
      Number.isFinite(rawPackQty) ? Math.floor(rawPackQty) : 1
    )
  );
  const packLabel = packCount === 1 ? "1 pack" : `${packCount} packs`;

  if (measure.kind === "count") {
    const totalDisplay = packCount === 1 ? "1 item" : `${packCount} items`;
    return {
      unitDisplay: "1 item",
      packCount,
      totalDisplay,
      equationLabel: `${packCount} × 1 item = ${totalDisplay}`,
      packLabel,
    };
  }

  const unitDisplay = measure.formatForQty(1);
  const totalDisplay = measure.formatForQty(packCount);
  return {
    unitDisplay,
    packCount,
    totalDisplay,
    equationLabel: `${packCount} × ${unitDisplay} = ${totalDisplay}`,
    packLabel,
  };
}

export interface CompositionBoundItemInput {
  itemId: string;
  name?: string;
  qty: number;
}

export interface CompositionBoundsViolation {
  ok: false;
  kind:
    | "unknown_cart_merchant_scope"
    | "item_qty_exceeded"
    | "distinct_items_exceeded";
  itemId: string;
  itemName: string;
  existingCartQty: number;
  compositionQty: number;
  attemptedQty: number;
  maxAllowed: number;
  message: string;
}

export type CompositionBoundsResult = { ok: true } | CompositionBoundsViolation;

/**
 * Pre-dispatch validator enforcing CartContext limits (max 99 per itemId, max 50
 * distinct items) across existing same-branch cart + complete proposed composition,
 * failing closed if a non-empty cart lacks an explicit merchant scope.
 */
export function validateCompositionCartBounds(params: {
  existingCartItems: ReadonlyArray<CompositionBoundItemInput>;
  existingCartMerchantId: string | null | undefined;
  targetMerchantId: string;
  compositionItems: ReadonlyArray<CompositionBoundItemInput>;
  maxItemQty?: number;
  maxDistinctItems?: number;
}): CompositionBoundsResult {
  const maxItemQty = params.maxItemQty ?? PLATE_MAX_CART_QTY;
  const maxDistinctItems = params.maxDistinctItems ?? PLATE_MAX_DISTINCT_ITEMS;

  const hasExistingCart =
    Array.isArray(params.existingCartItems) && params.existingCartItems.length > 0;
  const normalizedCartMerchant =
    typeof params.existingCartMerchantId === "string"
      ? params.existingCartMerchantId.trim()
      : "";

  if (hasExistingCart && !normalizedCartMerchant) {
    return {
      ok: false,
      kind: "unknown_cart_merchant_scope",
      itemId: "",
      itemName: "",
      existingCartQty: 0,
      compositionQty: 0,
      attemptedQty: 0,
      maxAllowed: maxItemQty,
      message:
        "Unable to verify your Bag branch. Review or clear your Bag before adding.",
    };
  }

  const isSameBranchCart =
    hasExistingCart && normalizedCartMerchant === params.targetMerchantId;

  const existingQtyById = new Map<string, number>();
  if (isSameBranchCart) {
    for (const entry of params.existingCartItems) {
      if (!entry || typeof entry.itemId !== "string" || !entry.itemId) continue;
      const q = Number.isFinite(entry.qty) ? Math.max(0, Math.floor(entry.qty)) : 0;
      if (q > 0) {
        existingQtyById.set(entry.itemId, (existingQtyById.get(entry.itemId) ?? 0) + q);
      }
    }
  }

  const compositionById = new Map<string, { name: string; qty: number }>();
  for (const entry of params.compositionItems) {
    if (!entry || typeof entry.itemId !== "string" || !entry.itemId) continue;
    const q = Number.isFinite(entry.qty) ? Math.max(1, Math.floor(entry.qty)) : 1;
    const prev = compositionById.get(entry.itemId);
    compositionById.set(entry.itemId, {
      name:
        (typeof entry.name === "string" && entry.name.trim()) ||
        prev?.name ||
        entry.itemId,
      qty: (prev?.qty ?? 0) + q,
    });
  }

  const projectedDistinctIds = new Set<string>(existingQtyById.keys());

  for (const [itemId, comp] of compositionById.entries()) {
    const existingCartQty = existingQtyById.get(itemId) ?? 0;
    const attemptedQty = existingCartQty + comp.qty;
    if (attemptedQty > maxItemQty) {
      return {
        ok: false,
        kind: "item_qty_exceeded",
        itemId,
        itemName: comp.name,
        existingCartQty,
        compositionQty: comp.qty,
        attemptedQty,
        maxAllowed: maxItemQty,
        message:
          existingCartQty > 0
            ? `Limit is ${maxItemQty} for ${comp.name} — Bag has ${existingCartQty} (adding ${comp.qty} would reach ${attemptedQty}). Reduce quantity before adding.`
            : `Maximum quantity is ${maxItemQty} per item for ${comp.name} (selected ${attemptedQty}).`,
      };
    }
    if (!projectedDistinctIds.has(itemId)) {
      if (projectedDistinctIds.size >= maxDistinctItems) {
        return {
          ok: false,
          kind: "distinct_items_exceeded",
          itemId,
          itemName: comp.name,
          existingCartQty,
          compositionQty: comp.qty,
          attemptedQty,
          maxAllowed: maxDistinctItems,
          message: `Your Bag can hold at most ${maxDistinctItems} distinct items. Remove an item from your Bag before adding ${comp.name}.`,
        };
      }
      projectedDistinctIds.add(itemId);
    }
  }

  return { ok: true };
}

export type PersistedComposerBeat = "pick_pack" | "pairings";

export interface ValidatedStudioDraft {
  version: 1;
  merchantId: string;
  itemId: string;
  beat: PersistedComposerBeat;
  heroQty: number;
  selectedPairings: Record<string, number>;
  updatedAtMs: number;
}

export interface ValidatedQuickAddDraft {
  version: 1;
  merchantId: string;
  itemId: string;
  selectedQty: number;
  updatedAtMs: number;
}

interface InMemoryDraftEntry {
  raw: string;
  updatedAtMs: number;
}

const inMemoryDraftStore = new Map<string, InMemoryDraftEntry>();

export function resetInMemoryPlateDraftsForTests(): void {
  inMemoryDraftStore.clear();
}

export function getInMemoryPlateDraftCountForTests(): number {
  return inMemoryDraftStore.size;
}

export function getInMemoryPlateDraftKeysForTests(): string[] {
  return Array.from(inMemoryDraftStore.keys());
}

export function buildStudioDraftKey(merchantId: string, itemId: string): string {
  return `${PLATE_STUDIO_DRAFT_PREFIX}${encodeURIComponent(merchantId)}:${encodeURIComponent(itemId)}`;
}

export function buildQuickAddDraftKey(merchantId: string, itemId: string): string {
  return `${QUICK_ADD_DRAFT_PREFIX}${encodeURIComponent(merchantId)}:${encodeURIComponent(itemId)}`;
}

function getSessionStorageSafely(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Blocked or unavailable storage
  }
  return null;
}

function readStorageItemSafely(key: string): string | null {
  try {
    const storage = getSessionStorageSafely();
    if (!storage) return null;
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function removeStorageItemSafely(key: string): void {
  try {
    const storage = getSessionStorageSafely();
    storage?.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
}

function isFreshDraftTimestamp(updatedAtMs: unknown, nowMs: number): updatedAtMs is number {
  if (typeof updatedAtMs !== "number" || !Number.isFinite(updatedAtMs)) return false;
  if (updatedAtMs > nowMs + PLATE_DRAFT_FUTURE_SKEW_MS) return false;
  if (nowMs - updatedAtMs > PLATE_DRAFT_EXPIRY_MS) return false;
  return true;
}

function writeInMemoryDraftBounded(
  key: string,
  raw: string,
  updatedAtMs: number,
  nowMs: number
): void {
  if (inMemoryDraftStore.has(key)) {
    inMemoryDraftStore.delete(key);
    inMemoryDraftStore.set(key, { raw, updatedAtMs });
    return;
  }

  if (inMemoryDraftStore.size >= MAX_IN_MEMORY_DRAFTS) {
    // Pass 1: evict all expired entries first (never evict key or touch sessionStorage)
    for (const [candidateKey, entry] of Array.from(inMemoryDraftStore.entries())) {
      if (candidateKey === key) continue;
      if (!isFreshDraftTimestamp(entry.updatedAtMs, nowMs)) {
        inMemoryDraftStore.delete(candidateKey);
      }
    }

    // Pass 2: evict least-recently-updated entry until below cap
    while (inMemoryDraftStore.size >= MAX_IN_MEMORY_DRAFTS) {
      let lruKey: string | null = null;
      let lruTs = Number.POSITIVE_INFINITY;
      for (const [candidateKey, entry] of inMemoryDraftStore.entries()) {
        if (candidateKey === key) continue;
        if (entry.updatedAtMs < lruTs) {
          lruTs = entry.updatedAtMs;
          lruKey = candidateKey;
        }
      }
      if (!lruKey) break;
      inMemoryDraftStore.delete(lruKey);
    }
  }

  inMemoryDraftStore.set(key, { raw, updatedAtMs });
}

/**
 * Validates a standalone Studio or QuickAdd draft payload against identity,
 * TTL, integer bounds, and live menu availability — intentionally independent
 * of current CartContext contents so restored compositions are never truncated.
 */
export function parseAndValidateDraftCandidate(params: {
  rawJson: string | null | undefined;
  mode: "studio";
  merchantId: string;
  itemId: string;
  isHeroAvailable: boolean;
  allMenuItems: ReadonlyArray<PlateCandidateItem>;
  nowMs?: number;
}): ValidatedStudioDraft | null;
export function parseAndValidateDraftCandidate(params: {
  rawJson: string | null | undefined;
  mode: "quick";
  merchantId: string;
  itemId: string;
  isHeroAvailable: boolean;
  allMenuItems?: ReadonlyArray<PlateCandidateItem>;
  nowMs?: number;
}): ValidatedQuickAddDraft | null;
export function parseAndValidateDraftCandidate(params: {
  rawJson: string | null | undefined;
  mode: "studio" | "quick";
  merchantId: string;
  itemId: string;
  isHeroAvailable: boolean;
  allMenuItems?: ReadonlyArray<PlateCandidateItem>;
  nowMs?: number;
}): ValidatedStudioDraft | ValidatedQuickAddDraft | null {
  if (!params.isHeroAvailable || typeof params.rawJson !== "string" || !params.rawJson) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawJson);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  const nowMs = params.nowMs ?? Date.now();
  if (
    obj.version !== 1 ||
    obj.merchantId !== params.merchantId ||
    obj.itemId !== params.itemId ||
    !isFreshDraftTimestamp(obj.updatedAtMs, nowMs)
  ) {
    return null;
  }

  if (params.mode === "quick") {
    const selectedQty = obj.selectedQty;
    if (
      typeof selectedQty !== "number" ||
      !Number.isInteger(selectedQty) ||
      selectedQty < 1 ||
      selectedQty > PLATE_MAX_CART_QTY
    ) {
      return null;
    }
    return {
      version: 1,
      merchantId: params.merchantId,
      itemId: params.itemId,
      selectedQty,
      updatedAtMs: obj.updatedAtMs,
    };
  }

  const heroQty = obj.heroQty;
  if (
    typeof heroQty !== "number" ||
    !Number.isInteger(heroQty) ||
    heroQty < 1 ||
    heroQty > PLATE_MAX_CART_QTY
  ) {
    return null;
  }

  const beat: PersistedComposerBeat =
    obj.beat === "pairings" ? "pairings" : "pick_pack";
  if (obj.beat !== "pick_pack" && obj.beat !== "pairings") {
    return null;
  }

  const availableById = new Set<string>();
  for (const candidate of params.allMenuItems ?? []) {
    if (
      candidate &&
      typeof candidate.id === "string" &&
      candidate.id !== params.itemId &&
      candidate.isAvailable !== false
    ) {
      availableById.add(candidate.id);
    }
  }

  const cleanPairings: Record<string, number> = {};
  if (
    obj.selectedPairings &&
    typeof obj.selectedPairings === "object" &&
    !Array.isArray(obj.selectedPairings)
  ) {
    // Track draft-internal distinct count (hero dish consumes 1 slot)
    let distinctCount = 1;
    for (const [pairingId, rawQty] of Object.entries(
      obj.selectedPairings as Record<string, unknown>
    )) {
      if (pairingId === params.itemId) continue;
      if (!availableById.has(pairingId)) continue;
      if (
        typeof rawQty !== "number" ||
        !Number.isInteger(rawQty) ||
        rawQty < 1 ||
        rawQty > PLATE_MAX_CART_QTY
      ) {
        continue;
      }
      if (distinctCount >= PLATE_MAX_DISTINCT_ITEMS) break;
      cleanPairings[pairingId] = rawQty;
      distinctCount += 1;
    }
  }

  return {
    version: 1,
    merchantId: params.merchantId,
    itemId: params.itemId,
    beat,
    heroQty,
    selectedPairings: cleanPairings,
    updatedAtMs: obj.updatedAtMs,
  };
}

function readPreviousMaxValidTimestamp(key: string, nowMs: number): number {
  let maxTs = 0;
  for (const raw of [
    readStorageItemSafely(key),
    inMemoryDraftStore.get(key)?.raw ?? null,
  ]) {
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      if (parsed && isFreshDraftTimestamp(parsed.updatedAtMs, nowMs)) {
        if (parsed.updatedAtMs > maxTs) maxTs = parsed.updatedAtMs;
      }
    } catch {
      // Ignore invalid JSON when computing monotonic baseline
    }
  }
  return maxTs;
}

export function readStudioDraft(params: {
  merchantId: string;
  itemId: string;
  isHeroAvailable: boolean;
  allMenuItems: ReadonlyArray<PlateCandidateItem>;
  nowMs?: number;
}): ValidatedStudioDraft | null {
  if (!params.merchantId || !params.itemId) return null;
  const key = buildStudioDraftKey(params.merchantId, params.itemId);
  if (!params.isHeroAvailable) {
    removeStorageItemSafely(key);
    inMemoryDraftStore.delete(key);
    return null;
  }

  const nowMs = params.nowMs ?? Date.now();
  const rawStorage = readStorageItemSafely(key);
  const rawMemory = inMemoryDraftStore.get(key)?.raw ?? null;

  const storageValid = parseAndValidateDraftCandidate({
    rawJson: rawStorage,
    mode: "studio",
    merchantId: params.merchantId,
    itemId: params.itemId,
    isHeroAvailable: params.isHeroAvailable,
    allMenuItems: params.allMenuItems,
    nowMs,
  });
  const memoryValid = parseAndValidateDraftCandidate({
    rawJson: rawMemory,
    mode: "studio",
    merchantId: params.merchantId,
    itemId: params.itemId,
    isHeroAvailable: params.isHeroAvailable,
    allMenuItems: params.allMenuItems,
    nowMs,
  });

  if (rawStorage !== null && !storageValid) {
    removeStorageItemSafely(key);
  }
  if (rawMemory !== null && !memoryValid) {
    inMemoryDraftStore.delete(key);
  }

  if (!storageValid && !memoryValid) return null;
  if (storageValid && memoryValid) {
    return memoryValid.updatedAtMs > storageValid.updatedAtMs
      ? memoryValid
      : storageValid;
  }
  return memoryValid ?? storageValid;
}

export function readQuickAddDraft(params: {
  merchantId: string;
  itemId: string;
  isHeroAvailable: boolean;
  nowMs?: number;
}): ValidatedQuickAddDraft | null {
  if (!params.merchantId || !params.itemId) return null;
  const key = buildQuickAddDraftKey(params.merchantId, params.itemId);
  if (!params.isHeroAvailable) {
    removeStorageItemSafely(key);
    inMemoryDraftStore.delete(key);
    return null;
  }

  const nowMs = params.nowMs ?? Date.now();
  const rawStorage = readStorageItemSafely(key);
  const rawMemory = inMemoryDraftStore.get(key)?.raw ?? null;

  const storageValid = parseAndValidateDraftCandidate({
    rawJson: rawStorage,
    mode: "quick",
    merchantId: params.merchantId,
    itemId: params.itemId,
    isHeroAvailable: params.isHeroAvailable,
    nowMs,
  });
  const memoryValid = parseAndValidateDraftCandidate({
    rawJson: rawMemory,
    mode: "quick",
    merchantId: params.merchantId,
    itemId: params.itemId,
    isHeroAvailable: params.isHeroAvailable,
    nowMs,
  });

  if (rawStorage !== null && !storageValid) {
    removeStorageItemSafely(key);
  }
  if (rawMemory !== null && !memoryValid) {
    inMemoryDraftStore.delete(key);
  }

  if (!storageValid && !memoryValid) return null;
  if (storageValid && memoryValid) {
    return memoryValid.updatedAtMs > storageValid.updatedAtMs
      ? memoryValid
      : storageValid;
  }
  return memoryValid ?? storageValid;
}

export function writeStudioDraft(params: {
  merchantId: string;
  itemId: string;
  beat: PersistedComposerBeat;
  heroQty: number;
  selectedPairings: Record<string, number>;
  nowMs?: number;
}): ValidatedStudioDraft | null {
  if (!params.merchantId || !params.itemId) return null;
  const key = buildStudioDraftKey(params.merchantId, params.itemId);
  const nowMs = params.nowMs ?? Date.now();
  const prevTs = readPreviousMaxValidTimestamp(key, nowMs);
  const updatedAtMs = Math.max(nowMs, prevTs + 1);

  const safeQty = Math.max(
    1,
    Math.min(
      PLATE_MAX_CART_QTY,
      Number.isFinite(params.heroQty) ? Math.floor(params.heroQty) : 1
    )
  );
  const safePairings: Record<string, number> = {};
  for (const [id, q] of Object.entries(params.selectedPairings)) {
    if (
      id !== params.itemId &&
      typeof q === "number" &&
      Number.isInteger(q) &&
      q >= 1 &&
      q <= PLATE_MAX_CART_QTY
    ) {
      safePairings[id] = q;
    }
  }

  const envelope: ValidatedStudioDraft = {
    version: 1,
    merchantId: params.merchantId,
    itemId: params.itemId,
    beat: params.beat === "pairings" ? "pairings" : "pick_pack",
    heroQty: safeQty,
    selectedPairings: safePairings,
    updatedAtMs,
  };

  const serialized = JSON.stringify(envelope);
  writeInMemoryDraftBounded(key, serialized, updatedAtMs, nowMs);
  try {
    const storage = getSessionStorageSafely();
    storage?.setItem(key, serialized);
  } catch {
    // Same-tab memory fallback holds newer updatedAtMs
  }
  return envelope;
}

export function writeQuickAddDraft(params: {
  merchantId: string;
  itemId: string;
  selectedQty: number;
  nowMs?: number;
}): ValidatedQuickAddDraft | null {
  if (!params.merchantId || !params.itemId) return null;
  const key = buildQuickAddDraftKey(params.merchantId, params.itemId);
  const nowMs = params.nowMs ?? Date.now();
  const prevTs = readPreviousMaxValidTimestamp(key, nowMs);
  const updatedAtMs = Math.max(nowMs, prevTs + 1);

  const safeQty = Math.max(
    1,
    Math.min(
      PLATE_MAX_CART_QTY,
      Number.isFinite(params.selectedQty) ? Math.floor(params.selectedQty) : 1
    )
  );

  const envelope: ValidatedQuickAddDraft = {
    version: 1,
    merchantId: params.merchantId,
    itemId: params.itemId,
    selectedQty: safeQty,
    updatedAtMs,
  };

  const serialized = JSON.stringify(envelope);
  writeInMemoryDraftBounded(key, serialized, updatedAtMs, nowMs);
  try {
    const storage = getSessionStorageSafely();
    storage?.setItem(key, serialized);
  } catch {
    // Same-tab memory fallback holds newer updatedAtMs
  }
  return envelope;
}

export function clearStudioDraft(merchantId: string, itemId: string): void {
  if (!merchantId || !itemId) return;
  const key = buildStudioDraftKey(merchantId, itemId);
  inMemoryDraftStore.delete(key);
  removeStorageItemSafely(key);
}

export function clearQuickAddDraft(merchantId: string, itemId: string): void {
  if (!merchantId || !itemId) return;
  const key = buildQuickAddDraftKey(merchantId, itemId);
  inMemoryDraftStore.delete(key);
  removeStorageItemSafely(key);
}

export function clearBranchPlateDrafts(merchantId: string): void {
  if (!merchantId) return;
  const encodedMerchant = encodeURIComponent(merchantId);
  const studioPrefix = `${PLATE_STUDIO_DRAFT_PREFIX}${encodedMerchant}:`;
  const quickPrefix = `${QUICK_ADD_DRAFT_PREFIX}${encodedMerchant}:`;

  for (const key of Array.from(inMemoryDraftStore.keys())) {
    if (key.startsWith(studioPrefix) || key.startsWith(quickPrefix)) {
      inMemoryDraftStore.delete(key);
    }
  }

  try {
    const storage = getSessionStorageSafely();
    if (!storage) return;
    for (let i = storage.length - 1; i >= 0; i--) {
      const k = storage.key(i);
      if (k && (k.startsWith(studioPrefix) || k.startsWith(quickPrefix))) {
        storage.removeItem(k);
      }
    }
  } catch {
    // Ignore restricted sessionStorage enumeration errors
  }
}
