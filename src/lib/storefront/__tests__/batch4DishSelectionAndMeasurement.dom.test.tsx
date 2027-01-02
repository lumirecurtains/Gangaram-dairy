// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const mockAddItems = vi.fn();
const mockOpenCartDrawer = vi.fn();

const mockCartState: {
  items: Array<{
    itemId: string;
    name: string;
    ourPrice: number;
    aggregatorPrice: number | null;
    qty: number;
  }>;
  merchantId: string | null;
  itemCount: number;
  subTotal: number;
  totalSavings: number;
  addItems: ReturnType<typeof vi.fn>;
  openCartDrawer: ReturnType<typeof vi.fn>;
} = {
  items: [],
  merchantId: null,
  itemCount: 0,
  subTotal: 0,
  totalSavings: 0,
  addItems: mockAddItems,
  openCartDrawer: mockOpenCartDrawer,
};

let mockAdaptiveTier: "light" | "signature" | "cinema" | "flagship" = "cinema";

vi.mock("@/lib/contexts", () => ({
  useCart: () => mockCartState,
  useAuth: () => ({
    user: null,
    claims: null,
    claimsReady: true,
    loading: false,
    logout: vi.fn(),
  }),
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
}));

vi.mock("@/lib/hooks/useAdaptiveTier", () => ({
  useAdaptiveTierControl: () => ({
    tier: mockAdaptiveTier,
    reducedMotion: true,
  }),
  useAdaptiveTier: () => mockAdaptiveTier,
}));

vi.mock("@/lib/hooks/useNetworkDelivery", () => ({
  useNetworkDelivery: () => ({
    isOnline: true,
    reconnectEpoch: 0,
    allowNonCriticalPrefetch: true,
    imageQuality: 75,
  }),
}));

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    className,
  }: {
    src: string;
    alt: string;
    className?: string;
  }) => React.createElement("img", { src, alt, className }),
}));

import {
  buildQuickAddDraftKey,
  buildStudioDraftKey,
  getInMemoryPlateDraftCountForTests,
  MAX_IN_MEMORY_DRAFTS,
  PLATE_DRAFT_EXPIRY_MS,
  readQuickAddDraft,
  readStudioDraft,
  resetInMemoryPlateDraftsForTests,
  writeQuickAddDraft,
  writeStudioDraft,
  clearBranchPlateDrafts,
} from "@/lib/storefront/plateComposerHelpers";
import { PlateStudioComposer } from "@/lib/components/storefront/PlateStudioComposer";
import { QuickAddSheet } from "@/lib/components/storefront/QuickAddSheet";

const MILK_ITEM = {
  id: "milk-1l",
  name: "Fresh Cow Milk",
  description: "Farm pure morning batch",
  ourPrice: 70,
  aggregatorPrice: null,
  category: "Dairy",
  imageUrl: "",
  veg: true,
  isAvailable: true,
  sortOrder: 1,
  measureUnit: "1L",
};

const NAAN_PAIRING = {
  id: "naan-1",
  name: "Butter Naan",
  description: "Tandoor bread",
  ourPrice: 50,
  aggregatorPrice: null,
  category: "Breads",
  imageUrl: "",
  veg: true,
  isAvailable: true,
  sortOrder: 2,
  measureUnit: "2 pcs",
};

const LEGACY_CURRY = {
  id: "curry-1",
  name: "Dal Makhani",
  description: "Slow cooked lentils",
  ourPrice: 220,
  aggregatorPrice: null,
  category: "Mains",
  imageUrl: "",
  veg: true,
  isAvailable: true,
  sortOrder: 3,
};

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes(text)
  );
}

