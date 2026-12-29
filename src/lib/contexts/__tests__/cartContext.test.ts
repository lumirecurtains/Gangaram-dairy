import { describe, it, expect } from "vitest";
import {
  CART_EXPIRY_MS,
  CART_STORAGE_KEY,
  INITIAL_CART_STATE,
  MAX_CART_DISTINCT_ITEMS,
  MAX_CART_ITEM_QTY,
  cartReducer,
  deserializeCartFromStorage,
  formatCartLimitNotice,
  normalizeCartItems,
  normalizeCartItemsWithLimits,
  serializeCartForStorage,
  type CartItem,
  type CartState,
} from "@/lib/contexts/CartContext";

function makeItem(overrides: Partial<CartItem> & { itemId: string; name: string }): CartItem {
  return {
    ourPrice: 120,
    aggregatorPrice: 160,
    baseCost: 60,
    hotelProfit: 60,
    qty: 1,
    veg: true,
    ...overrides,
  };
}

const ITEM_A1 = makeItem({ itemId: "a1", name: "Paneer Tikka", ourPrice: 200 });
const ITEM_A2 = makeItem({ itemId: "a2", name: "Butter Naan", ourPrice: 50, qty: 2 });
const ITEM_B1 = makeItem({ itemId: "b1", name: "Masala Dosa", ourPrice: 140 });
const ITEM_B2 = makeItem({ itemId: "b2", name: "Filter Coffee", ourPrice: 60, veg: true });
const ITEM_C1 = makeItem({ itemId: "c1", name: "Chicken Biryani", ourPrice: 260, veg: false });

