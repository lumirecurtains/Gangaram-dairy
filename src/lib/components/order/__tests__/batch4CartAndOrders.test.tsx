import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  INITIAL_CART_STATE,
  cartReducer,
  type CartItem,
  type PendingMerchantSwitch,
} from "@/lib/contexts/CartContext";
import { MerchantSwitchModalView } from "@/lib/components/cart/MerchantSwitchModal";
import { CartItemRow } from "@/lib/components/cart/CartItem";
import { CartDrawer } from "@/lib/components/cart/CartDrawer";
import CartPage from "@/app/cart/page";
import MyOrdersPage from "@/app/orders/page";
import CheckoutPage from "@/app/checkout/page";
import {
  CustomerOrderCard,
  formatReorderFeedback,
  revalidateOrderItemsForReorder,
} from "@/lib/components/order/CustomerOrderCard";
import type { Order } from "@/lib/firestoreSchema";
import type { TogetherMenuItem } from "@/lib/together/togetherHelpers";

const mockAddItem = vi.fn(() => "added");
const mockAddItems = vi.fn(() => "added");
const mockRemoveItem = vi.fn();
const mockUpdateQty = vi.fn();
const mockClearCart = vi.fn();
const mockRouterPush = vi.fn();

const mockCartState = {
  items: [] as CartItem[],
  merchantId: null as string | null,
  merchantName: null as string | null,
  pendingSwitch: null as PendingMerchantSwitch | null,
  addItem: mockAddItem,
  addItems: mockAddItems,
  confirmMerchantSwitch: vi.fn(() => true),
  cancelMerchantSwitch: vi.fn(),
  removeItem: mockRemoveItem,
  updateQty: mockUpdateQty,
  clearCart: mockClearCart,
  replaceCart: vi.fn(),
  cartDrawerOpen: false,
  openCartDrawer: vi.fn(),
  closeCartDrawer: vi.fn(),
  itemCount: 0,
  subTotal: 0,
};

const mockAuthState = {
  user: { uid: "u-1", displayName: "Asha", phoneNumber: "+919999999999" } as {
    uid: string;
    displayName: string;
    phoneNumber: string;
  } | null,
  claims: null,
  claimsReady: true,
  loading: false,
  logout: vi.fn(),
};

vi.mock("@/lib/contexts", () => ({
  useAuth: () => mockAuthState,
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useCart: () => mockCartState,
  useLocation: () => ({
    status: "unset",
    location: null,
    resolvedBranch: null,
    reason: null,
    errorMessage: null,
    hydrated: true,
    pendingBranchSwitch: null,
    selectLocation: vi.fn(),
    selectPincode: vi.fn(),
    selectGpsLocation: vi.fn(),
    selectSavedAddress: vi.fn(),
    retryResolution: vi.fn(),
    clearLocation: vi.fn(),
    stageBranchSwitch: vi.fn(),
    confirmBranchSwitch: vi.fn(),
    cancelBranchSwitch: vi.fn(),
  }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

vi.mock("@/lib/contexts/CartContext", async () => {
  const actual = await vi.importActual<typeof import("@/lib/contexts/CartContext")>(
    "@/lib/contexts/CartContext"
  );
  return {
    ...actual,
    useCart: () => mockCartState,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush, replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/orders",
  useParams: () => ({ id: "order-123" }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    sizes,
    className,
  }: {
    src: string;
    alt: string;
    sizes?: string;
    className?: string;
  }) =>
    React.createElement("img", {
      src,
      alt,
      "data-next-image": "true",
      sizes,
      className,
    }),
}));

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  setDoc: vi.fn(),
}));

function makeOrder(overrides: Partial<Order & { id: string }> = {}): Order & { id: string } {
  return {
    id: "ord-00001234",
    userId: "u-1",
    merchantId: "m-1",
    customerName: "Asha",
    customerPhone: "+919999999999",
    items: [
      {
        itemId: "item-1",
        name: "Paneer Tikka",
        ourPrice: 200,
        aggregatorPrice: 250,
        baseCost: 100,
        hotelProfit: 100,
        qty: 1,
      },
    ],
    itemTotal: 200,
    deliveryFee: 30,
    discount: 0,
    grandTotal: 230,
    status: "delivered",
    deliveryAddress: {
      flat: "12B",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
    },
    createdAt: { seconds: 1700000000 } as unknown as Order["createdAt"],
    updatedAt: { seconds: 1700000000 } as unknown as Order["updatedAt"],
    ...overrides,
  } as Order & { id: string };
}

