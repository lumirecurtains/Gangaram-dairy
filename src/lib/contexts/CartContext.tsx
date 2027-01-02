"use client";

import {
  createContext,
  useContext,
  useReducer,
  useRef,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
} from "react";
import { showToast } from "@/lib/components/common/Toast";
import {
  clearCheckoutSurpriseDraft,
  computeCartDirectSavings,
  isValidPackingZone,
  MEASURE_UNIT_MAX_LENGTH,
  type PackingZone,
} from "@/lib/storefront/culinaryMetadata";

export { computeCartDirectSavings };

export const CART_STORAGE_KEY = "gangaram_cart";
export const CART_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_CART_ITEM_QTY = 99;
export const MAX_CART_DISTINCT_ITEMS = 50;

export interface CartItem {
  itemId: string;
  name: string;
  ourPrice: number;
  aggregatorPrice: number | null;
  qty: number;
  imageUrl?: string;
  veg?: boolean;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
  category?: string;
}

export type MerchantSwitchSource =
  | "single_item"
  | "craving_pair"
  | "reorder"
  | "location_switch"
  | "room_checkout";

export interface PendingSwitchRemovedItem {
  itemId: string;
  name: string;
  reason: string;
}

export interface PendingSwitchPriceChange {
  itemId: string;
  name: string;
  oldPrice: number;
  newPrice: number;
}

export interface PendingMerchantSwitch {
  requestId: string;
  source: MerchantSwitchSource;
  targetMerchantId: string;
  targetMerchantName: string;
  incomingItems: CartItem[];
  existingMerchantId: string;
  existingMerchantName: string;
  existingItemCount: number;
  createdAtMs: number;
  removedItems?: PendingSwitchRemovedItem[];
  priceChanges?: PendingSwitchPriceChange[];
}

export interface CartState {
  items: CartItem[];
  merchantId: string | null;
  merchantName: string | null;
  pendingSwitch: PendingMerchantSwitch | null;
  hydrated: boolean;
}

export type CartAction =
  | {
      type: "HYDRATE";
      items: CartItem[];
      merchantId: string | null;
      merchantName: string | null;
    }
  | {
      type: "ADD_ITEMS";
      items: CartItem[];
      merchantId: string;
      merchantName: string;
      source: MerchantSwitchSource;
      requestId: string;
      nowMs: number;
    }
  | {
      type: "QUEUE_LOCATION_BRANCH_SWITCH";
      targetMerchantId: string;
      targetMerchantName: string;
      validItems: CartItem[];
      removedItems: PendingSwitchRemovedItem[];
      priceChanges: PendingSwitchPriceChange[];
      requestId: string;
      nowMs: number;
    }
  | { type: "CONFIRM_MERCHANT_SWITCH"; requestId: string }
  | { type: "CANCEL_MERCHANT_SWITCH"; requestId?: string }
  | { type: "UPDATE_QTY"; itemId: string; qty: number }
  | { type: "REMOVE_ITEM"; itemId: string }
  | { type: "CLEAR_CART" }
  | {
      type: "REPLACE_CART";
      items: CartItem[];
      merchantId: string;
      merchantName: string;
    };

export type AddItemsOutcome = "added" | "pending_switch" | "noop";

export const INITIAL_CART_STATE: CartState = {
  items: [],
  merchantId: null,
  merchantName: null,
  pendingSwitch: null,
  hydrated: false,
};

export interface CartLimitAdjustment {
  clampedQtyItems: Array<{
    itemId: string;
    name: string;
    requestedQty: number;
    appliedQty: number;
  }>;
  droppedDistinctItems: Array<{
    itemId: string;
    name: string;
  }>;
}

function normalizePositiveQty(rawQty: unknown): number {
  const n = Math.floor(Number(rawQty));
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

function normalizeQty(rawQty: unknown): number {
  return Math.min(MAX_CART_ITEM_QTY, normalizePositiveQty(rawQty));
}

function sanitizeCartMeasureUnit(val: unknown): string | null | undefined {
  if (val === null) return null;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.length > 0 && trimmed.length <= MEASURE_UNIT_MAX_LENGTH) {
      return trimmed;
    }
  }
  return undefined;
}