describe("Batch 4 — CartContext pure reducer, merchant-switch lifecycle & storage", () => {
  describe("normalizeCartItems & empty/same-merchant additions", () => {
    it("normalizes quantities to integers >= 1, merges duplicate itemIds, and drops blank IDs", () => {
      const normalized = normalizeCartItems([
        makeItem({ itemId: "a1", name: "Paneer", qty: 0 }),
        makeItem({ itemId: "a1", name: "Paneer", qty: 2.9 }),
        makeItem({ itemId: "  ", name: "Bad", qty: 1 }),
        makeItem({ itemId: "a2", name: "Naan", qty: -5 }),
      ]);

      expect(normalized).toHaveLength(2);
      expect(normalized[0].itemId).toBe("a1");
      expect(normalized[0].qty).toBe(3); // 1 + 2
      expect(normalized[1].itemId).toBe("a2");
      expect(normalized[1].qty).toBe(1);
    });

    it("adds immediately to an empty cart and preserves veg metadata", () => {
      const next = cartReducer(INITIAL_CART_STATE, {
        type: "ADD_ITEMS",
        items: [ITEM_A1],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "single_item",
        requestId: "req-1",
        nowMs: 1000,
      });

      expect(next.merchantId).toBe("m-a");
      expect(next.merchantName).toBe("Merchant A");
      expect(next.pendingSwitch).toBeNull();
      expect(next.items).toEqual([ITEM_A1]);
    });

    it("merges quantities on same-merchant additions and accumulates sequential same-tick adds", () => {
      let state = INITIAL_CART_STATE;
      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [ITEM_A1],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "single_item",
        requestId: "req-1",
        nowMs: 1000,
      });
      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [ITEM_A2],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "single_item",
        requestId: "req-2",
        nowMs: 1001,
      });
      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [{ ...ITEM_A1, qty: 2 }],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "single_item",
        requestId: "req-3",
        nowMs: 1002,
      });

      expect(state.pendingSwitch).toBeNull();
      expect(state.items).toHaveLength(2);
      expect(state.items.find((i) => i.itemId === "a1")?.qty).toBe(3);
      expect(state.items.find((i) => i.itemId === "a2")?.qty).toBe(2);
    });
  });

  describe("different-merchant pendingSwitch, coalescing, supersession & requestId safety", () => {
    function stateWithMerchantA(): CartState {
      return cartReducer(INITIAL_CART_STATE, {
        type: "ADD_ITEMS",
        items: [ITEM_A1, ITEM_A2],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "single_item",
        requestId: "req-a",
        nowMs: 1000,
      });
    }

    it("preserves existing cart untouched and queues pendingSwitch for a different merchant", () => {
      const base = stateWithMerchantA();
      const next = cartReducer(base, {
        type: "ADD_ITEMS",
        items: [ITEM_B1],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "single_item",
        requestId: "req-b1",
        nowMs: 2000,
      });

      // Existing cart is completely preserved
      expect(next.merchantId).toBe("m-a");
      expect(next.merchantName).toBe("Merchant A");
      expect(next.items).toEqual(base.items);

      // Pending switch captures existing + incoming details
      expect(next.pendingSwitch).toEqual({
        requestId: "req-b1",
        source: "single_item",
        targetMerchantId: "m-b",
        targetMerchantName: "Merchant B",
        incomingItems: [ITEM_B1],
        existingMerchantId: "m-a",
        existingMerchantName: "Merchant A",
        existingItemCount: 3, // a1 (1) + a2 (2)
        createdAtMs: 2000,
      });
    });

    it("coalesces same-tick addItem(B1, B) + addItem(B2, B), advances requestId, rejects stale confirm, and is idempotent on double confirm", () => {
      let state = stateWithMerchantA();

      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [ITEM_B1],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "single_item",
        requestId: "req-b1",
        nowMs: 2000,
      });
      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [ITEM_B2],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "single_item",
        requestId: "req-b2",
        nowMs: 2001,
      });

      expect(state.pendingSwitch?.requestId).toBe("req-b2");
      expect(state.pendingSwitch?.incomingItems.map((i) => i.itemId)).toEqual(["b1", "b2"]);

      // Stale req-b1 confirm must be a strict no-op
      const afterStale = cartReducer(state, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-b1",
      });
      expect(afterStale).toBe(state);
      expect(afterStale.merchantId).toBe("m-a");

      // Matching req-b2 confirm replaces cart with both coalesced items
      const afterConfirm = cartReducer(state, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-b2",
      });
      expect(afterConfirm.merchantId).toBe("m-b");
      expect(afterConfirm.merchantName).toBe("Merchant B");
      expect(afterConfirm.pendingSwitch).toBeNull();
      expect(afterConfirm.items.map((i) => i.itemId)).toEqual(["b1", "b2"]);

      // Double confirmation with req-b2 is a strict no-op (zero duplication)
      const afterDoubleConfirm = cartReducer(afterConfirm, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-b2",
      });
      expect(afterDoubleConfirm).toBe(afterConfirm);
      expect(afterDoubleConfirm.items).toHaveLength(2);
    });

    it("handles atomic two-item Together craving pair without losing item #1", () => {
      const base = stateWithMerchantA();
      const pending = cartReducer(base, {
        type: "ADD_ITEMS",
        items: [ITEM_B1, ITEM_B2],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "craving_pair",
        requestId: "req-pair",
        nowMs: 2500,
      });

      expect(pending.merchantId).toBe("m-a");
      expect(pending.pendingSwitch?.source).toBe("craving_pair");
      expect(pending.pendingSwitch?.incomingItems).toEqual([ITEM_B1, ITEM_B2]);

      const confirmed = cartReducer(pending, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-pair",
      });
      expect(confirmed.merchantId).toBe("m-b");
      expect(confirmed.items).toEqual([ITEM_B1, ITEM_B2]);
      expect(confirmed.pendingSwitch).toBeNull();
    });

    it("supersedes B with C on rapid A -> B -> C switching and ignores stale B confirm", () => {
      let state = stateWithMerchantA();
      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [ITEM_B1],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "single_item",
        requestId: "req-b",
        nowMs: 2000,
      });
      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [ITEM_C1],
        merchantId: "m-c",
        merchantName: "Merchant C",
        source: "single_item",
        requestId: "req-c",
        nowMs: 2100,
      });

      expect(state.pendingSwitch?.targetMerchantId).toBe("m-c");
      expect(state.pendingSwitch?.requestId).toBe("req-c");
      expect(state.pendingSwitch?.incomingItems).toEqual([ITEM_C1]);

      // Stale B confirm is ignored
      const staleB = cartReducer(state, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-b",
      });
      expect(staleB).toBe(state);

      // C confirm succeeds
      const confirmedC = cartReducer(state, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-c",
      });
      expect(confirmedC.merchantId).toBe("m-c");
      expect(confirmedC.items).toEqual([ITEM_C1]);
    });

    it("preserves original cart byte-for-byte on CANCEL_MERCHANT_SWITCH and ignores mismatched requestId cancel", () => {
      const base = stateWithMerchantA();
      const pending = cartReducer(base, {
        type: "ADD_ITEMS",
        items: [ITEM_B1],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "single_item",
        requestId: "req-b",
        nowMs: 2000,
      });

      const wrongCancel = cartReducer(pending, {
        type: "CANCEL_MERCHANT_SWITCH",
        requestId: "req-other",
      });
      expect(wrongCancel).toBe(pending);

      const cancelled = cartReducer(pending, {
        type: "CANCEL_MERCHANT_SWITCH",
        requestId: "req-b",
      });
      expect(cancelled.pendingSwitch).toBeNull();
      expect(cancelled.merchantId).toBe(base.merchantId);
      expect(cancelled.merchantName).toBe(base.merchantName);
      expect(cancelled.items).toEqual(base.items);
    });

    it("unconditionally invalidates pendingSwitch on UPDATE_QTY, REMOVE_ITEM, CLEAR_CART, and REPLACE_CART", () => {
      const pendingState = cartReducer(stateWithMerchantA(), {
        type: "ADD_ITEMS",
        items: [ITEM_B1],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "single_item",
        requestId: "req-b",
        nowMs: 2000,
      });

      const afterUpdateQty = cartReducer(pendingState, {
        type: "UPDATE_QTY",
        itemId: "a1",
        qty: 3,
      });
      expect(afterUpdateQty.pendingSwitch).toBeNull();
      expect(afterUpdateQty.items.find((i) => i.itemId === "a1")?.qty).toBe(3);

      const afterZeroQty = cartReducer(
        cartReducer(pendingState, { type: "REMOVE_ITEM", itemId: "a2" }),
        { type: "UPDATE_QTY", itemId: "a1", qty: 0 }
      );
      expect(afterZeroQty.items).toEqual([]);
      expect(afterZeroQty.merchantId).toBeNull();
      expect(afterZeroQty.pendingSwitch).toBeNull();

      const afterRemove = cartReducer(pendingState, {
        type: "REMOVE_ITEM",
        itemId: "a1",
      });
      expect(afterRemove.pendingSwitch).toBeNull();
      expect(afterRemove.items.map((i) => i.itemId)).toEqual(["a2"]);

      const afterClear = cartReducer(pendingState, { type: "CLEAR_CART" });
      expect(afterClear.pendingSwitch).toBeNull();
      expect(afterClear.items).toEqual([]);
      expect(afterClear.merchantId).toBeNull();

      const afterReplace = cartReducer(pendingState, {
        type: "REPLACE_CART",
        items: [ITEM_C1],
        merchantId: "m-c",
        merchantName: "Merchant C",
      });
      expect(afterReplace.pendingSwitch).toBeNull();
      expect(afterReplace.merchantId).toBe("m-c");

      // Confirming the invalidated req-b after any mutation must be a no-op
      expect(
        cartReducer(afterUpdateQty, { type: "CONFIRM_MERCHANT_SWITCH", requestId: "req-b" })
      ).toBe(afterUpdateQty);
    });
  });

  describe("gangaram_cart 24-hour localStorage schema & legacy hydration", () => {
    it("serializes exact { items, merchantId, merchantName, expiry } schema without pendingSwitch", () => {
      expect(CART_STORAGE_KEY).toBe("gangaram_cart");
      expect(CART_EXPIRY_MS).toBe(24 * 60 * 60 * 1000);

      const now = 1_700_000_000_000;
      const stateWithPending = cartReducer(
        cartReducer(INITIAL_CART_STATE, {
          type: "ADD_ITEMS",
          items: [ITEM_A1],
          merchantId: "m-a",
          merchantName: "Merchant A",
          source: "single_item",
          requestId: "req-a",
          nowMs: now,
        }),
        {
          type: "ADD_ITEMS",
          items: [ITEM_B1],
          merchantId: "m-b",
          merchantName: "Merchant B",
          source: "single_item",
          requestId: "req-b",
          nowMs: now + 10,
        }
      );

      const payload = serializeCartForStorage(stateWithPending, now);
      expect(payload).toEqual({
        items: [ITEM_A1],
        merchantId: "m-a",
        merchantName: "Merchant A",
        expiry: now + CART_EXPIRY_MS,
      });
      expect(Object.keys(payload!).sort()).toEqual([
        "expiry",
        "items",
        "merchantId",
        "merchantName",
      ]);
      expect("pendingSwitch" in (payload as unknown as Record<string, unknown>)).toBe(false);

      // Empty cart serializes to null
      expect(serializeCartForStorage(INITIAL_CART_STATE, now)).toBeNull();
    });

    it("hydrates legacy items lacking `veg`, rejects expired payloads, and never overwrites items added pre-hydration", () => {
      const now = 1_700_000_000_000;
      const legacyJson = JSON.stringify({
        items: [
          {
            itemId: "legacy-1",
            name: "Classic Lassi",
            ourPrice: 70,
            aggregatorPrice: 90,
            baseCost: 30,
            hotelProfit: 40,
            qty: 2,
          },
        ],
        merchantId: "m-a",
        merchantName: "Gangaram Dairy",
        expiry: now + 60_000,
      });

      const restored = deserializeCartFromStorage(legacyJson, now);
      expect(restored).not.toBeNull();
      expect(restored?.items[0].itemId).toBe("legacy-1");
      expect(restored?.items[0].veg).toBeUndefined();

      // Expired payload rejected
      const expired = deserializeCartFromStorage(legacyJson, now + 60_001);
      expect(expired).toBeNull();

      // Malformed JSON rejected
      expect(deserializeCartFromStorage("{bad-json", now)).toBeNull();

      // Hydrate into empty state
      const hydrated = cartReducer(INITIAL_CART_STATE, {
        type: "HYDRATE",
        items: restored!.items,
        merchantId: restored!.merchantId,
        merchantName: restored!.merchantName,
      });
      expect(hydrated.hydrated).toBe(true);
      expect(hydrated.items).toHaveLength(1);

      // Hydrate must NOT overwrite items added before hydration finished
      const preAdded = cartReducer(INITIAL_CART_STATE, {
        type: "ADD_ITEMS",
        items: [ITEM_B1],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "single_item",
        requestId: "req-1",
        nowMs: now,
      });
      const hydratedAfterAdd = cartReducer(preAdded, {
        type: "HYDRATE",
        items: restored!.items,
        merchantId: restored!.merchantId,
        merchantName: restored!.merchantName,
      });
      expect(hydratedAfterAdd.hydrated).toBe(true);
      expect(hydratedAfterAdd.merchantId).toBe("m-b");
      expect(hydratedAfterAdd.items).toEqual([ITEM_B1]);
    });
  });

  describe("TWP-002 — Cart resource limits (99 qty / 50 distinct) & room_checkout switch safety", () => {
    it("enforces MAX_CART_ITEM_QTY = 99 across normalizeCartItems, ADD_ITEMS, REPLACE_CART, and UPDATE_QTY", () => {
      expect(MAX_CART_ITEM_QTY).toBe(99);
      expect(MAX_CART_DISTINCT_ITEMS).toBe(50);

      // normalizeCartItems clamps individual and merged quantities
      const normalized = normalizeCartItems([
        makeItem({ itemId: "a1", name: "Paneer Tikka", qty: 70 }),
        makeItem({ itemId: "a1", name: "Paneer Tikka", qty: 50 }),
        makeItem({ itemId: "a2", name: "Naan", qty: 150 }),
      ]);
      expect(normalized.find((i) => i.itemId === "a1")?.qty).toBe(99);
      expect(normalized.find((i) => i.itemId === "a2")?.qty).toBe(99);

      // Same-merchant ADD_ITEMS merge clamps at 99
      let state = cartReducer(INITIAL_CART_STATE, {
        type: "ADD_ITEMS",
        items: [makeItem({ itemId: "a1", name: "Paneer Tikka", qty: 60 })],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "room_checkout",
        requestId: "req-1",
        nowMs: 1000,
      });
      state = cartReducer(state, {
        type: "ADD_ITEMS",
        items: [makeItem({ itemId: "a1", name: "Paneer Tikka", qty: 60 })],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "room_checkout",
        requestId: "req-2",
        nowMs: 1001,
      });
      expect(state.items[0].qty).toBe(99);

      // UPDATE_QTY clamps at 99
      const updated = cartReducer(state, {
        type: "UPDATE_QTY",
        itemId: "a1",
        qty: 250,
      });
      expect(updated.items[0].qty).toBe(99);

      // REPLACE_CART clamps at 99
      const replaced = cartReducer(updated, {
        type: "REPLACE_CART",
        items: [makeItem({ itemId: "b1", name: "Dosa", qty: 120 })],
        merchantId: "m-b",
        merchantName: "Merchant B",
      });
      expect(replaced.items[0].qty).toBe(99);
    });

    it("enforces MAX_CART_DISTINCT_ITEMS = 50 across normalizeCartItems, ADD_ITEMS, and REPLACE_CART and formats clamp notices", () => {
      const fiftyFive = Array.from({ length: 55 }, (_, i) =>
        makeItem({ itemId: `item-${i + 1}`, name: `Dish ${i + 1}`, qty: i === 0 ? 120 : 1 })
      );

      const { items, adjustment } = normalizeCartItemsWithLimits(fiftyFive);
      expect(items).toHaveLength(50);
      expect(items[0].qty).toBe(99);
      expect(adjustment.clampedQtyItems).toHaveLength(1);
      expect(adjustment.droppedDistinctItems).toHaveLength(5);

      const combinedNotice = formatCartLimitNotice(adjustment);
      expect(combinedNotice).toContain("99");
      expect(combinedNotice).toContain("50");
      expect(combinedNotice).toContain("5 extra items");

      const qtyOnlyNotice = formatCartLimitNotice({
        clampedQtyItems: [{ itemId: "a1", name: "Paneer", requestedQty: 120, appliedQty: 99 }],
        droppedDistinctItems: [],
      });
      expect(qtyOnlyNotice).toContain("99");
      expect(qtyOnlyNotice).toContain("Paneer");

      const distinctOnlyNotice = formatCartLimitNotice({
        clampedQtyItems: [],
        droppedDistinctItems: [{ itemId: "i51", name: "Extra Dish" }],
      });
      expect(distinctOnlyNotice).toContain("50 distinct items");
      expect(distinctOnlyNotice).toContain("1 extra item");

      expect(
        formatCartLimitNotice({ clampedQtyItems: [], droppedDistinctItems: [] })
      ).toBeNull();

      // Same-merchant ADD_ITEMS merge caps total distinct items at 50
      const base50 = cartReducer(INITIAL_CART_STATE, {
        type: "REPLACE_CART",
        items: fiftyFive.slice(0, 50),
        merchantId: "m-a",
        merchantName: "Merchant A",
      });
      const merged = cartReducer(base50, {
        type: "ADD_ITEMS",
        items: [makeItem({ itemId: "item-51", name: "Overflow Dish", qty: 1 })],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "room_checkout",
        requestId: "req-overflow",
        nowMs: 2000,
      });
      expect(merged.items).toHaveLength(50);
      expect(merged.items.some((i) => i.itemId === "item-51")).toBe(false);
    });

    it("handles room_checkout same-merchant merge and cross-merchant pendingSwitch confirm & cancel", () => {
      const existingA = cartReducer(INITIAL_CART_STATE, {
        type: "ADD_ITEMS",
        items: [ITEM_A1],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "single_item",
        requestId: "req-init",
        nowMs: 1000,
      });

      // Same-merchant room_checkout merges cleanly
      const mergedSame = cartReducer(existingA, {
        type: "ADD_ITEMS",
        items: [ITEM_A1, ITEM_A2],
        merchantId: "m-a",
        merchantName: "Merchant A",
        source: "room_checkout",
        requestId: "req-room-same",
        nowMs: 1500,
      });
      expect(mergedSame.pendingSwitch).toBeNull();
      expect(mergedSame.items.find((i) => i.itemId === "a1")?.qty).toBe(2);
      expect(mergedSame.items.find((i) => i.itemId === "a2")?.qty).toBe(2);

      // Cross-merchant room_checkout queues pendingSwitch and preserves existing cart
      const pendingCross = cartReducer(existingA, {
        type: "ADD_ITEMS",
        items: [ITEM_B1, ITEM_B2],
        merchantId: "m-b",
        merchantName: "Merchant B",
        source: "room_checkout",
        requestId: "req-room-cross",
        nowMs: 2000,
      });
      expect(pendingCross.merchantId).toBe("m-a");
      expect(pendingCross.items).toEqual([ITEM_A1]);
      expect(pendingCross.pendingSwitch?.source).toBe("room_checkout");
      expect(pendingCross.pendingSwitch?.incomingItems).toEqual([ITEM_B1, ITEM_B2]);

      // Cancel preserves existing cart untouched
      const cancelled = cartReducer(pendingCross, {
        type: "CANCEL_MERCHANT_SWITCH",
        requestId: "req-room-cross",
      });
      expect(cancelled.merchantId).toBe("m-a");
      expect(cancelled.items).toEqual([ITEM_A1]);
      expect(cancelled.pendingSwitch).toBeNull();

      // Confirm switches cart to Merchant B items
      const confirmed = cartReducer(pendingCross, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-room-cross",
      });
      expect(confirmed.merchantId).toBe("m-b");
      expect(confirmed.merchantName).toBe("Merchant B");
      expect(confirmed.items).toEqual([ITEM_B1, ITEM_B2]);
      expect(confirmed.pendingSwitch).toBeNull();
    });
  });
});
