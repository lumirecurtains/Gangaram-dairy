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

export const CART_STORAGE_KEY = "gangaram_cart";
export const CART_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface CartItem {
  itemId: string;
  name: string;
  ourPrice: number;
  aggregatorPrice: number | null;
  baseCost: number;
  hotelProfit: number;
  qty: number;
  imageUrl?: string;
  veg?: boolean;
}

export type MerchantSwitchSource =
  | "single_item"
  | "craving_pair"
  | "reorder"
  | "location_switch";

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

function normalizeQty(rawQty: unknown): number {
  const n = Math.floor(Number(rawQty));
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/**
 * Normalizes quantities to integers >= 1 and merges duplicate itemIds
 * within a batch by summing their quantities.
 */
export function normalizeCartItems(rawItems: ReadonlyArray<CartItem>): CartItem[] {
  const merged: CartItem[] = [];
  const indexById = new Map<string, number>();

  for (const item of rawItems) {
    if (!item || typeof item.itemId !== "string" || !item.itemId.trim()) continue;
    const qty = normalizeQty(item.qty);
    const existingIdx = indexById.get(item.itemId);
    if (existingIdx !== undefined) {
      const prev = merged[existingIdx];
      merged[existingIdx] = {
        ...prev,
        ...item,
        qty: prev.qty + qty,
        veg: item.veg !== undefined ? item.veg : prev.veg,
        imageUrl: item.imageUrl !== undefined ? item.imageUrl : prev.imageUrl,
      };
    } else {
      indexById.set(item.itemId, merged.length);
      merged.push({ ...item, qty });
    }
  }

  return merged;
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
      const saved = window.localStorage.getItem(CART_STORAGE_KEY);
      const restored = deserializeCartFromStorage(saved, Date.now());
      if (restored) {
        dispatchSynced({
          type: "HYDRATE",
          items: restored.items,
          merchantId: restored.merchantId,
          merchantName: restored.merchantName,
        });
      } else {
        if (saved !== null) {
          window.localStorage.removeItem(CART_STORAGE_KEY);
        }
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
      return Boolean(
        prev.pendingSwitch &&
          prev.pendingSwitch.requestId === requestId &&
          next.pendingSwitch === null
      );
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
      dispatchSynced({ type: "REMOVE_ITEM", itemId });
    },
    [dispatchSynced]
  );

  const updateQty = useCallback(
    (itemId: string, qty: number) => {
      dispatchSynced({ type: "UPDATE_QTY", itemId, qty });
    },
    [dispatchSynced]
  );

  const openCartDrawer = useCallback(() => setCartDrawerOpen(true), []);
  const closeCartDrawer = useCallback(() => setCartDrawerOpen(false), []);

  const clearCart = useCallback(() => {
    dispatchSynced({ type: "CLEAR_CART" });
  }, [dispatchSynced]);

  const replaceCart = useCallback(
    (newItems: CartItem[], mId: string, mName: string) => {
      dispatchSynced({
        type: "REPLACE_CART",
        items: newItems,
        merchantId: mId,
        merchantName: mName,
      });
    },
    [dispatchSynced]
  );

  const itemCount = countTotalItems(state.items);
  const subTotal = state.items.reduce((sum, i) => sum + i.ourPrice * i.qty, 0);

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