describe("Batch 4 — Reorder validation, MerchantSwitchModal, Cart UI & Orders/A11y", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCartState.items = [];
    mockCartState.merchantId = null;
    mockCartState.merchantName = null;
    mockCartState.itemCount = 0;
    mockCartState.subTotal = 0;
    mockAuthState.user = {
      uid: "u-1",
      displayName: "Asha",
      phoneNumber: "+919999999999",
    };
  });

  describe("revalidateOrderItemsForReorder & formatReorderFeedback", () => {
    const liveMenu: TogetherMenuItem[] = [
      {
        id: "item-live-repriced",
        name: "Shahi Paneer",
        category: "Mains",
        ourPrice: 240,
        aggregatorPrice: 300,
        isAvailable: true,
        veg: true,
        imageUrl: "https://cdn.example.com/paneer.jpg",
      },
      {
        id: "item-oos",
        name: "Samosa",
        category: "Snacks",
        ourPrice: 30,
        isAvailable: false,
        veg: true,
      },
      {
        id: "item-untrusted",
        name: "Broken Pricing Dish",
        category: "Mains",
        ourPrice: -15,
        isAvailable: true,
        veg: false,
      },
      {
        id: "item-nan-price",
        name: "NaN Pricing Dish",
        category: "Mains",
        ourPrice: Number.NaN,
        isAvailable: true,
        veg: true,
      },
      {
        id: "item-inf-price",
        name: "Infinite Pricing Dish",
        category: "Mains",
        ourPrice: Number.POSITIVE_INFINITY,
        isAvailable: true,
        veg: true,
      },
    ];

    it("handles deleted, out-of-stock, repriced, missing-itemId legacy, and invalid-price items without requiring private cost fields", () => {
      const result = revalidateOrderItemsForReorder(
        [
          { itemId: "item-live-repriced", name: "Shahi Paneer", qty: 2, ourPrice: 210 },
          { itemId: "item-oos", name: "Samosa", qty: 1, ourPrice: 30 },
          { itemId: "item-deleted", name: "Old Special", qty: 1, ourPrice: 99 },
          { itemId: undefined, name: "Legacy Mithai", qty: 1, ourPrice: 80 },
          { itemId: "  ", name: "Blank ID Item", qty: 1, ourPrice: 50 },
          { itemId: "item-untrusted", name: "Broken Pricing Dish", qty: 1, ourPrice: 150 },
          { itemId: "item-nan-price", name: "NaN Pricing Dish", qty: 1, ourPrice: 100 },
          { itemId: "item-inf-price", name: "Infinite Pricing Dish", qty: 1, ourPrice: 100 },
        ],
        liveMenu
      );

      expect(result.validItems).toHaveLength(1);
      expect(result.validItems[0]).toMatchObject({
        itemId: "item-live-repriced",
        name: "Shahi Paneer",
        ourPrice: 240, // updated to live price
        qty: 2,
        veg: true,
      });
      expect("baseCost" in (result.validItems[0] as unknown as Record<string, unknown>)).toBe(false);
      expect("hotelProfit" in (result.validItems[0] as unknown as Record<string, unknown>)).toBe(false);

      expect(result.priceChanges).toEqual([
        { itemId: "item-live-repriced", name: "Shahi Paneer", oldPrice: 210, newPrice: 240 },
      ]);

      expect(result.removedItems.map((r) => r.name)).toEqual([
        "Legacy Mithai",
        "Blank ID Item",
        "Broken Pricing Dish",
        "NaN Pricing Dish",
        "Infinite Pricing Dish",
        "Samosa",
        "Old Special",
      ]);
      expect(result.removedItems[0].reason).toContain("Legacy");
      expect(result.removedItems[2].reason).toContain("Live pricing unavailable");

      const feedback = formatReorderFeedback(result);
      expect(feedback.type).toBe("success");
      expect(feedback.message).toContain("7 unavailable skipped");
      expect(feedback.message).toContain("1 updated to live price");
    });

    it("returns zero valid items and an error message on total reorder failure without mutating cart", () => {
      const result = revalidateOrderItemsForReorder(
        [
          { itemId: "item-oos", name: "Samosa", qty: 1, ourPrice: 30 },
          { itemId: "item-deleted", name: "Old Special", qty: 1, ourPrice: 99 },
          { itemId: undefined, name: "Legacy Item", qty: 1, ourPrice: 60 },
        ],
        liveMenu
      );

      expect(result.validItems).toEqual([]);
      expect(result.removedItems).toHaveLength(3);

      const feedback = formatReorderFeedback(result);
      expect(feedback.type).toBe("error");
      expect(feedback.message).toContain("Cannot reorder");
    });

    it("routes different-merchant reorder through pendingSwitch modal instead of overwriting cart", () => {
      const existingCart = cartReducer(INITIAL_CART_STATE, {
        type: "ADD_ITEMS",
        items: [
          {
            itemId: "cur-1",
            name: "Current Dish",
            ourPrice: 100,
            aggregatorPrice: null,
            qty: 1,
            veg: true,
          },
        ],
        merchantId: "m-current",
        merchantName: "Current Kitchen",
        source: "single_item",
        requestId: "req-init",
        nowMs: 1000,
      });

      const validated = revalidateOrderItemsForReorder(
        [{ itemId: "item-live-repriced", name: "Shahi Paneer", qty: 1, ourPrice: 210 }],
        liveMenu
      );

      const pending = cartReducer(existingCart, {
        type: "ADD_ITEMS",
        items: validated.validItems,
        merchantId: "m-other",
        merchantName: "Other Restaurant",
        source: "reorder",
        requestId: "req-reorder",
        nowMs: 2000,
      });

      expect(pending.merchantId).toBe("m-current");
      expect(pending.pendingSwitch?.source).toBe("reorder");
      expect(pending.pendingSwitch?.targetMerchantName).toBe("Other Restaurant");

      // Cancel preserves existing cart
      const kept = cartReducer(pending, {
        type: "CANCEL_MERCHANT_SWITCH",
        requestId: "req-reorder",
      });
      expect(kept.merchantId).toBe("m-current");
      expect(kept.items[0].itemId).toBe("cur-1");

      // Confirm replaces with live validated items
      const switched = cartReducer(pending, {
        type: "CONFIRM_MERCHANT_SWITCH",
        requestId: "req-reorder",
      });
      expect(switched.merchantId).toBe("m-other");
      expect(switched.items[0].ourPrice).toBe(240);
    });
  });

  describe("MerchantSwitchModalView, CartItemRow, CartDrawer & CartPage markup", () => {
    it("renders MerchantSwitchModalView with restaurant info and 44px Keep/Start Fresh buttons, and empty when null", () => {
      const emptyHtml = renderToStaticMarkup(
        React.createElement(MerchantSwitchModalView, {
          pendingSwitch: null,
          onCancel: vi.fn(),
          onConfirm: vi.fn(),
        })
      );
      expect(emptyHtml).toBe("");

      const modalHtml = renderToStaticMarkup(
        React.createElement(MerchantSwitchModalView, {
          pendingSwitch: {
            requestId: "req-1",
            source: "craving_pair",
            targetMerchantId: "m-b",
            targetMerchantName: "Spicy Bites",
            incomingItems: [
              {
                itemId: "b1",
                name: "Veg Biryani",
                ourPrice: 180,
                aggregatorPrice: null,
                qty: 1,
                veg: true,
              },
              {
                itemId: "b2",
                name: "Raita",
                ourPrice: 40,
                aggregatorPrice: null,
                qty: 1,
                veg: true,
              },
            ],
            existingMerchantId: "m-a",
            existingMerchantName: "Gangaram Dairy",
            existingItemCount: 3,
            createdAtMs: 1000,
          },
          onCancel: vi.fn(),
          onConfirm: vi.fn(),
        })
      );

      expect(modalHtml).toContain("Replace cart items?");
      expect(modalHtml).toContain("3 items");
      expect(modalHtml).toContain("Gangaram Dairy");
      expect(modalHtml).toContain("Spicy Bites");
      expect(modalHtml).toContain("1x Veg Biryani, 1x Raita");
      expect(modalHtml).toContain("Keep Current Cart");
      expect(modalHtml).toContain("Start Fresh");
      expect(modalHtml).toContain("min-h-[44px]");
      expect(modalHtml).toContain('type="button"');
    });

    it("renders CartItemRow with relative 56x56 SafeFoodImage container, fallback safety, and 44px stepper buttons", () => {
      const html = renderToStaticMarkup(
        React.createElement(CartItemRow, {
          itemId: "item-1",
          name: "Rasmalai",
          ourPrice: 90,
          qty: 2,
          veg: true,
          imageUrl: "javascript:alert(1)",
        })
      );
      expect(html).toContain("relative w-14 h-14");
      expect(html).not.toContain("javascript:alert");
      expect(html).toContain("<svg");
      expect(html).toContain('type="button"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
      expect(html).toContain('role="listitem"');
    });

    it("renders CartDrawer and CartPage with accessible close/back/clear controls and main-content landmark", () => {
      mockCartState.items = [
        {
          itemId: "item-1",
          name: "Rasmalai",
          ourPrice: 90,
          aggregatorPrice: 120,
          qty: 1,
          veg: true,
        },
      ];
      mockCartState.merchantId = "m-1";
      mockCartState.merchantName = "Gangaram Dairy";
      mockCartState.itemCount = 1;
      mockCartState.subTotal = 90;

      const drawerHtml = renderToStaticMarkup(
        React.createElement(CartDrawer, { isOpen: true, onClose: vi.fn() })
      );
      expect(drawerHtml).toContain('aria-label="Close cart"');
      expect(drawerHtml).toContain('aria-label="Clear cart"');
      expect(drawerHtml).toContain('role="list"');
      expect(drawerHtml).toContain("min-w-[44px] min-h-[44px]");
      expect(drawerHtml).toContain("flex flex-col");
      expect(drawerHtml).toContain("cart-drawer-shell");
      expect(drawerHtml).toContain("Direct order savings");

      const pageHtml = renderToStaticMarkup(React.createElement(CartPage));
      expect(pageHtml).toContain('id="main-content"');
      expect(pageHtml).toContain('tabindex="-1"');
      expect(pageHtml).toContain('aria-label="Back to menu"');
      expect(pageHtml).toContain('aria-label="Clear cart"');
      expect(pageHtml).toContain('role="list"');
    });
  });

  describe("MyOrdersPage, CustomerOrderCard, Checkout, Tracking & MenuItemCard checks", () => {
    it("renders MyOrdersPage with exactly ONE 'All' filter chip, main-content landmark, and accessible SmartBackButton", () => {
      const html = renderToStaticMarkup(React.createElement(MyOrdersPage));
      const allChipMatches = html.match(/>All</g) ?? [];
      expect(allChipMatches).toHaveLength(1);
      expect(html).toContain('id="main-content"');
      expect(html).toContain('tabindex="-1"');
      expect(html).toContain('aria-label="Back"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
      expect(html).toContain("max-w-3xl");
    });

    it("renders CustomerOrderCard as <article> with zero nested <button> inside <a> and protects active orders from archive", () => {
      const deliveredHtml = renderToStaticMarkup(
        React.createElement(CustomerOrderCard, {
          order: makeOrder({ status: "delivered" }),
          onHide: vi.fn(),
        })
      );
      expect(deliveredHtml.startsWith("<article")).toBe(true);
      const deliveredAnchors = deliveredHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) ?? [];
      expect(deliveredAnchors.length).toBeGreaterThanOrEqual(2);
      for (const anchor of deliveredAnchors) {
        expect(anchor).not.toMatch(/<button\b/i);
      }
      expect(deliveredHtml).toContain("Reorder");
      expect(deliveredHtml).toContain('type="button"');
      expect(deliveredHtml).toContain("min-h-[44px]");
      expect(deliveredHtml).toContain('href="/order/ord-00001234"');
      expect(deliveredHtml).toContain("Remove order 00001234 from history");

      const activeHtml = renderToStaticMarkup(
        React.createElement(CustomerOrderCard, {
          order: makeOrder({ status: "preparing" }),
          onHide: vi.fn(),
        })
      );
      expect(activeHtml).toContain("View Details");
      expect(activeHtml).not.toContain("from history");

      const pendingHtml = renderToStaticMarkup(
        React.createElement(CustomerOrderCard, {
          order: makeOrder({ status: "pending_payment" }),
          onHide: vi.fn(),
        })
      );
      expect(pendingHtml).toContain("Pay Now");
      expect(pendingHtml).not.toContain("Reorder");
      expect(pendingHtml).not.toContain("from history");
      const pendingAnchors = pendingHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) ?? [];
      for (const anchor of pendingAnchors) {
        expect(anchor).not.toMatch(/<button\b/i);
      }
    });

    it("archives only finished orders in orderCleanupHelpers while preserving live orders", async () => {
      const {
        isOrderArchivable,
        readAutoHideOldOrders,
        readHiddenOrderIds,
        selectOrderIdsForArchive,
        writeAutoHideOldOrders,
        writeHiddenOrderIds,
      } = await import("@/lib/order/orderCleanupHelpers");

      expect(isOrderArchivable("delivered")).toBe(true);
      expect(isOrderArchivable("cancelled")).toBe(true);
      expect(isOrderArchivable("refunded")).toBe(true);
      expect(isOrderArchivable("payment_failed")).toBe(true);
      expect(isOrderArchivable("paid")).toBe(false);
      expect(isOrderArchivable("preparing")).toBe(false);
      expect(isOrderArchivable("ready")).toBe(false);
      expect(isOrderArchivable("out_for_delivery")).toBe(false);
      expect(isOrderArchivable("pending_payment")).toBe(false);

      const now = Date.UTC(2027, 0, 1, 12, 0, 0);
      const dayMs = 86_400_000;
      const sample = [
        { id: "live-old", status: "preparing", createdAt: new Date(now - 45 * dayMs) },
        { id: "done-old", status: "delivered", createdAt: new Date(now - 45 * dayMs) },
        { id: "done-recent", status: "cancelled", createdAt: new Date(now - 5 * dayMs) },
      ];
      expect(selectOrderIdsForArchive(sample, 30, now)).toEqual(["done-old"]);
      expect(selectOrderIdsForArchive(sample, null, now)).toEqual(["done-old", "done-recent"]);

      const mem = new Map<string, string>();
      const store = {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => {
          mem.set(k, v);
        },
        removeItem: (k: string) => {
          mem.delete(k);
        },
      };
      expect(readAutoHideOldOrders("u-1", store)).toBe(false);
      writeAutoHideOldOrders("u-1", true, store);
      expect(readAutoHideOldOrders("u-1", store)).toBe(true);
      writeHiddenOrderIds("u-1", ["done-old", "done-old", "done-recent"], store);
      expect(readHiddenOrderIds("u-1", store)).toEqual(["done-old", "done-recent"]);
    });

    it("renders CheckoutPage empty-cart and active-cart views with main-content tabIndex=-1 and accessible back link", () => {
      mockCartState.items = [];
      const emptyCheckoutHtml = renderToStaticMarkup(React.createElement(CheckoutPage));
      expect(emptyCheckoutHtml).toContain('id="main-content"');
      expect(emptyCheckoutHtml).toContain('tabindex="-1"');

      mockCartState.items = [
        {
          itemId: "item-1",
          name: "Rasmalai",
          ourPrice: 90,
          aggregatorPrice: null,
          qty: 1,
          veg: true,
        },
      ];
      mockCartState.merchantId = "m-1";
      mockCartState.merchantName = "Gangaram Dairy";
      mockCartState.subTotal = 90;

      const activeCheckoutHtml = renderToStaticMarkup(React.createElement(CheckoutPage));
      expect(activeCheckoutHtml).toContain('id="main-content"');
      expect(activeCheckoutHtml).toContain('tabindex="-1"');
      expect(activeCheckoutHtml).toContain('aria-label="Back to cart"');
      expect(activeCheckoutHtml).toContain("min-w-[44px] min-h-[44px]");
      expect(activeCheckoutHtml).toContain("Kitchen instructions, packaging");
      expect(activeCheckoutHtml).toContain("Checkout progress");
      expect(activeCheckoutHtml).toContain("Confirm Address &amp; Continue");
      expect(activeCheckoutHtml).toContain("Place Order");
      // Per-item notes stay neatly collapsed behind "+ Note" button instead of cluttering checkout
      expect(activeCheckoutHtml).not.toContain('placeholder="Note for Rasmalai');
      expect(activeCheckoutHtml).not.toContain('id="order-cooking-notes"');
    });

    it("verifies TrackOrderPage accessibility landmarks, MenuItemCard veg pass-through, and CustomerOrderCard navigation hygiene", () => {
      const repoRoot = process.cwd();
      const trackSource = fs.readFileSync(
        path.join(repoRoot, "src/app/track/[id]/page.tsx"),
        "utf8"
      );
      const trackMainMatches = trackSource.match(/id="main-content"\s+tabIndex=\{-1\}/g) ?? [];
      expect(trackMainMatches.length).toBeGreaterThanOrEqual(2);

      const menuCardSource = fs.readFileSync(
        path.join(repoRoot, "src/lib/components/menu/MenuItemCard.tsx"),
        "utf8"
      );
      expect(menuCardSource).toContain("imageUrl,");
      expect(menuCardSource).toContain("veg,");

      const orderCardSource = fs.readFileSync(
        path.join(repoRoot, "src/lib/components/order/CustomerOrderCard.tsx"),
        "utf8"
      );
      expect(orderCardSource).not.toContain("window.location.href");
      expect(orderCardSource).not.toContain('"Reorder"');
      expect(orderCardSource).toContain('router.push("/cart")');
      expect(orderCardSource).toContain("fetchPublicBranchMenu");
      expect(orderCardSource).not.toContain("/menus");

      const checkoutSource = fs.readFileSync(
        path.join(repoRoot, "src/app/checkout/page.tsx"),
        "utf8"
      );
      expect(checkoutSource).toContain("fetchPublicBranchMenu");
      expect(checkoutSource).toContain("branchSwitchSeqRef");
      expect(checkoutSource).not.toContain("/menus");
    });
  });
});
