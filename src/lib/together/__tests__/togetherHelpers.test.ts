import { describe, it, expect } from "vitest";
import { MAX_ORDER_NOTES_LENGTH } from "@/lib/kitchen/chefOwnership";
import {
  DISCREET_MODE_NOTE,
  type TogetherMenuItem,
  aggregateRoomItemsForRevalidation,
  evaluateTogetherOrderingEligibility,
  filterItemsByCraving,
  buildOppositeCravingPair,
  findBudgetDateBoxes,
  formatCravingPairSummary,
  pickWheelOption,
  revalidateReplayItems,
  composeOrderNotesWithDiscreet,
  calculateSplitBill,
  buildSplitWhatsAppShare,
} from "../togetherHelpers";

const SAMPLE_MENU: TogetherMenuItem[] = [
  {
    id: "item-spicy-tikka",
    name: "Paneer Tikka Masala",
    description: "Smoky spicy tandoori paneer curry",
    ourPrice: 240,
    baseCost: 130,
    hotelProfit: 110,
    aggregatorPrice: 310,
    isAvailable: true,
    category: "Main Course",
    veg: true,
  },
  {
    id: "item-sweet-gulab",
    name: "Hot Gulab Jamun (2 pcs)",
    description: "Warm sweet khoya dessert",
    ourPrice: 90,
    baseCost: 40,
    hotelProfit: 50,
    aggregatorPrice: 120,
    isAvailable: true,
    category: "Desserts",
    veg: true,
  },
  {
    id: "item-unavailable-biryani",
    name: "Chicken Biryani",
    description: "Spicy dum biryani",
    ourPrice: 280,
    baseCost: 160,
    hotelProfit: 120,
    aggregatorPrice: 350,
    isAvailable: false,
    category: "Biryani",
    veg: false,
  },
  {
    id: "item-date-299",
    name: "Date Box ₹299 (Combo for Two)",
    description: "Curated meal combo for two",
    ourPrice: 299,
    baseCost: 160,
    hotelProfit: 139,
    aggregatorPrice: null,
    isAvailable: true,
    category: "Date Boxes",
    veg: true,
  },
  {
    id: "item-date-499",
    name: "Date Box ₹499 (Feast for Two)",
    description: "Full feast duo meal",
    ourPrice: 499,
    baseCost: 270,
    hotelProfit: 229,
    aggregatorPrice: null,
    isAvailable: true,
    category: "Date Boxes",
    veg: true,
  },
  {
    id: "item-date-499-oos",
    name: "Couple Combo Box",
    description: "Currently sold out",
    ourPrice: 499,
    baseCost: 250,
    hotelProfit: 249,
    aggregatorPrice: null,
    isAvailable: false,
    category: "Date Boxes",
    veg: true,
  },
  {
    id: "item-noncombo-299",
    name: "Family Butter Paneer",
    description: "Large rich paneer gravy",
    ourPrice: 299,
    baseCost: 150,
    hotelProfit: 149,
    aggregatorPrice: null,
    isAvailable: true,
    category: "Main Course",
    veg: true,
  },
];

