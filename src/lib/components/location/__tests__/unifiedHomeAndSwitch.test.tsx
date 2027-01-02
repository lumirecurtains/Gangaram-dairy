import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  INITIAL_CART_STATE,
  cartReducer,
  type CartItem,
} from "@/lib/contexts/CartContext";
import {
  INITIAL_LOCATION_STATE,
  locationReducer,
  type PendingBranchSwitch,
} from "@/lib/contexts/LocationContext";
import type {
  BranchResolutionResponse,
  LocationResolutionStatus,
  ResolvedBranchDTO,
  SelectedLocation,
} from "@/lib/location/types";
import type { TogetherMenuItem } from "@/lib/together/togetherHelpers";

// ============================================================
// MOCKS FOR SSR COMPONENT RENDERING
// ============================================================

const mockLocationState: {
  status: LocationResolutionStatus;
  location: SelectedLocation | null;
  resolvedBranch: ResolvedBranchDTO | null;
  reason: string | null;
  errorMessage: string | null;
  hydrated: boolean;
  pendingBranchSwitch: PendingBranchSwitch | null;
  selectLocation: ReturnType<typeof vi.fn>;
  selectPincode: ReturnType<typeof vi.fn>;
  selectGpsLocation: ReturnType<typeof vi.fn>;
  selectSavedAddress: ReturnType<typeof vi.fn>;
  retryResolution: ReturnType<typeof vi.fn>;
  clearLocation: ReturnType<typeof vi.fn>;
  stageBranchSwitch: ReturnType<typeof vi.fn>;
  confirmBranchSwitch: ReturnType<typeof vi.fn>;
  cancelBranchSwitch: ReturnType<typeof vi.fn>;
} = {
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
};

const mockCartState = {
  items: [] as CartItem[],
  merchantId: null as string | null,
  merchantName: null as string | null,
  pendingSwitch: null,
  addItem: vi.fn(() => "added"),
  addItems: vi.fn(() => "added"),
  queueLocationBranchSwitch: vi.fn(() => "req-loc-1"),
  confirmMerchantSwitch: vi.fn(() => true),
  cancelMerchantSwitch: vi.fn(),
  removeItem: vi.fn(),
  updateQty: vi.fn(),
  clearCart: vi.fn(),
  replaceCart: vi.fn(),
  cartDrawerOpen: false,
  openCartDrawer: vi.fn(),
  closeCartDrawer: vi.fn(),
  itemCount: 0,
  subTotal: 0,
};