function sanitizeCartPackingZone(val: unknown): PackingZone | null | undefined {
  if (val === null) return null;
  if (isValidPackingZone(val)) return val;
  return undefined;
}

function sanitizeCartCategory(val: unknown): string | undefined {
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.length > 0 && trimmed.length <= 80) {
      return trimmed;
    }
  }
  return undefined;
}

function isValidRawCartItem(item: unknown): item is CartItem {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.itemId === "string" &&
    candidate.itemId.trim().length > 0 &&
    typeof candidate.name === "string" &&
    candidate.name.trim().length > 0 &&
    typeof candidate.ourPrice === "number" &&
    Number.isFinite(candidate.ourPrice) &&
    candidate.ourPrice >= 0
  );
}

function buildNormalizedCartItem(
  incoming: CartItem,
  qty: number,
  prev?: CartItem
): CartItem {
  const imageUrl =
    incoming.imageUrl !== undefined ? incoming.imageUrl : prev?.imageUrl;
  const veg = incoming.veg !== undefined ? incoming.veg : prev?.veg;

  const incomingMeasure = sanitizeCartMeasureUnit(incoming.measureUnit);
  const prevMeasure = sanitizeCartMeasureUnit(prev?.measureUnit);
  const measureUnit =
    incomingMeasure !== undefined ? incomingMeasure : prevMeasure;

  const incomingZone = sanitizeCartPackingZone(incoming.packingZone);
  const prevZone = sanitizeCartPackingZone(prev?.packingZone);
  const packingZone = incomingZone !== undefined ? incomingZone : prevZone;

  const incomingCategory = sanitizeCartCategory(incoming.category);
  const prevCategory = sanitizeCartCategory(prev?.category);
  const category =
    incomingCategory !== undefined ? incomingCategory : prevCategory;

  const aggregatorPrice =
    typeof incoming.aggregatorPrice === "number" &&
    Number.isFinite(incoming.aggregatorPrice) &&
    incoming.aggregatorPrice >= 0
      ? incoming.aggregatorPrice
      : null;

  // Explicit allowlisted copy — never spreads raw incoming objects or private financial fields.
  const base: CartItem = {
    itemId: incoming.itemId,
    name: incoming.name.trim(),
    ourPrice: incoming.ourPrice,
    aggregatorPrice,
    qty,
  };

  if (imageUrl !== undefined) base.imageUrl = imageUrl;
  if (veg !== undefined) base.veg = veg;
  if (measureUnit !== undefined) base.measureUnit = measureUnit;
  if (packingZone !== undefined) base.packingZone = packingZone;
  if (category !== undefined) base.category = category;

  return base;
}

/**
 * Normalizes quantities to integers in [1, MAX_CART_ITEM_QTY], merges duplicate
 * itemIds by summing quantities (clamping at MAX_CART_ITEM_QTY), and enforces
 * MAX_CART_DISTINCT_ITEMS — returning both the normalized items and any limit adjustments.
 */
export function normalizeCartItemsWithLimits(
  rawItems: ReadonlyArray<CartItem>
): { items: CartItem[]; adjustment: CartLimitAdjustment } {
  const merged: CartItem[] = [];
  const indexById = new Map<string, number>();
  const clampedById = new Map<
    string,
    { itemId: string; name: string; requestedQty: number; appliedQty: number }
  >();
  const droppedById = new Map<string, { itemId: string; name: string }>();

  for (const item of rawItems) {
    if (!isValidRawCartItem(item)) continue;
    const rawQty = normalizePositiveQty(item.qty);
    const cleanName = item.name.trim();
    const existingIdx = indexById.get(item.itemId);

    if (existingIdx !== undefined) {
      const prev = merged[existingIdx];
      const combined = prev.qty + rawQty;
      const capped = Math.min(MAX_CART_ITEM_QTY, combined);
      if (combined > MAX_CART_ITEM_QTY) {
        const priorClamp = clampedById.get(item.itemId);
        const requestedQty = priorClamp
          ? Math.max(priorClamp.requestedQty, combined)
          : combined;
        clampedById.set(item.itemId, {
          itemId: item.itemId,
          name: cleanName || prev.name,
          requestedQty,
          appliedQty: MAX_CART_ITEM_QTY,
        });
      }
      merged[existingIdx] = buildNormalizedCartItem(item, capped, prev);
    } else if (merged.length >= MAX_CART_DISTINCT_ITEMS) {
      if (!droppedById.has(item.itemId)) {
        droppedById.set(item.itemId, { itemId: item.itemId, name: cleanName });
      }
    } else {
      const capped = Math.min(MAX_CART_ITEM_QTY, rawQty);
      if (rawQty > MAX_CART_ITEM_QTY) {
        clampedById.set(item.itemId, {
          itemId: item.itemId,
          name: cleanName,
          requestedQty: rawQty,
          appliedQty: MAX_CART_ITEM_QTY,
        });
      }
      indexById.set(item.itemId, merged.length);
      merged.push(buildNormalizedCartItem(item, capped));
    }
  }

  return {
    items: merged,
    adjustment: {
      clampedQtyItems: Array.from(clampedById.values()),
      droppedDistinctItems: Array.from(droppedById.values()),
    },
  };
}