describe("togetherHelpers", () => {
  describe("Opposite-Craving Builder", () => {
    it("matches only real available items and excludes unavailable items", () => {
      const spicy = filterItemsByCraving(SAMPLE_MENU, "spicy");
      expect(spicy.map((i) => i.id)).toEqual(["item-spicy-tikka"]);

      const nonVeg = filterItemsByCraving(SAMPLE_MENU, "non_veg");
      expect(nonVeg).toEqual([]);
    });

    it("builds a distinct complementary pair from live menu without fabricating items", () => {
      const pair = buildOppositeCravingPair(SAMPLE_MENU, "spicy", "sweet");
      expect(pair.suggestedPair).not.toBeNull();
      expect(pair.suggestedPair?.[0].id).toBe("item-spicy-tikka");
      expect(pair.suggestedPair?.[1].id).toBe("item-sweet-gulab");

      const impossible = buildOppositeCravingPair(SAMPLE_MENU, "spicy", "non_veg");
      expect(impossible.suggestedPair).toBeNull();
    });
  });

  describe("Budget Date Boxes (₹299 / ₹499)", () => {
    it("returns only real available ₹299/₹499 combo/date-box MenuItems", () => {
      const boxes = findBudgetDateBoxes(SAMPLE_MENU);
      expect(boxes.map((b) => b.id)).toEqual(["item-date-299", "item-date-499"]);
    });

    it("excludes unavailable combos and non-combo items priced at ₹299", () => {
      const boxes = findBudgetDateBoxes(SAMPLE_MENU);
      expect(boxes.some((b) => b.id === "item-date-499-oos")).toBe(false);
      expect(boxes.some((b) => b.id === "item-noncombo-299")).toBe(false);
    });
  });

  describe("Spin-the-Wheel Picker", () => {
    it("returns null for empty options and deterministic index for unit random values", () => {
      expect(pickWheelOption([])).toBeNull();
      expect(pickWheelOption(["A", "B", "C"], 0)).toEqual({ index: 0, item: "A" });
      expect(pickWheelOption(["A", "B", "C"], 0.5)).toEqual({ index: 1, item: "B" });
      expect(pickWheelOption(["A", "B", "C"], 0.9999)).toEqual({ index: 2, item: "C" });
    });
  });

  describe("Replay Our Date Revalidation", () => {
    it("drops deleted/out-of-stock items with reasons and replaces stale historical prices", () => {
      const result = revalidateReplayItems(
        [
          { itemId: "item-spicy-tikka", name: "Paneer Tikka Masala", qty: 2, ourPrice: 210 },
          { itemId: "item-unavailable-biryani", name: "Chicken Biryani", qty: 1, ourPrice: 280 },
          { itemId: "item-deleted", name: "Old Seasonal Shake", qty: 1, ourPrice: 120 },
        ],
        SAMPLE_MENU
      );

      expect(result.validItems).toHaveLength(1);
      expect(result.validItems[0].itemId).toBe("item-spicy-tikka");
      expect(result.validItems[0].ourPrice).toBe(240);
      expect(result.validItems[0].qty).toBe(2);

      expect(result.priceChanges).toEqual([
        {
          itemId: "item-spicy-tikka",
          name: "Paneer Tikka Masala",
          oldPrice: 210,
          newPrice: 240,
        },
      ]);

      expect(result.removedItems).toEqual([
        {
          itemId: "item-unavailable-biryani",
          name: "Chicken Biryani",
          reason: "Currently out of stock",
        },
        {
          itemId: "item-deleted",
          name: "Old Seasonal Shake",
          reason: "No longer on the menu",
        },
      ]);
    });
  });

  describe("Discreet Mode orderNotes composition", () => {
    it("appends discreet packaging request without modifying notes when disabled", () => {
      expect(composeOrderNotesWithDiscreet("Less spicy", false)).toEqual({
        note: "Less spicy",
        truncated: false,
      });

      expect(composeOrderNotesWithDiscreet("", true)).toEqual({
        note: DISCREET_MODE_NOTE,
        truncated: false,
      });

      expect(composeOrderNotesWithDiscreet("No onion", true)).toEqual({
        note: `No onion | ${DISCREET_MODE_NOTE}`,
        truncated: false,
      });
    });

    it("does not duplicate discreet note and strictly enforces MAX_ORDER_NOTES_LENGTH (300)", () => {
      const alreadyHas = composeOrderNotesWithDiscreet(`Extra spoon | ${DISCREET_MODE_NOTE}`, true);
      expect(alreadyHas.note).toBe(`Extra spoon | ${DISCREET_MODE_NOTE}`);

      const longNotes = "a".repeat(310);
      const composed = composeOrderNotesWithDiscreet(longNotes, true);
      expect(composed.truncated).toBe(true);
      expect(composed.note).not.toBeNull();
      expect(composed.note!.length).toBeLessThanOrEqual(MAX_ORDER_NOTES_LENGTH);
      expect(composed.note!.endsWith(DISCREET_MODE_NOTE)).toBe(true);
    });
  });

  describe("50/50 Split Calculator & WhatsApp Share", () => {
    it("splits even and odd rupee totals accurately so shares always sum to total", () => {
      const even = calculateSplitBill(500, 2);
      expect(even.shares).toEqual([250, 250]);
      expect(even.primaryShare + even.partnerShare).toBe(500);

      const odd = calculateSplitBill(299, 2);
      expect(odd.shares).toEqual([150, 149]);
      expect(odd.primaryShare).toBe(150);
      expect(odd.partnerShare).toBe(149);
      expect(odd.shares.reduce((s, n) => s + n, 0)).toBe(299);

      const threeWay = calculateSplitBill(100, 3);
      expect(threeWay.shares).toEqual([34, 33, 33]);
      expect(threeWay.shares.reduce((s, n) => s + n, 0)).toBe(100);
    });

    it("builds a valid wa.me share URL with order code and accurate odd-rupee split", () => {
      const share = buildSplitWhatsAppShare({
        totalAmount: 299,
        peopleCount: 2,
        orderCode: "ORD1234",
      });
      expect(share.url.startsWith("https://wa.me/?text=")).toBe(true);
      expect(share.text).toContain("Order #ORD1234");
      expect(share.text).toContain("Total: ₹299");
      expect(share.text).toContain("Host ₹150 | Your share ₹149");
    });
  });

  describe("TWP-001 — evaluateTogetherOrderingEligibility", () => {
    const resolvedBranch = {
      merchantId: "branch-a",
      branchName: "Gangaram Begusarai",
      isOnline: true,
    };
    const onlineStorefront = {
      merchantId: "branch-a",
      name: "Gangaram Begusarai",
      isOnline: true,
    };

    it("blocks unset, resolving, unserviceable, branch_offline, and error location states", () => {
      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "unset",
          resolvedBranch: null,
          selectedStorefront: onlineStorefront,
        })
      ).toMatchObject({ allowed: false, reason: "LOCATION_UNSET" });

      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "resolving",
          resolvedBranch: null,
          selectedStorefront: onlineStorefront,
        })
      ).toMatchObject({ allowed: false, reason: "LOCATION_RESOLVING" });

      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "unserviceable",
          resolvedBranch: null,
          selectedStorefront: onlineStorefront,
        })
      ).toMatchObject({ allowed: false, reason: "UNSERVICEABLE" });

      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "branch_offline",
          resolvedBranch: { ...resolvedBranch, isOnline: false },
          selectedStorefront: onlineStorefront,
        })
      ).toMatchObject({ allowed: false, reason: "BRANCH_OFFLINE" });

      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "error",
          resolvedBranch: null,
          selectedStorefront: onlineStorefront,
        })
      ).toMatchObject({ allowed: false, reason: "LOCATION_ERROR" });
    });

    it("blocks missing resolvedBranch, missing storefront, branch mismatch, and offline storefront", () => {
      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "serviceable",
          resolvedBranch: null,
          selectedStorefront: onlineStorefront,
        })
      ).toMatchObject({ allowed: false, reason: "LOCATION_UNSET" });

      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "serviceable",
          resolvedBranch,
          selectedStorefront: null,
        })
      ).toMatchObject({ allowed: false, reason: "NO_STOREFRONT" });

      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "serviceable",
          resolvedBranch,
          selectedStorefront: {
            merchantId: "branch-b",
            name: "Gangaram Patna",
            isOnline: true,
          },
        })
      ).toMatchObject({ allowed: false, reason: "BRANCH_MISMATCH" });

      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "serviceable",
          resolvedBranch,
          selectedStorefront: {
            merchantId: "branch-a",
            name: "Gangaram Begusarai",
            isOnline: false,
          },
        })
      ).toMatchObject({ allowed: false, reason: "STOREFRONT_OFFLINE" });
    });

    it("allows ordering ONLY for a serviceable, matching, online storefront", () => {
      expect(
        evaluateTogetherOrderingEligibility({
          locationStatus: "serviceable",
          resolvedBranch,
          selectedStorefront: onlineStorefront,
        })
      ).toEqual({ allowed: true, reason: null, message: null });
    });
  });

  describe("TWP-008 — formatCravingPairSummary & room item aggregation", () => {
    it("formats overlapping single-dish match cleanly without duplicating the dish", () => {
      const dish = SAMPLE_MENU[0];
      const summary = formatCravingPairSummary([dish, dish]);

      expect(summary).toEqual({
        isSharedSingleMatch: true,
        label: "Shared Craving Match",
        headline: "Shared Match: Paneer Tikka Masala (₹240)",
        subtitle: "Both cravings matched this dish",
        buttonLabel: "Add Dish · ₹240",
        totalPrice: 240,
      });
    });

    it("formats distinct-dish craving pair with combined price", () => {
      const summary = formatCravingPairSummary([SAMPLE_MENU[0], SAMPLE_MENU[1]]);

      expect(summary).toEqual({
        isSharedSingleMatch: false,
        label: "Suggested Duo Match",
        headline: "Paneer Tikka Masala (₹240) + Hot Gulab Jamun (2 pcs) (₹90)",
        subtitle: null,
        buttonLabel: "Add Pair · ₹330",
        totalPrice: 330,
      });
    });

    it("aggregates shared room items by itemId before live menu revalidation", () => {
      const aggregated = aggregateRoomItemsForRevalidation([
        { itemId: "item-spicy-tikka", name: "Paneer Tikka Masala", ourPrice: 210, qty: 1 },
        { itemId: "item-spicy-tikka", name: "Paneer Tikka Masala", ourPrice: 210, qty: 2 },
        { itemId: "  ", name: "Invalid", ourPrice: 50, qty: 1 },
        { itemId: "item-sweet-gulab", name: "Hot Gulab Jamun", ourPrice: 90, qty: 1 },
      ]);

      expect(aggregated).toEqual([
        { itemId: "item-spicy-tikka", name: "Paneer Tikka Masala", ourPrice: 210, qty: 3 },
        { itemId: "item-sweet-gulab", name: "Hot Gulab Jamun", ourPrice: 90, qty: 1 },
      ]);
    });
  });
});