describe("Batch 4 — Dish Selection, Measurement Display, Aggregate Bounds & Dual-Store Recovery", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    resetInMemoryPlateDraftsForTests();
    mockAdaptiveTier = "cinema";
    mockCartState.items = [];
    mockCartState.merchantId = null;
    mockCartState.itemCount = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it("shows Start Pairing in Dish Selection (zero Add to cart) and enters Pairing Mode even when zero pairings exist", async () => {
    const onSealedConfirm = vi.fn();
    root = createRoot(container);

    // Zero other menu items (hasPairings === false)
    await act(async () => {
      root!.render(
        React.createElement(PlateStudioComposer, {
          heroItem: MILK_ITEM,
          allMenuItems: [MILK_ITEM],
          merchantId: "m-1",
          merchantName: "Panhas Dairy",
          onClose: vi.fn(),
          onSealedConfirm,
        })
      );
    });

    expect(findButtonByText(container, "Start Pairing")).toBeDefined();
    expect(findButtonByText(container, "Add to cart")).toBeUndefined();
    expect(container.textContent).toContain("1 × 1L = 1L");
    expect(container.textContent).toContain("₹70 per pack × 1 = ₹70");

    // Step pack quantity to 3 packs -> combined equation & price update
    const plusBtn = container.querySelector(
      'button[aria-label="Increase pack quantity"]'
    ) as HTMLButtonElement;
    await act(async () => {
      plusBtn.click();
    });
    await act(async () => {
      plusBtn.click();
    });
    expect(container.textContent).toContain("3 × 1L = 3L");
    expect(container.textContent).toContain("₹70 per pack × 3 = ₹210");

    // Clicking Start Pairing transitions into Pairing Mode without triggering Add to cart bypass
    await act(async () => {
      findButtonByText(container, "Start Pairing")!.click();
    });
    expect(mockAddItems).not.toHaveBeenCalled();
    expect(onSealedConfirm).not.toHaveBeenCalled();
    expect(container.textContent).toContain("No extra pairings are available");
    expect(findButtonByText(container, "Add to cart")).toBeDefined();

    // Pressing Add to cart in Pairing commits qty 3
    await act(async () => {
      findButtonByText(container, "Add to cart")!.click();
    });
    expect(mockAddItems).toHaveBeenCalledTimes(1);
    expect(mockAddItems).toHaveBeenCalledWith(
      [expect.objectContaining({ itemId: "milk-1l", qty: 3, ourPrice: 70 })],
      "m-1",
      "Panhas Dairy",
      "single_item"
    );
  });

  it("enforces same-branch aggregate cart + composition limits cleanly without clamping or dropping restored items", async () => {
    // Cart has 90 of milk-1l; restored Studio draft has 20 of milk-1l
    mockCartState.merchantId = "m-1";
    mockCartState.items = [
      { itemId: "milk-1l", name: "Fresh Cow Milk", ourPrice: 70, aggregatorPrice: null, qty: 90 },
    ];
    writeStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      beat: "pairings",
      heroQty: 20,
      selectedPairings: { "naan-1": 1 },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(PlateStudioComposer, {
          heroItem: MILK_ITEM,
          allMenuItems: [MILK_ITEM, NAAN_PAIRING],
          merchantId: "m-1",
          merchantName: "Panhas Dairy",
          onClose: vi.fn(),
          onSealedConfirm: vi.fn(),
        })
      );
    });

    // Restores full 20 intact (never clamped) and shows non-destructive role="alert"
    expect(container.textContent).toContain("20 × 1L = 20L");
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("90");
    expect(alert?.textContent).toContain("110");

    const addBtn = findButtonByText(container, "Add to cart") as HTMLButtonElement;
    expect(addBtn.disabled).toBe(true);
    await act(async () => {
      addBtn.click();
    });
    expect(mockAddItems).not.toHaveBeenCalled();
    expect(mockCartState.items[0].qty).toBe(90);

    // Restored pairings also preserved intact
    expect(container.textContent).toContain("1 added");

    // Go back and reduce composition from 20 down to 9 (90 + 9 = 99 <= 99)
    await act(async () => {
      (
        container.querySelector('button[aria-label="Back to pack size"]') as HTMLButtonElement
      ).click();
    });
    const minusBtn = container.querySelector(
      'button[aria-label="Decrease pack quantity"]'
    ) as HTMLButtonElement;
    for (let i = 0; i < 11; i++) {
      await act(async () => {
        minusBtn.click();
      });
    }
    expect(container.textContent).toContain("9 × 1L = 9L");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await act(async () => {
      findButtonByText(container, "Start Pairing")!.click();
    });
    const enabledAdd = findButtonByText(container, "Add to cart") as HTMLButtonElement;
    expect(enabledAdd.disabled).toBe(false);
    await act(async () => {
      enabledAdd.click();
    });
    expect(mockAddItems).toHaveBeenCalledTimes(1);
    expect(mockAddItems.mock.calls[0][0][0].qty).toBe(9);
  });

  it("blocks when 49 distinct cart IDs + base + pairing reach 51 without dropping restored pairing, and fails closed on unknown cart scope", async () => {
    const cart49 = Array.from({ length: 49 }, (_, i) => ({
      itemId: `other-${i}`,
      name: `Other ${i}`,
      ourPrice: 10,
      aggregatorPrice: null,
      qty: 1,
    }));
    mockCartState.merchantId = "m-1";
    mockCartState.items = cart49;

    writeStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      beat: "pairings",
      heroQty: 1,
      selectedPairings: { "naan-1": 1 },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(PlateStudioComposer, {
          heroItem: MILK_ITEM,
          allMenuItems: [MILK_ITEM, NAAN_PAIRING],
          merchantId: "m-1",
          merchantName: "Panhas Dairy",
          onClose: vi.fn(),
          onSealedConfirm: vi.fn(),
        })
      );
    });

    // Restored pairing stays intact ("1 added"), Add to cart blocked at 51
    expect(container.textContent).toContain("1 added");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("50 distinct");
    expect((findButtonByText(container, "Add to cart") as HTMLButtonElement).disabled).toBe(true);

    // Removing the pairing reduces distinct count to 50 -> enabled!
    await act(async () => {
      (
        container.querySelector('button[aria-label="Remove one Butter Naan from plate"]') as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect((findButtonByText(container, "Add to cart") as HTMLButtonElement).disabled).toBe(false);

    // Unknown cartMerchantId with non-empty cart fails closed
    mockCartState.merchantId = null;
    await act(async () => {
      root!.render(
        React.createElement(PlateStudioComposer, {
          heroItem: LEGACY_CURRY,
          allMenuItems: [LEGACY_CURRY],
          merchantId: "m-1",
          merchantName: "Panhas Dairy",
          onClose: vi.fn(),
          onSealedConfirm: vi.fn(),
        })
      );
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Bag branch");

    // Known different merchant enables Add to cart to route through MerchantSwitchModal
    // AND legacy unmeasured items render neutral "1 × 1 item = 1 item" (zero fabricated units)
    mockCartState.merchantId = "m-other";
    await act(async () => {
      root!.render(
        React.createElement(QuickAddSheet, {
          item: LEGACY_CURRY,
          merchantId: "m-1",
          merchantName: "Panhas Dairy",
          onClose: vi.fn(),
          onConfirmAdded: vi.fn(),
        })
      );
    });
    expect(container.textContent).toContain("1 × 1 item = 1 item");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect((findButtonByText(container, "Add to cart") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      findButtonByText(container, "Add to cart")!.click();
    });
    expect(mockAddItems).toHaveBeenCalledTimes(1);
  });

  it("isolates QuickAdd and Studio drafts across mode switches, unmount/reopen, and cart completions", async () => {
    // 1. Studio draft with pairings saved
    writeStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      beat: "pairings",
      heroQty: 2,
      selectedPairings: { "naan-1": 2 },
    });

    // 2. Open QuickAdd -> bumps qty to 4 and completes Add to cart
    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(QuickAddSheet, {
          item: MILK_ITEM,
          merchantId: "m-1",
          merchantName: "Panhas Dairy",
          onClose: vi.fn(),
          onConfirmAdded: vi.fn(),
        })
      );
    });
    expect(container.textContent).toContain("2 × 1L = 2L"); // seeded from studioDraft.heroQty

    await act(async () => {
      findButtonByText(container, "4 packs")!.click();
    });
    await act(async () => {
      findButtonByText(container, "Add to cart")!.click();
    });
    expect(mockAddItems).toHaveBeenCalledWith(
      [expect.objectContaining({ itemId: "milk-1l", qty: 4 })],
      "m-1",
      "Panhas Dairy",
      "single_item"
    );

    // QuickAdd completion cleared ONLY quickDraft; unfinished Studio pairings remain intact!
    expect(
      readQuickAddDraft({ merchantId: "m-1", itemId: "milk-1l", isHeroAvailable: true })
    ).toBeNull();
    const survivingStudio = readStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      isHeroAvailable: true,
      allMenuItems: [MILK_ITEM, NAAN_PAIRING],
    });
    expect(survivingStudio?.beat).toBe("pairings");
    expect(survivingStudio?.selectedPairings).toEqual({ "naan-1": 2 });
  });

  it("reconciles dual-store drafts by monotonic updatedAtMs, handles corrupt/throwing sessionStorage, and enforces 50-entry LRU memory eviction", () => {
    const fixedNow = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(fixedNow);

    // Two consecutive writes under identical Date.now() where second setItem throws -> memory wins at T+1
    const first = writeStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      beat: "pick_pack",
      heroQty: 1,
      selectedPairings: {},
    });
    expect(first?.updatedAtMs).toBe(fixedNow);

    const setSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

    const second = writeStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      beat: "pairings",
      heroQty: 3,
      selectedPairings: { "naan-1": 1 },
    });
    expect(second?.updatedAtMs).toBe(fixedNow + 1);
    setSpy.mockRestore();

    // Even with sessionStorage throwing getItem, memory fallback restores Draft 2
    const getSpy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("SecurityError");
      });
    const restoredThrow = readStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      isHeroAvailable: true,
      allMenuItems: [MILK_ITEM, NAAN_PAIRING],
    });
    expect(restoredThrow?.heroQty).toBe(3);
    expect(restoredThrow?.selectedPairings).toEqual({ "naan-1": 1 });
    getSpy.mockRestore();

    // With storage readable again (older T+1 in storage, newer T+2 in memory), newer memory STILL wins
    const restoredRecency = readStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      isHeroAvailable: true,
      allMenuItems: [MILK_ITEM, NAAN_PAIRING],
    });
    expect(restoredRecency?.heroQty).toBe(3);

    // Corrupt storage JSON -> cleans ONLY corrupt storage key, preserves memory & unrelated drafts
    window.sessionStorage.setItem(buildStudioDraftKey("m-1", "milk-1l"), "{corrupt");
    window.sessionStorage.setItem("gangaram_checkout_surprise_draft", "keep-me");
    const recoveredFromCorrupt = readStudioDraft({
      merchantId: "m-1",
      itemId: "milk-1l",
      isHeroAvailable: true,
      allMenuItems: [MILK_ITEM, NAAN_PAIRING],
    });
    expect(recoveredFromCorrupt?.heroQty).toBe(3);
    expect(window.sessionStorage.getItem(buildStudioDraftKey("m-1", "milk-1l"))).toBeNull();
    expect(window.sessionStorage.getItem("gangaram_checkout_surprise_draft")).toBe("keep-me");

    // Storage newer than memory -> storage wins
    window.sessionStorage.setItem(
      buildStudioDraftKey("m-1", "milk-1l"),
      JSON.stringify({
        version: 1,
        merchantId: "m-1",
        itemId: "milk-1l",
        beat: "pick_pack",
        heroQty: 7,
        selectedPairings: {},
        updatedAtMs: fixedNow + 50,
      })
    );
    expect(
      readStudioDraft({
        merchantId: "m-1",
        itemId: "milk-1l",
        isHeroAvailable: true,
        allMenuItems: [MILK_ITEM],
      })?.heroQty
    ).toBe(7);

    // Equal updatedAtMs tie-breaker -> sessionStorage wins
    window.sessionStorage.setItem(
      buildStudioDraftKey("m-1", "milk-1l"),
      JSON.stringify({
        version: 1,
        merchantId: "m-1",
        itemId: "milk-1l",
        beat: "pick_pack",
        heroQty: 8,
        selectedPairings: {},
        updatedAtMs: second!.updatedAtMs,
      })
    );
    expect(
      readStudioDraft({
        merchantId: "m-1",
        itemId: "milk-1l",
        isHeroAvailable: true,
        allMenuItems: [MILK_ITEM],
      })?.heroQty
    ).toBe(8);

    // Expired in both stores -> deleted only for that key
    nowSpy.mockReturnValue(fixedNow + PLATE_DRAFT_EXPIRY_MS + 1000);
    expect(
      readStudioDraft({
        merchantId: "m-1",
        itemId: "milk-1l",
        isHeroAvailable: true,
        allMenuItems: [MILK_ITEM],
      })
    ).toBeNull();
    expect(window.sessionStorage.getItem("gangaram_checkout_surprise_draft")).toBe("keep-me");

    // 50-entry bounded in-memory eviction (expired first, then LRU, never current key)
    resetInMemoryPlateDraftsForTests();
    nowSpy.mockReturnValue(fixedNow);
    for (let i = 0; i < MAX_IN_MEMORY_DRAFTS; i++) {
      writeQuickAddDraft({
        merchantId: i === 0 ? "m-keep" : "m-bulk",
        itemId: `item-${i}`,
        selectedQty: 1,
        nowMs: i === 0 ? fixedNow - PLATE_DRAFT_EXPIRY_MS - 10 : fixedNow + i,
      });
    }
    expect(getInMemoryPlateDraftCountForTests()).toBe(50);

    const written = writeQuickAddDraft({
      merchantId: "m-new",
      itemId: "item-new",
      selectedQty: 5,
      nowMs: fixedNow + 200,
    });
    expect(getInMemoryPlateDraftCountForTests()).toBe(50);
    expect(written?.selectedQty).toBe(5);
    expect(
      readQuickAddDraft({
        merchantId: "m-new",
        itemId: "item-new",
        isHeroAvailable: true,
      })?.selectedQty
    ).toBe(5);
    // Expired entry evicted before active ones
    expect(window.sessionStorage.getItem(buildQuickAddDraftKey("m-bulk", "item-1"))).not.toBeNull();

    // Branch switch cleanup removes ONLY outgoing merchant drafts, preserving unrelated ones
    clearBranchPlateDrafts("m-bulk");
    expect(
      readQuickAddDraft({
        merchantId: "m-new",
        itemId: "item-new",
        isHeroAvailable: true,
      })?.selectedQty
    ).toBe(5);
    expect(window.sessionStorage.getItem("gangaram_checkout_surprise_draft")).toBe("keep-me");
  });
});