/**
 * Formats a concise user-facing warning when cart resource caps clamp quantities
 * or drop distinct items beyond MAX_CART_DISTINCT_ITEMS.
 */
export function formatCartLimitNotice(adjustment: CartLimitAdjustment): string | null {
  const clampedCount = adjustment.clampedQtyItems.length;
  const droppedCount = adjustment.droppedDistinctItems.length;

  if (clampedCount === 0 && droppedCount === 0) return null;

  if (clampedCount > 0 && droppedCount > 0) {
    return `Cart limits applied: capped ${clampedCount} item${clampedCount === 1 ? "" : "s"} at qty ${MAX_CART_ITEM_QTY} and skipped ${droppedCount} extra item${droppedCount === 1 ? "" : "s"} (max ${MAX_CART_DISTINCT_ITEMS} distinct items).`;
  }

  if (clampedCount > 0) {
    const label =
      clampedCount === 1
        ? adjustment.clampedQtyItems[0].name
        : `${clampedCount} items`;
    return `Maximum quantity is ${MAX_CART_ITEM_QTY} per item — adjusted quantity for ${label}.`;
  }

  return `Cart limit is ${MAX_CART_DISTINCT_ITEMS} distinct items — ${droppedCount} extra item${droppedCount === 1 ? "" : "s"} could not be added.`;
}

/**
 * Normalizes quantities to integers in [1, MAX_CART_ITEM_QTY], merges duplicate
 * itemIds within a batch by summing their quantities, and enforces MAX_CART_DISTINCT_ITEMS.
 */
export function normalizeCartItems(rawItems: ReadonlyArray<CartItem>): CartItem[] {
  return normalizeCartItemsWithLimits(rawItems).items;
}

function mergeCartItemLists(
  existing: ReadonlyArray<CartItem>,
  incoming: ReadonlyArray<CartItem>
): CartItem[] {
  return normalizeCartItems([...existing, ...incoming]);
}

function countTotalItems(items: ReadonlyArray<CartItem>): number {
  return items.reduce((sum, item) => sum + item.qty, 0);
}

/**
 * Pure, deterministic cart reducer.
 * Never generates random IDs or reads wall-clock time internally.
 */
