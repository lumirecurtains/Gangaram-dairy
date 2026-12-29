// ============================================================
// PURE REORDER & REVALIDATION HELPERS
// Stage 5 — Batch 2A: Extracted from CustomerOrderCard.tsx so
// /, /checkout, /together, and LocationPickerModal never pull
// the CustomerOrderCard UI chunk into their bundles.
// ============================================================

import type { CartItem } from "@/lib/contexts/CartContext";
import type {
  LocationResolutionStatus,
  ResolvedBranchDTO,
} from "@/lib/location/types";
import {
  revalidateReplayItems,
  type PastOrderItemLike,
  type ReplayRevalidationResult,
  type TogetherMenuItem,
} from "@/lib/together/togetherHelpers";

export function checkReorderBranchCompatibility(params: {
  orderMerchantId: string;
  locationStatus: LocationResolutionStatus;
  resolvedBranch: ResolvedBranchDTO | null;
}): { compatible: true } | { compatible: false; message: string } {
  if (params.locationStatus === "unserviceable") {
    return {
      compatible: false,
      message:
        "Your current delivery location is not serviceable. Change your location before reordering.",
    };
  }
  if (
    params.locationStatus === "serviceable" &&
    params.resolvedBranch &&
    params.resolvedBranch.merchantId !== params.orderMerchantId
  ) {
    return {
      compatible: false,
      message: `This order was placed with a different branch than your active delivery branch (${params.resolvedBranch.branchName}). Update your location or browse your local branch menu to order.`,
    };
  }
  return { compatible: true };
}

export interface ReorderValidationResult {
  validItems: CartItem[];
  removedItems: ReplayRevalidationResult["removedItems"];
  priceChanges: ReplayRevalidationResult["priceChanges"];
}

export interface LegacyAwarePastOrderItem {
  itemId?: string | null;
  name: string;
  qty: number;
  ourPrice: number;
}

/**
 * Validates past order items against live merchant menu records before adding to cart.
 * - Rejects legacy items missing a valid itemId (never fabricates IDs).
 * - Uses trusted live menu ourPrice, baseCost, and hotelProfit (never invents 0 for missing/untrusted pricing).
 * - Reuses revalidateReplayItems for eligible items and attaches live `veg` metadata.
 * Note: Server-side POST /api/v1/orders remains the final authoritative pricing/security check.
 */
export function revalidateOrderItemsForReorder(
  orderItems: ReadonlyArray<LegacyAwarePastOrderItem>,
  liveMenu: ReadonlyArray<TogetherMenuItem>
): ReorderValidationResult {
  const preRemoved: ReplayRevalidationResult["removedItems"] = [];
  const eligiblePastItems: PastOrderItemLike[] = [];

  const liveById = new Map<string, TogetherMenuItem>();
  const trustedLiveMenu: TogetherMenuItem[] = [];

  for (const live of liveMenu) {
    if (!live || typeof live.id !== "string" || !live.id.trim()) continue;
    liveById.set(live.id, live);
  }

  for (const past of orderItems) {
    const rawId = typeof past.itemId === "string" ? past.itemId.trim() : "";
    if (!rawId) {
      preRemoved.push({
        itemId: "",
        name: past.name || "Unavailable item",
        reason: "Legacy item reference unavailable",
      });
      continue;
    }

    const live = liveById.get(rawId);
    if (live && live.isAvailable === true) {
      const hasTrustedOurPrice =
        typeof live.ourPrice === "number" && Number.isFinite(live.ourPrice) && live.ourPrice >= 0;
      const hasTrustedBaseCost =
        typeof live.baseCost === "number" && Number.isFinite(live.baseCost) && live.baseCost >= 0;
      const hasTrustedProfit =
        live.hotelProfit === undefined ||
        (typeof live.hotelProfit === "number" && Number.isFinite(live.hotelProfit));

      if (!hasTrustedOurPrice || !hasTrustedBaseCost || !hasTrustedProfit) {
        preRemoved.push({
          itemId: rawId,
          name: live.name || past.name,
          reason: "Live pricing unavailable",
        });
        continue;
      }

      trustedLiveMenu.push(live);
    } else if (live) {
      // Pass unavailable items to revalidateReplayItems so it emits the standard out-of-stock reason
      trustedLiveMenu.push(live);
    }

    eligiblePastItems.push({
      itemId: rawId,
      name: past.name,
      qty: past.qty,
      ourPrice: past.ourPrice,
    });
  }

  const revalidated = revalidateReplayItems(eligiblePastItems, trustedLiveMenu);

  const validItems: CartItem[] = revalidated.validItems.map((item) => {
    const live = liveById.get(item.itemId);
    const trustedBaseCost = live!.baseCost as number;
    const trustedHotelProfit =
      typeof live?.hotelProfit === "number" && Number.isFinite(live.hotelProfit)
        ? live.hotelProfit
        : item.ourPrice - trustedBaseCost;

    return {
      ...item,
      baseCost: trustedBaseCost,
      hotelProfit: trustedHotelProfit,
      veg: typeof live?.veg === "boolean" ? live.veg : undefined,
    };
  });

  return {
    validItems,
    removedItems: [...preRemoved, ...revalidated.removedItems],
    priceChanges: revalidated.priceChanges,
  };
}

export function formatReorderFeedback(result: ReorderValidationResult): {
  type: "success" | "error";
  message: string;
} {
  if (result.validItems.length === 0) {
    const reasons = result.removedItems
      .slice(0, 2)
      .map((r) => `${r.name} (${r.reason})`)
      .join(", ");
    return {
      type: "error",
      message: reasons
        ? `Cannot reorder: ${reasons}${result.removedItems.length > 2 ? ` +${result.removedItems.length - 2} more` : ""}.`
        : "None of the items from this order are currently available.",
    };
  }

  const notes: string[] = [];
  if (result.removedItems.length > 0) {
    notes.push(`${result.removedItems.length} unavailable skipped`);
  }
  if (result.priceChanges.length > 0) {
    notes.push(`${result.priceChanges.length} updated to live price`);
  }

  return {
    type: "success",
    message:
      notes.length > 0
        ? `Added ${result.validItems.length} available item(s) to cart (${notes.join(", ")}).`
        : "Items added to cart with verified live prices.",
  };
}