const mockAuthState = {
  user: null as { uid: string; displayName: string | null; phoneNumber: string | null } | null,
  claims: null as Record<string, unknown> | null,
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
  useLocation: () => mockLocationState,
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

vi.mock("@/lib/firebase", () => ({
  getFirebaseAuth: () => ({}),
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  getDoc: vi.fn(async () => ({ exists: () => false })),
  getDocs: vi.fn(async () => ({ docs: [] })),
  setDoc: vi.fn(async () => {}),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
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
  default: ({ src, alt, className }: { src: string; alt: string; className?: string }) =>
    React.createElement("img", { src, alt, className }),
}));

vi.mock("@/lib/components/cart/FloatingCartButton", () => ({
  FloatingCartButton: () => null,
}));

import HomePage from "@/app/page";
import RestaurantPageClient from "@/app/h/[slug]/RestaurantPageClient";
import { Navbar } from "@/lib/components/layout/Navbar";
import CartPage from "@/app/cart/page";
import CheckoutPage from "@/app/checkout/page";
import { MenuItemCard } from "@/lib/components/menu/MenuItemCard";
import { MerchantSwitchModalView } from "@/lib/components/cart/MerchantSwitchModal";
import { LocationPickerBar } from "@/lib/components/location/LocationPickerBar";
import {
  LocationPickerModal,
  evaluateCheckoutBranchEligibility,
  orchestrateLocationSelection,
} from "@/lib/components/location/LocationPickerModal";
import { checkReorderBranchCompatibility } from "@/lib/components/order/CustomerOrderCard";

const BRANCH_A: ResolvedBranchDTO = {
  merchantId: "branch-a",
  branchName: "Gangaram Begusarai Central",
  slug: "gangaram-begusarai",
  city: "Begusarai",
  isOnline: true,
  zoneId: "begusarai-central",
  zoneName: "Begusarai Central",
  matchType: "geofence",
  distanceKm: 1.5,
};

const BRANCH_B: ResolvedBranchDTO = {
  merchantId: "branch-b",
  branchName: "Gangaram Patna Central",
  slug: "gangaram-patna",
  city: "Patna",
  isOnline: true,
  zoneId: "patna-central",
  zoneName: "Patna Central",
  matchType: "pincode",
  distanceKm: null,
};

const LOC_A: SelectedLocation = {
  source: "pincode",
  label: "Begusarai · 851101",
  pincode: "851101",
  city: "Begusarai",
  area: null,
  lat: null,
  lng: null,
  savedAddressId: null,
  updatedAtMs: 1000,
};

const LOC_B: SelectedLocation = {
  source: "pincode",
  label: "Patna · 800001",
  pincode: "800001",
  city: "Patna",
  area: null,
  lat: null,
  lng: null,
  savedAddressId: null,
  updatedAtMs: 2000,
};

const CART_ITEMS_BRANCH_A: CartItem[] = [
  {
    itemId: "item-paneer",
    name: "Fresh Paneer 500g",
    ourPrice: 200,
    aggregatorPrice: 240,
    qty: 2,
    veg: true,
  },
  {
    itemId: "item-kheer",
    name: "Special Kheer",
    ourPrice: 120,
    aggregatorPrice: 150,
    qty: 1,
    veg: true,
  },
];

describe("Batch 5 — Unified Homepage (D3), Location Picker, D4 Cart Branch Switch & D6 Storefront", () => {
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = null;
    mockAuthState.claims = null;
    mockAuthState.loading = false;
    mockLocationState.status = "unset";
    mockLocationState.location = null;
    mockLocationState.resolvedBranch = null;
    mockLocationState.errorMessage = null;
    mockCartState.items = [];
    mockCartState.merchantId = null;
    mockCartState.merchantName = null;
    mockCartState.itemCount = 0;
    mockCartState.subTotal = 0;
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
  });

  // =========================================================================
  // 1. UNIFIED HOMEPAGE & D3 STATES
  // =========================================================================
  it("replaces Restaurants Near You & RestaurantList on / with Unified Gangaram Menu, hides /together UI links, and keeps zero private Firestore reads", () => {
    const repoRoot = process.cwd();
    const homeSource = fs.readFileSync(path.join(repoRoot, "src/app/page.tsx"), "utf8");
    expect(homeSource).not.toContain("RestaurantList");
    expect(homeSource).not.toContain("Restaurants Near You");
    expect(homeSource).not.toContain("Available Restaurants");
    expect(homeSource).not.toContain('collection(db, "deliveryZones")');
    expect(homeSource).not.toContain('collection(db, "merchants")');
    expect(homeSource).toContain("/api/v1/location/preview-branch");

    // 1. unset -> D3 browse-only prompt & /together hidden from UI navigation
    mockLocationState.status = "unset";
    const unsetHtml = renderToStaticMarkup(React.createElement(HomePage));
    expect(unsetHtml).toContain("Browse-only menu preview");
    expect(unsetHtml).toContain("Select Location");
    expect(unsetHtml).not.toContain('href="/together"');
    expect(unsetHtml).not.toContain("Restaurants Near You");

    // 2. serviceable -> renders resolved branch menu with ordering enabled
    mockLocationState.status = "serviceable";
    mockLocationState.location = LOC_A;
    mockLocationState.resolvedBranch = BRANCH_A;
    const serviceableHtml = renderToStaticMarkup(React.createElement(HomePage));
    expect(serviceableHtml).toContain("Delivering to");
    expect(serviceableHtml).toContain("Gangaram Begusarai Central");
    expect(serviceableHtml).not.toContain("Browse-only menu preview");

    // 3. branch_offline -> explicit non-orderable notice
    mockLocationState.status = "branch_offline";
    mockLocationState.location = LOC_A;
    mockLocationState.resolvedBranch = { ...BRANCH_A, isOnline: false };
    const offlineHtml = renderToStaticMarkup(React.createElement(HomePage));
    expect(offlineHtml).toContain("is currently closed");
    expect(offlineHtml).toContain("Change Location");

    // 4. unserviceable -> explicit non-orderable card (no orderable menu)
    mockLocationState.status = "unserviceable";
    mockLocationState.location = { ...LOC_B, pincode: "999999", label: "Pincode · 999999" };
    mockLocationState.resolvedBranch = null;
    const unserviceableHtml = renderToStaticMarkup(React.createElement(HomePage));
    expect(unserviceableHtml).toContain("We don&#x27;t deliver to");
    expect(unserviceableHtml).toContain("Try Another Pincode or Address");

    // 5. Stage 5 Batch 1: authLoading=true renders instant shell (zero full-page spinner wall)
    mockAuthState.loading = true;
    mockAuthState.user = null;
    mockLocationState.status = "unset";
    mockLocationState.location = null;
    mockLocationState.resolvedBranch = null;
    const authLoadingHtml = renderToStaticMarkup(React.createElement(HomePage));
    expect(authLoadingHtml).toContain('id="main-content"');
    expect(authLoadingHtml).toContain("Browse-only menu preview");
    expect(authLoadingHtml).not.toContain('href="/together"');
    expect(authLoadingHtml).toContain('href="/login"');
    expect(authLoadingHtml).not.toContain("My Orders");
  });

  it("MenuItemCard blocks Add-to-Cart and labels location prompt when orderingDisabled is true", () => {
    const blockedHtml = renderToStaticMarkup(
      React.createElement(MenuItemCard, {
        itemId: "item-1",
        name: "Rasmalai",
        description: "Fresh milk sweet",
        ourPrice: 90,
        aggregatorPrice: 120,
        category: "Sweets",
        imageUrl: "",
        veg: true,
        merchantId: "branch-a",
        merchantName: "Gangaram Begusarai",
        orderingDisabled: true,
        onBlockedAdd: vi.fn(),
      })
    );
    expect(blockedHtml).toContain('aria-label="Select delivery location to add Rasmalai"');
    expect(mockCartState.addItem).not.toHaveBeenCalled();
  });

  // =========================================================================
  // 2. LOCATION PICKER UI (GPS, PINCODE, SAVED ADDRESS) & ZERO AUTO-GPS
  // =========================================================================
  it("renders LocationPickerBar and LocationPickerModal with all 3 selection methods and zero auto-GPS on mount", () => {
    const getPosSpy = vi.fn();
    Object.defineProperty(globalThis, "navigator", {
      value: { geolocation: { getCurrentPosition: getPosSpy } },
      configurable: true,
      writable: true,
    });

    mockAuthState.user = { uid: "u-1", displayName: "Asha", phoneNumber: "+919800000000" };

    const modalHtml = renderToStaticMarkup(
      React.createElement(LocationPickerModal, { isOpen: true, onClose: vi.fn() })
    );
    expect(modalHtml).toContain("Choose Delivery Location");
    expect(modalHtml).toContain("Use Current Location");
    expect(modalHtml).toContain('id="location-picker-pincode"');
    expect(modalHtml).toContain("Saved Addresses");
    expect(modalHtml).toContain("min-h-[44px]");
    expect(getPosSpy).not.toHaveBeenCalled();

    const barHtml = renderToStaticMarkup(
      React.createElement(LocationPickerBar, {
        status: "error",
        location: LOC_A,
        resolvedBranch: null,
        errorMessage: "Network unavailable",
        onOpenPicker: vi.fn(),
        onRetry: vi.fn(),
      })
    );
    expect(barHtml).toContain("Network unavailable");
    expect(barHtml).toContain(">Retry<");
  });

  it("F-013: LocationPickerModal renders Clear / Reset Location (min-h-[44px]) only when location !== null", () => {
    // Hidden when location === null
    mockLocationState.location = null;
    const withoutLocationHtml = renderToStaticMarkup(
      React.createElement(LocationPickerModal, { isOpen: true, onClose: vi.fn() })
    );
    expect(withoutLocationHtml).not.toContain("Clear / Reset Location");

    // Rendered with min-h-[44px] when location !== null
    mockLocationState.location = LOC_A;
    const withLocationHtml = renderToStaticMarkup(
      React.createElement(LocationPickerModal, { isOpen: true, onClose: vi.fn() })
    );
    expect(withLocationHtml).toContain("Clear / Reset Location");
    expect(withLocationHtml).toMatch(/min-h-\[44px\][^>]*>.*Clear \/ Reset Location/);
  });

  // =========================================================================
  // 3. D4 CART BRANCH SWITCHING: REVALIDATION, CANCEL, CONFIRM, STALE GUARD & EMPTY CART
  // =========================================================================
  it("D4 non-empty cart branch switch fetches target live menu, revalidates prices/availability, and preserves old state on Cancel vs applies atomically on Confirm", async () => {
    const targetLiveMenu: TogetherMenuItem[] = [
      {
        id: "item-paneer",
        name: "Fresh Paneer 500g",
        category: "Dairy",
        ourPrice: 220, // Price increased from 200 -> 220!
        aggregatorPrice: 260,
        isAvailable: true,
        veg: true,
      },
      {
        id: "item-kheer",
        name: "Special Kheer",
        category: "Sweets",
        ourPrice: 120,
        aggregatorPrice: 150,
        isAvailable: false, // Out of stock at Branch B!
        veg: true,
      },
    ];

    const resolutionB: BranchResolutionResponse = {
      status: "serviceable",
      serviceable: true,
      branch: BRANCH_B,
      reason: null,
      resolvedAtMs: 5000,
    };

    // Simulate real CartContext + LocationContext state starting on Branch A
    let cartState = cartReducer(INITIAL_CART_STATE, {
      type: "REPLACE_CART",
      items: CART_ITEMS_BRANCH_A,
      merchantId: "branch-a",
      merchantName: "Gangaram Begusarai Central",
    });

    let locState = locationReducer(INITIAL_LOCATION_STATE, {
      type: "RESOLUTION_STARTED",
      requestId: 1,
      location: LOC_A,
    });
    locState = locationReducer(locState, {
      type: "RESOLUTION_SUCCEEDED",
      requestId: 1,
      location: LOC_A,
      response: {
        status: "serviceable",
        serviceable: true,
        branch: BRANCH_A,
        reason: null,
        resolvedAtMs: 1000,
      },
    });

    const commitLocation = vi.fn();
    const out = await orchestrateLocationSelection({
      candidateLocation: LOC_B,
      cartItems: cartState.items,
      cartMerchantId: cartState.merchantId,
      resolveLocationFn: async () => resolutionB,
      fetchTargetMenuFn: async () => targetLiveMenu,
      commitLocation,
      stageBranchSwitch: (pending) => {
        locState = locationReducer(locState, {
          type: "STAGE_PENDING_BRANCH_SWITCH",
          pending: { ...pending, requestId: locState.activeRequestId },
        });
      },
      queueCartSwitch: (params) => {
        cartState = cartReducer(cartState, {
          type: "QUEUE_LOCATION_BRANCH_SWITCH",
          ...params,
          requestId: "req-d4-switch",
          nowMs: 5000,
        });
        return "req-d4-switch";
      },
    });

    expect(out.outcome).toBe("pending_branch_switch");
    expect(commitLocation).not.toHaveBeenCalled();

    // Old cart AND old location remain untouched before user confirms
    expect(cartState.merchantId).toBe("branch-a");
    expect(cartState.items).toHaveLength(2);
    expect(locState.resolvedBranch?.merchantId).toBe("branch-a");
    expect(cartState.pendingSwitch?.source).toBe("location_switch");
    expect(cartState.pendingSwitch?.priceChanges).toEqual([
      { itemId: "item-paneer", name: "Fresh Paneer 500g", oldPrice: 200, newPrice: 220 },
    ]);
    expect(cartState.pendingSwitch?.removedItems).toHaveLength(1);
    expect(cartState.pendingSwitch?.removedItems?.[0].name).toBe("Special Kheer");

    // Modal renders updated prices & unavailable items clearly
    const modalHtml = renderToStaticMarkup(
      React.createElement(MerchantSwitchModalView, {
        pendingSwitch: cartState.pendingSwitch,
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
      })
    );
    expect(modalHtml).toContain("Switch delivery branch?");
    expect(modalHtml).toContain("₹200 → ₹220");
    expect(modalHtml).toContain("Special Kheer");
    expect(modalHtml).toContain("Keep Current Cart");
    expect(modalHtml).toContain("Switch Branch");

    // CANCEL preserves original cart & original location
    const cancelledCart = cartReducer(cartState, {
      type: "CANCEL_MERCHANT_SWITCH",
      requestId: "req-d4-switch",
    });
    const cancelledLoc = locationReducer(locState, { type: "CANCEL_PENDING_BRANCH_SWITCH" });
    expect(cancelledCart.merchantId).toBe("branch-a");
    expect(cancelledCart.items).toHaveLength(2);
    expect(cancelledCart.items[0].ourPrice).toBe(200);
    expect(cancelledLoc.resolvedBranch?.merchantId).toBe("branch-a");
    expect(cancelledLoc.location?.pincode).toBe("851101");

    // CONFIRM atomically updates cart with live price (220), removes unavailable Kheer, and switches location to Branch B
    const confirmedCart = cartReducer(cartState, {
      type: "CONFIRM_MERCHANT_SWITCH",
      requestId: "req-d4-switch",
    });
    const confirmedLoc = locationReducer(locState, { type: "CONFIRM_PENDING_BRANCH_SWITCH" });
    expect(confirmedCart.merchantId).toBe("branch-b");
    expect(confirmedCart.items).toHaveLength(1);
    expect(confirmedCart.items[0].itemId).toBe("item-paneer");
    expect(confirmedCart.items[0].ourPrice).toBe(220);
    expect(confirmedLoc.resolvedBranch?.merchantId).toBe("branch-b");
    expect(confirmedLoc.location?.pincode).toBe("800001");
  });

  it("D4 handles empty-cart switch directly, clears cart when 0 items match target menu, and ignores stale async branch-switch responses", async () => {
    // 1. Empty cart -> commits immediately with zero modal
    const commitEmpty = vi.fn();
    const queueEmpty = vi.fn();
    const emptyOut = await orchestrateLocationSelection({
      candidateLocation: LOC_B,
      cartItems: [],
      cartMerchantId: null,
      commitLocation: commitEmpty,
      stageBranchSwitch: vi.fn(),
      queueCartSwitch: queueEmpty,
    });
    expect(emptyOut.outcome).toBe("committed_empty_cart");
    expect(commitEmpty).toHaveBeenCalledWith(LOC_B);
    expect(queueEmpty).not.toHaveBeenCalled();

    // 2. Stale async response during target menu fetch -> ignored cleanly
    let stillCurrent = true;
    const staleStage = vi.fn();
    const staleQueue = vi.fn();
    const staleOut = await orchestrateLocationSelection({
      candidateLocation: LOC_B,
      cartItems: CART_ITEMS_BRANCH_A,
      cartMerchantId: "branch-a",
      isStillCurrent: () => stillCurrent,
      resolveLocationFn: async () => ({
        status: "serviceable",
        serviceable: true,
        branch: BRANCH_B,
        reason: null,
        resolvedAtMs: 5000,
      }),
      fetchTargetMenuFn: async () => {
        stillCurrent = false; // Newer user selection superseded this request!
        return [];
      },
      commitLocation: vi.fn(),
      stageBranchSwitch: staleStage,
      queueCartSwitch: staleQueue,
    });
    expect(staleOut.outcome).toBe("stale_ignored");
    expect(staleStage).not.toHaveBeenCalled();
    expect(staleQueue).not.toHaveBeenCalled();

    // 3. 0 matching items on target branch -> modal warns cart will be cleared and confirm clears cart
    let stateZero = cartReducer(INITIAL_CART_STATE, {
      type: "REPLACE_CART",
      items: CART_ITEMS_BRANCH_A,
      merchantId: "branch-a",
      merchantName: "Branch A",
    });
    stateZero = cartReducer(stateZero, {
      type: "QUEUE_LOCATION_BRANCH_SWITCH",
      targetMerchantId: "branch-b",
      targetMerchantName: "Branch B",
      validItems: [],
      removedItems: [{ itemId: "item-paneer", name: "Fresh Paneer 500g", reason: "Not available" }],
      priceChanges: [],
      requestId: "req-zero",
      nowMs: 6000,
    });
    const zeroHtml = renderToStaticMarkup(
      React.createElement(MerchantSwitchModalView, {
        pendingSwitch: stateZero.pendingSwitch,
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
      })
    );
    expect(zeroHtml).toContain("Your cart will be cleared to switch branches");
    const afterConfirmZero = cartReducer(stateZero, {
      type: "CONFIRM_MERCHANT_SWITCH",
      requestId: "req-zero",
    });
    expect(afterConfirmZero.items).toEqual([]);
    expect(afterConfirmZero.merchantId).toBeNull();
  });

  // =========================================================================
  // 4. CHECKOUT BRANCH-MISMATCH GUARD, REORDER CHECK, TERMINOLOGY & D6 /h/[slug]
  // =========================================================================
  it("enforces checkout branch-mismatch guard, reorder compatibility, Menu terminology, and D6 /h/[slug] storefront", () => {
    // Checkout guard blocks resolving, unserviceable, offline, error, and branch mismatch
    expect(
      evaluateCheckoutBranchEligibility({
        locationStatus: "resolving",
        resolvedBranch: BRANCH_A,
        cartMerchantId: "branch-a",
        cartItemCount: 2,
      }).allowed
    ).toBe(false);

    expect(
      evaluateCheckoutBranchEligibility({
        locationStatus: "unserviceable",
        resolvedBranch: null,
        cartMerchantId: "branch-a",
        cartItemCount: 2,
      }).allowed
    ).toBe(false);

    const mismatch = evaluateCheckoutBranchEligibility({
      locationStatus: "serviceable",
      resolvedBranch: BRANCH_B,
      cartMerchantId: "branch-a",
      cartItemCount: 2,
    });
    expect(mismatch.allowed).toBe(false);
    if (!mismatch.allowed) expect(mismatch.reason).toBe("BRANCH_MISMATCH");

    // Matching serviceable branch permits checkout
    expect(
      evaluateCheckoutBranchEligibility({
        locationStatus: "serviceable",
        resolvedBranch: BRANCH_A,
        cartMerchantId: "branch-a",
        cartItemCount: 2,
      })
    ).toEqual({ allowed: true, reason: null });

    // Reorder guard prevents silently adding mismatched historical branch items
    expect(
      checkReorderBranchCompatibility({
        orderMerchantId: "branch-a",
        locationStatus: "serviceable",
        resolvedBranch: BRANCH_B,
      }).compatible
    ).toBe(false);
    expect(
      checkReorderBranchCompatibility({
        orderMerchantId: "branch-a",
        locationStatus: "serviceable",
        resolvedBranch: BRANCH_A,
      }).compatible
    ).toBe(true);

    // Terminology: Navbar ("Menu"), CartPage ("Browse Menu"), CheckoutPage ("Browse Menu")
    const navHtml = renderToStaticMarkup(React.createElement(Navbar));
    expect(navHtml).toContain(">Menu<");
    expect(navHtml).not.toContain(">Restaurants<");

    const cartHtml = renderToStaticMarkup(React.createElement(CartPage));
    expect(cartHtml).toContain("Browse Menu");
    expect(cartHtml).not.toContain("Browse Restaurants");

    mockAuthState.user = { uid: "u-1", displayName: "Asha", phoneNumber: "+919800000000" };
    const checkoutHtml = renderToStaticMarkup(React.createElement(CheckoutPage));
    expect(checkoutHtml).toContain("Browse Menu");
    expect(checkoutHtml).not.toContain("Browse Restaurants");

    // D6: /h/[slug] RestaurantPageClient renders BranchMenuExperience & preserves error state
    const slugHtml = renderToStaticMarkup(
      React.createElement(RestaurantPageClient, {
        initialStorefront: {
          merchantId: "branch-a",
          name: "Gangaram Begusarai Central",
          slug: "gangaram-begusarai",
          city: "Begusarai",
          isOnline: true,
          brandColor: null,
          cuisine: "Dairy & Sweets",
          openingHours: "8 AM - 10 PM",
          priceForTwo: 300,
          promoBanner: null,
          onboardingStatus: "LIVE",
        },
        initialError: null,
      })
    );
    expect(slugHtml).toContain("Gangaram Begusarai Central");
    expect(slugHtml).toContain('id="main-content"');

    const slugErrorHtml = renderToStaticMarkup(
      React.createElement(RestaurantPageClient, {
        initialStorefront: null,
        initialError: "Restaurant not found",
      })
    );
    expect(slugErrorHtml).toContain("Restaurant not found");
  });

  it("SPG-2B: orchestrateLocationSelection defaults to fetchPublicBranchMenu and leaves cart/location unchanged on API failure", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "Unable to load menu right now",
            code: "INTERNAL_ERROR",
          }),
          { status: 500 }
        )
      );

    const commitLocation = vi.fn();
    const stageBranchSwitch = vi.fn();
    const queueCartSwitch = vi.fn();

    try {
      await expect(
        orchestrateLocationSelection({
          candidateLocation: LOC_B,
          cartItems: CART_ITEMS_BRANCH_A,
          cartMerchantId: "branch-a",
          resolveLocationFn: async () => ({
            status: "serviceable",
            serviceable: true,
            branch: BRANCH_B,
            reason: null,
            resolvedAtMs: 5000,
          }),
          commitLocation,
          stageBranchSwitch,
          queueCartSwitch,
        })
      ).rejects.toThrow("Unable to load menu right now");

      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/v1/storefronts/branch-b/menu",
        expect.objectContaining({ method: "GET", cache: "no-store" })
      );
      expect(commitLocation).not.toHaveBeenCalled();
      expect(stageBranchSwitch).not.toHaveBeenCalled();
      expect(queueCartSwitch).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