export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case "HYDRATE": {
      if (state.items.length > 0) {
        return { ...state, hydrated: true };
      }
      const normalized = normalizeCartItems(action.items);
      if (normalized.length === 0) {
        return {
          ...state,
          items: [],
          merchantId: null,
          merchantName: null,
          pendingSwitch: null,
          hydrated: true,
        };
      }
      return {
        ...state,
        items: normalized,
        merchantId: action.merchantId || null,
        merchantName: action.merchantName || null,
        pendingSwitch: null,
        hydrated: true,
      };
    }

    case "ADD_ITEMS": {
      const normalized = normalizeCartItems(action.items);
      if (normalized.length === 0) {
        return state;
      }

      // Empty cart -> commit immediately
      if (state.items.length === 0 || !state.merchantId) {
        return {
          ...state,
          items: normalized,
          merchantId: action.merchantId,
          merchantName: action.merchantName,
          pendingSwitch: null,
        };
      }

      // Same merchant -> merge immediately and clear any stale pending switch
      if (state.merchantId === action.merchantId) {
        return {
          ...state,
          items: mergeCartItemLists(state.items, normalized),
          merchantName: action.merchantName || state.merchantName,
          pendingSwitch: null,
        };
      }

      // Different merchant -> preserve existing cart untouched and queue/coalesce pending switch
      if (
        state.pendingSwitch &&
        state.pendingSwitch.targetMerchantId === action.merchantId
      ) {
        return {
          ...state,
          pendingSwitch: {
            ...state.pendingSwitch,
            requestId: action.requestId,
            source: action.source,
            targetMerchantName: action.merchantName,
            incomingItems: mergeCartItemLists(
              state.pendingSwitch.incomingItems,
              normalized
            ),
            createdAtMs: action.nowMs,
          },
        };
      }

      return {
        ...state,
        pendingSwitch: {
          requestId: action.requestId,
          source: action.source,
          targetMerchantId: action.merchantId,
          targetMerchantName: action.merchantName,
          incomingItems: normalized,
          existingMerchantId: state.merchantId,
          existingMerchantName: state.merchantName || "your current restaurant",
          existingItemCount: countTotalItems(state.items),
          createdAtMs: action.nowMs,
        },
      };
    }

    case "QUEUE_LOCATION_BRANCH_SWITCH": {
      if (state.items.length === 0 || !state.merchantId) {
        return state;
      }
      if (state.merchantId === action.targetMerchantId) {
        return { ...state, pendingSwitch: null };
      }
      const normalized = normalizeCartItems(action.validItems);
      return {
        ...state,
        pendingSwitch: {
          requestId: action.requestId,
          source: "location_switch",
          targetMerchantId: action.targetMerchantId,
          targetMerchantName: action.targetMerchantName,
          incomingItems: normalized,
          existingMerchantId: state.merchantId,
          existingMerchantName: state.merchantName || "your current branch",
          existingItemCount: countTotalItems(state.items),
          createdAtMs: action.nowMs,
          removedItems: action.removedItems,
          priceChanges: action.priceChanges,
        },
      };
    }

    case "CONFIRM_MERCHANT_SWITCH": {
      if (
        !state.pendingSwitch ||
        state.pendingSwitch.requestId !== action.requestId
      ) {
        return state;
      }

      const incoming = normalizeCartItems(state.pendingSwitch.incomingItems);
      return {
        ...state,
        items: incoming,
        merchantId: incoming.length > 0 ? state.pendingSwitch.targetMerchantId : null,
        merchantName: incoming.length > 0 ? state.pendingSwitch.targetMerchantName : null,
        pendingSwitch: null,
      };
    }

    case "CANCEL_MERCHANT_SWITCH": {
      if (!state.pendingSwitch) {
        return state;
      }
      if (
        action.requestId !== undefined &&
        state.pendingSwitch.requestId !== action.requestId
      ) {
        return state;
      }
      return {
        ...state,
        pendingSwitch: null,
      };
    }

    case "UPDATE_QTY": {
      if (action.qty <= 0) {
        const remaining = state.items.filter((i) => i.itemId !== action.itemId);
        return {
          ...state,
          items: remaining,
          merchantId: remaining.length === 0 ? null : state.merchantId,
          merchantName: remaining.length === 0 ? null : state.merchantName,
          pendingSwitch: null,
        };
      }

      const nextQty = normalizeQty(action.qty);
      return {
        ...state,
        items: state.items.map((i) =>
          i.itemId === action.itemId ? { ...i, qty: nextQty } : i
        ),
        pendingSwitch: null,
      };
    }

    case "REMOVE_ITEM": {
      const remaining = state.items.filter((i) => i.itemId !== action.itemId);
      return {
        ...state,
        items: remaining,
        merchantId: remaining.length === 0 ? null : state.merchantId,
        merchantName: remaining.length === 0 ? null : state.merchantName,
        pendingSwitch: null,
      };
    }

    case "CLEAR_CART": {
      return {
        ...state,
        items: [],
        merchantId: null,
        merchantName: null,
        pendingSwitch: null,
      };
    }

    case "REPLACE_CART": {
      const normalized = normalizeCartItems(action.items);
      if (normalized.length === 0) {
        return {
          ...state,
          items: [],
          merchantId: null,
          merchantName: null,
          pendingSwitch: null,
        };
      }
      return {
        ...state,
        items: normalized,
        merchantId: action.merchantId,
        merchantName: action.merchantName,
        pendingSwitch: null,
      };
    }

    default:
      return state;
  }
}

