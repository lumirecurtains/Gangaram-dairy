import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

import {
  MerchantSwitchModalView,
  resolveMerchantSwitchConfirmRoute,
} from "@/lib/components/cart/MerchantSwitchModal";
import { revalidateOrderItemsForReorder } from "@/lib/components/order/CustomerOrderCard";
import {
  aggregateRoomItemsForRevalidation,
  type TogetherMenuItem,
} from "@/lib/together/togetherHelpers";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/lib/contexts", () => ({
  useLocation: () => ({
    confirmBranchSwitch: vi.fn(),
    cancelBranchSwitch: vi.fn(),
  }),
}));

describe("Part A — TWP-001, TWP-002 & TWP-008 Together & Room Checkout Safety", () => {
  it("routes MerchantSwitchModal confirmations to /checkout for room_checkout and /cart for reorder", () => {
    expect(resolveMerchantSwitchConfirmRoute("room_checkout")).toBe("/checkout");
    expect(resolveMerchantSwitchConfirmRoute("reorder")).toBe("/cart");
    expect(resolveMerchantSwitchConfirmRoute("single_item")).toBeNull();
    expect(resolveMerchantSwitchConfirmRoute("craving_pair")).toBeNull();
    expect(resolveMerchantSwitchConfirmRoute("location_switch")).toBeNull();
    expect(resolveMerchantSwitchConfirmRoute(undefined)).toBeNull();

    const html = renderToStaticMarkup(
      React.createElement(MerchantSwitchModalView, {
        pendingSwitch: {
          requestId: "req-room-1",
          source: "room_checkout",
          targetMerchantId: "branch-b",
          targetMerchantName: "Gangaram Patna",
          incomingItems: [
            {
              itemId: "d1",
              name: "Paneer Roll",
              ourPrice: 120,
              aggregatorPrice: null,
              qty: 2,
              veg: true,
            },
          ],
          existingMerchantId: "branch-a",
          existingMerchantName: "Gangaram Begusarai",
          existingItemCount: 1,
          createdAtMs: 1000,
        },
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
      })
    );
    expect(html).toContain("Replace cart items?");
    expect(html).toContain("Gangaram Begusarai");
    expect(html).toContain("Gangaram Patna");
    expect(html).toContain("2x Paneer Roll");
    expect(html).toContain("Keep Current Cart");
    expect(html).toContain("Start Fresh");
  });

  it("revalidates aggregated room items strictly against public liveMenu without requiring or returning baseCost/hotelProfit", () => {
    const liveMenu: TogetherMenuItem[] = [
      {
        id: "dish-live",
        name: "Dal Makhani",
        category: "Mains",
        ourPrice: 220,
        isAvailable: true,
        veg: true,
      },
      {
        id: "dish-oos",
        name: "Gulab Jamun",
        category: "Desserts",
        ourPrice: 90,
        isAvailable: false,
        veg: true,
      },
      {
        id: "dish-invalid-price",
        name: "Untrusted Dish",
        category: "Mains",
        ourPrice: -10,
        isAvailable: true,
        veg: true,
      },
    ];

    const aggregated = aggregateRoomItemsForRevalidation([
      { itemId: "dish-live", name: "Dal Makhani", ourPrice: 190, qty: 1 },
      { itemId: "dish-live", name: "Dal Makhani", ourPrice: 190, qty: 2 },
      { itemId: "dish-oos", name: "Gulab Jamun", ourPrice: 90, qty: 1 },
      { itemId: "dish-invalid-price", name: "Untrusted Dish", ourPrice: 150, qty: 1 },
      { itemId: "dish-deleted", name: "Deleted Item", ourPrice: 80, qty: 1 },
    ]);

    const result = revalidateOrderItemsForReorder(aggregated, liveMenu);

    expect(result.validItems).toHaveLength(1);
    expect(result.validItems[0]).toMatchObject({
      itemId: "dish-live",
      ourPrice: 220,
      qty: 3,
      veg: true,
    });
    expect("baseCost" in (result.validItems[0] as unknown as Record<string, unknown>)).toBe(false);
    expect("hotelProfit" in (result.validItems[0] as unknown as Record<string, unknown>)).toBe(false);
    expect(result.priceChanges).toEqual([
      { itemId: "dish-live", name: "Dal Makhani", oldPrice: 190, newPrice: 220 },
    ]);
    expect(result.removedItems.map((r) => r.itemId)).toEqual([
      "dish-invalid-price",
      "dish-oos",
      "dish-deleted",
    ]);
  });

  it("verifies /together/page.tsx enforces serviceability guard, craving summary, safe replay & safe removed-item key", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src/app/together/page.tsx"),
      "utf8"
    );

    expect(source).toContain("useLocation()");
    expect(source).toContain("<LocationPickerBar");
    expect(source).toContain("<LocationPickerModal");
    expect(source).toContain("evaluateTogetherOrderingEligibility");
    expect(source).toContain("formatCravingPairSummary");
    expect(source).toContain("checkReorderBranchCompatibility");
    expect(source).toContain("revalidateOrderItemsForReorder");
    expect(source).toContain('storefrontData.onboardingStatus !== "LIVE" || storefrontData.isOnline !== true');
    expect(source).toContain('"reorder"');
    expect(source).toContain("fetchPublicBranchMenu");
    expect(source).toContain("menuError");
    expect(source).toContain("menuReloadSeq");
    expect(source).toContain("AbortController");
    expect(source).not.toContain("/menus");
    expect(source).not.toContain("baseCost");
    expect(source).not.toContain("hotelProfit");
    expect(source).toContain('key={`${r.itemId || r.name}-${idx}`}');
    expect(source).not.toContain("replaceCart(");
  });

  it("verifies /together/room/[roomId]/page.tsx surfaces menuError+Retry, blocks checkout on failed menu, uses fetchPublicBranchMenu without baseCost/hotelProfit, and uses room_checkout without roomFallback", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src/app/together/room/[roomId]/page.tsx"),
      "utf8"
    );

    expect(source).toContain("menuError");
    expect(source).toContain("fetchPublicBranchMenu");
    expect(source).toContain("AbortController");
    expect(source).not.toContain('"menus"');
    expect(source).not.toContain("baseCost");
    expect(source).not.toContain("hotelProfit");
    expect(source).toContain("Retry Menu Load");
    expect(source).toContain("loadingMenu ||");
    expect(source).toContain("Boolean(menuError)");
    expect(source).toContain("checkReorderBranchCompatibility");
    expect(source).toContain('sfData.onboardingStatus !== "LIVE" || sfData.isOnline !== true');
    expect(source).toContain("revalidateOrderItemsForReorder");
    expect(source).toContain('"room_checkout"');
    expect(source).not.toContain("roomFallback");
    expect(source).not.toContain("replaceCart(");
  });
});