export interface PersistedCartPayload {
  items: CartItem[];
  merchantId: string | null;
  merchantName: string | null;
  expiry: number;
}

/**
 * Serializes cart state into the exact gangaram_cart 24-hour schema.
 * Never persists pendingSwitch.
 */
export function serializeCartForStorage(
  state: Pick<CartState, "items" | "merchantId" | "merchantName">,
  nowMs: number
): PersistedCartPayload | null {
  if (state.items.length === 0) return null;
  return {
    items: state.items,
    merchantId: state.merchantId,
    merchantName: state.merchantName,
    expiry: nowMs + CART_EXPIRY_MS,
  };
}

/**
 * Parses stored gangaram_cart JSON, enforcing 24-hour expiry and preserving
 * legacy cart items that lack optional `veg`.
 */
export function deserializeCartFromStorage(
  raw: string | null,
  nowMs: number
): { items: CartItem[]; merchantId: string | null; merchantName: string | null } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedCartPayload> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.expiry !== "number" ||
      parsed.expiry <= nowMs ||
      !Array.isArray(parsed.items)
    ) {
      return null;
    }
    const items = normalizeCartItems(parsed.items as CartItem[]);
    if (items.length === 0) return null;
    return {
      items,
      merchantId: typeof parsed.merchantId === "string" ? parsed.merchantId : null,
      merchantName: typeof parsed.merchantName === "string" ? parsed.merchantName : null,
    };
  } catch {
    return null;
  }
}

export interface CartStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/**
 * Reads `gangaram_cart` from storage, strips legacy private financial fields
 * (`baseCost`, `hotelProfit`) and malformed entries via `deserializeCartFromStorage`,
 * and persists the sanitized cart back to storage immediately when migration occurred.
 */
export function readAndMigrateCartStorage(
  storage: CartStorageLike,
  nowMs: number
): { items: CartItem[]; merchantId: string | null; merchantName: string | null } | null {
  const saved = storage.getItem(CART_STORAGE_KEY);
  const restored = deserializeCartFromStorage(saved, nowMs);
  if (!restored) {
    if (saved !== null) {
      storage.removeItem(CART_STORAGE_KEY);
    }
    return null;
  }

  const sanitized = serializeCartForStorage(restored, nowMs);
  if (sanitized && saved !== null) {
    let originalExpiry = sanitized.expiry;
    let rawItemCount = restored.items.length;
    try {
      const parsed = JSON.parse(saved) as Partial<PersistedCartPayload> | null;
      if (parsed && typeof parsed.expiry === "number" && Number.isFinite(parsed.expiry)) {
        originalExpiry = parsed.expiry;
      }
      if (parsed && Array.isArray(parsed.items)) {
        rawItemCount = parsed.items.length;
      }
    } catch {
      // Fall back to sanitized envelope
    }

    const needsMigration =
      saved.includes("baseCost") ||
      saved.includes("hotelProfit") ||
      rawItemCount !== restored.items.length;

    if (needsMigration) {
      storage.setItem(
        CART_STORAGE_KEY,
        JSON.stringify({ ...sanitized, expiry: originalExpiry })
      );
    }
  }
  return restored;
}

function createSwitchRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `switch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

interface CartContextType {
  items: CartItem[];
  merchantId: string | null;
  merchantName: string | null;
  pendingSwitch: PendingMerchantSwitch | null;
  addItem: (item: CartItem, merchantId: string, merchantName: string) => AddItemsOutcome;
  addItems: (
    items: CartItem[],
    merchantId: string,
    merchantName: string,
    source?: MerchantSwitchSource
  ) => AddItemsOutcome;
  queueLocationBranchSwitch: (params: {
    targetMerchantId: string;
    targetMerchantName: string;
    validItems: CartItem[];
    removedItems: PendingSwitchRemovedItem[];
    priceChanges: PendingSwitchPriceChange[];
  }) => string | null;
  confirmMerchantSwitch: (requestId: string) => boolean;
  cancelMerchantSwitch: (requestId?: string) => void;
  removeItem: (itemId: string) => void;
  updateQty: (itemId: string, qty: number) => void;
  clearCart: () => void;
  cartDrawerOpen: boolean;
  openCartDrawer: () => void;
  closeCartDrawer: () => void;
  replaceCart: (items: CartItem[], merchantId: string, merchantName: string) => void;
  itemCount: number;
  subTotal: number;
  totalSavings: number;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(cartReducer, INITIAL_CART_STATE);
  const stateRef = useRef<CartState>(state);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);

  // Keep stateRef synchronized after every committed render
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const dispatchSynced = useCallback((action: CartAction) => {
    const prev = stateRef.current;
    const next = cartReducer(prev, action);
    stateRef.current = next;
    dispatch(action);
    return { prev, next };
  }, []);

  // Hydrate from localStorage once on mount without blocking SSR render
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const restored = readAndMigrateCartStorage(window.localStorage, Date.now());
      if (restored) {
        dispatchSynced({
          type: "HYDRATE",
          items: restored.items,
          merchantId: restored.merchantId,
          merchantName: restored.merchantName,
        });
      } else {
        dispatchSynced({
          type: "HYDRATE",
          items: [],
          merchantId: null,
          merchantName: null,
        });
      }
    } catch (e) {
      console.error("Failed to load cart from storage", e);
      dispatchSynced({
        type: "HYDRATE",
        items: [],
        merchantId: null,
        merchantName: null,
      });
    }
  }, [dispatchSynced]);

  // Persist strictly after hydration completes (never serializes pendingSwitch)
  useEffect(() => {
    if (typeof window === "undefined" || !state.hydrated) return;
    try {
      const payload = serializeCartForStorage(state, Date.now());
      if (payload) {
        window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(payload));
      } else {
        window.localStorage.removeItem(CART_STORAGE_KEY);
      }
    } catch (e) {
      console.error("Failed to save cart to storage", e);
    }
  }, [state]);

  const addItems = useCallback(
    (
      incomingItems: CartItem[],
      mId: string,
      mName: string,
      source: MerchantSwitchSource = "single_item"
    ): AddItemsOutcome => {
      const requestId = createSwitchRequestId();
      const nowMs = Date.now();
      const { prev, next } = dispatchSynced({
        type: "ADD_ITEMS",
        items: incomingItems,
        merchantId: mId,
        merchantName: mName,
        source,
        requestId,
        nowMs,
      });

      if (next === prev) return "noop";

      const isSameMerchantMerge =
        prev.items.length > 0 && Boolean(prev.merchantId) && prev.merchantId === mId;
      const isCoalescedPendingSwitch =
        prev.pendingSwitch !== null && prev.pendingSwitch.targetMerchantId === mId;

      const limitSourceItems = isSameMerchantMerge
        ? [...prev.items, ...incomingItems]
        : isCoalescedPendingSwitch && prev.pendingSwitch
          ? [...prev.pendingSwitch.incomingItems, ...incomingItems]
          : incomingItems;

      const limitNotice = formatCartLimitNotice(
        normalizeCartItemsWithLimits(limitSourceItems).adjustment
      );
      if (limitNotice) {
        showToast(limitNotice, "warning");
      }

      if (next.pendingSwitch && next.pendingSwitch.requestId === requestId) {
        return "pending_switch";
      }
      return "added";
    },
    [dispatchSynced]
  );

  const addItem = useCallback(
    (item: CartItem, mId: string, mName: string): AddItemsOutcome => {
      return addItems([item], mId, mName, "single_item");
    },
    [addItems]
  );

  const queueLocationBranchSwitch = useCallback(
    (params: {
      targetMerchantId: string;
      targetMerchantName: string;
      validItems: CartItem[];
      removedItems: PendingSwitchRemovedItem[];
      priceChanges: PendingSwitchPriceChange[];
    }): string | null => {
      const requestId = createSwitchRequestId();
      const nowMs = Date.now();
      const { next } = dispatchSynced({
        type: "QUEUE_LOCATION_BRANCH_SWITCH",
        targetMerchantId: params.targetMerchantId,
        targetMerchantName: params.targetMerchantName,
        validItems: params.validItems,
        removedItems: params.removedItems,
        priceChanges: params.priceChanges,
        requestId,
        nowMs,
      });
      if (next.pendingSwitch && next.pendingSwitch.requestId === requestId) {
        return requestId;
      }
      return null;
    },
    [dispatchSynced]
  );

  const confirmMerchantSwitch = useCallback(
    (requestId: string): boolean => {
      const { prev, next } = dispatchSynced({
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId,
      });
      const confirmed = Boolean(
        prev.pendingSwitch &&
          prev.pendingSwitch.requestId === requestId &&
          next.pendingSwitch === null
      );
      if (confirmed) {
        clearCheckoutSurpriseDraft();
      }
      return confirmed;
    },
    [dispatchSynced]
  );

  const cancelMerchantSwitch = useCallback(
    (requestId?: string) => {
      dispatchSynced({ type: "CANCEL_MERCHANT_SWITCH", requestId });
    },
    [dispatchSynced]
  );

  const removeItem = useCallback(
    (itemId: string) => {
      const { prev, next } = dispatchSynced({ type: "REMOVE_ITEM", itemId });
      if (prev.items.length > 0 && next.items.length === 0) {
        clearCheckoutSurpriseDraft();
      }
    },
    [dispatchSynced]
  );

  const updateQty = useCallback(
    (itemId: string, qty: number) => {
      const targetItem = stateRef.current.items.find((i) => i.itemId === itemId);
      const { prev, next } = dispatchSynced({ type: "UPDATE_QTY", itemId, qty });
      if (prev.items.length > 0 && next.items.length === 0) {
        clearCheckoutSurpriseDraft();
      }
      if (targetItem && Math.floor(Number(qty)) > MAX_CART_ITEM_QTY) {
        const notice = formatCartLimitNotice({
          clampedQtyItems: [
            {
              itemId,
              name: targetItem.name,
              requestedQty: Math.floor(Number(qty)),
              appliedQty: MAX_CART_ITEM_QTY,
            },
          ],
          droppedDistinctItems: [],
        });
        if (notice) showToast(notice, "warning");
      }
    },
    [dispatchSynced]
  );

  const openCartDrawer = useCallback(() => setCartDrawerOpen(true), []);
  const closeCartDrawer = useCallback(() => setCartDrawerOpen(false), []);

  const clearCart = useCallback(() => {
    const { prev } = dispatchSynced({ type: "CLEAR_CART" });
    if (prev.items.length > 0) {
      clearCheckoutSurpriseDraft();
    }
  }, [dispatchSynced]);

  const replaceCart = useCallback(
    (newItems: CartItem[], mId: string, mName: string) => {
      const { prev, next } = dispatchSynced({
        type: "REPLACE_CART",
        items: newItems,
        merchantId: mId,
        merchantName: mName,
      });
      if ((prev.merchantId && prev.merchantId !== mId) || next.items.length === 0) {
        clearCheckoutSurpriseDraft();
      }
      const limitNotice = formatCartLimitNotice(
        normalizeCartItemsWithLimits(newItems).adjustment
      );
      if (limitNotice) {
        showToast(limitNotice, "warning");
      }
    },
    [dispatchSynced]
  );

  const itemCount = countTotalItems(state.items);
  const subTotal = state.items.reduce((sum, i) => sum + i.ourPrice * i.qty, 0);
  const totalSavings = computeCartDirectSavings(state.items);

  return (
    <CartContext.Provider
      value={{
        items: state.items,
        merchantId: state.merchantId,
        merchantName: state.merchantName,
        pendingSwitch: state.pendingSwitch,
        addItem,
        addItems,
        queueLocationBranchSwitch,
        confirmMerchantSwitch,
        cancelMerchantSwitch,
        removeItem,
        updateQty,
        clearCart,
        replaceCart,
        cartDrawerOpen,
        openCartDrawer,
        closeCartDrawer,
        itemCount,
        subTotal,
        totalSavings,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used within CartProvider");
  return ctx;
}
