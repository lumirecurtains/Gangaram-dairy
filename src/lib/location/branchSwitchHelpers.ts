// ============================================================
// PURE BRANCH-SWITCH & CHECKOUT ELIGIBILITY HELPERS
// Stage 5 — Batch 2A: Extracted from LocationPickerModal.tsx so
// /checkout never pulls LocationPickerModal UI into its bundle.
// ============================================================

import { collection, getDocs } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import {
  resolveLocationViaApi,
  type PendingBranchSwitch,
} from "@/lib/contexts/LocationContext";
import type {
  CartItem,
  PendingSwitchPriceChange,
  PendingSwitchRemovedItem,
} from "@/lib/contexts/CartContext";
import {
  revalidateOrderItemsForReorder,
  type ReorderValidationResult,
} from "@/lib/order/reorderHelpers";
import type { TogetherMenuItem } from "@/lib/together/togetherHelpers";
import type {
  BranchResolutionResponse,
  LocationResolutionStatus,
  ResolvedBranchDTO,
  SelectedLocation,
} from "@/lib/location/types";

export type CheckoutBranchEligibility =
  | { allowed: true; reason: null }
  | {
      allowed: false;
      reason:
        | "RESOLVING"
        | "UNSERVICEABLE"
        | "BRANCH_OFFLINE"
        | "LOCATION_ERROR"
        | "BRANCH_MISMATCH";
      message: string;
    };

/**
 * Pure checkout branch-mismatch & serviceability guard (Batch 5 D4).
 * Prevents checkout when location is still resolving, unserviceable, offline,
 * errored, or resolved to a different branch than the active cart.
 */
export function evaluateCheckoutBranchEligibility(params: {
  locationStatus: LocationResolutionStatus;
  resolvedBranch: ResolvedBranchDTO | null;
  cartMerchantId: string | null;
  cartItemCount: number;
}): CheckoutBranchEligibility {
  if (params.cartItemCount === 0 || !params.cartMerchantId) {
    return { allowed: true, reason: null };
  }
  if (params.locationStatus === "resolving") {
    return {
      allowed: false,
      reason: "RESOLVING",
      message: "Checking delivery availability for your selected address. Please wait a moment.",
    };
  }
  if (params.locationStatus === "unserviceable") {
    return {
      allowed: false,
      reason: "UNSERVICEABLE",
      message: "Your selected delivery address is outside our delivery zone.",
    };
  }
  if (params.locationStatus === "branch_offline") {
    return {
      allowed: false,
      reason: "BRANCH_OFFLINE",
      message: "The branch serving your selected address is currently offline.",
    };
  }
  if (params.locationStatus === "error") {
    return {
      allowed: false,
      reason: "LOCATION_ERROR",
      message: "Unable to verify delivery availability. Please retry selecting your address.",
    };
  }
  if (
    params.locationStatus === "serviceable" &&
    params.resolvedBranch &&
    params.resolvedBranch.merchantId !== params.cartMerchantId
  ) {
    return {
      allowed: false,
      reason: "BRANCH_MISMATCH",
      message: `Your selected address is served by ${params.resolvedBranch.branchName}, which differs from your current cart branch.`,
    };
  }
  return { allowed: true, reason: null };
}

export type LocationSwitchOrchestrationResult =
  | { outcome: "stale_ignored" }
  | { outcome: "committed_empty_cart" }
  | { outcome: "committed_same_branch"; resolution: BranchResolutionResponse }
  | { outcome: "committed_non_serviceable"; resolution: BranchResolutionResponse }
  | {
      outcome: "pending_branch_switch";
      resolution: BranchResolutionResponse;
      revalidated: ReorderValidationResult;
    };

/**
 * Pure D4 branch-switch orchestrator shared by LocationPickerModal and Checkout.
 * - Empty cart -> commits new location immediately (no modal).
 * - Non-empty cart resolving to a DIFFERENT serviceable branch -> fetches target
 *   branch live menu, revalidates cart items/prices/availability, stages pending
 *   location in LocationContext, and queues MerchantSwitchModal in CartContext
 *   without touching existing cart or committed location until user confirms.
 * - Guards against stale async responses via `isStillCurrent()`.
 */
export async function orchestrateLocationSelection(params: {
  candidateLocation: SelectedLocation;
  cartItems: ReadonlyArray<CartItem>;
  cartMerchantId: string | null;
  isStillCurrent?: () => boolean;
  resolveLocationFn?: (loc: SelectedLocation) => Promise<BranchResolutionResponse>;
  fetchTargetMenuFn?: (targetMerchantId: string) => Promise<TogetherMenuItem[]>;
  commitLocation: (loc: SelectedLocation) => Promise<BranchResolutionResponse | null> | void;
  stageBranchSwitch: (pending: Omit<PendingBranchSwitch, "requestId">) => void;
  queueCartSwitch: (switchParams: {
    targetMerchantId: string;
    targetMerchantName: string;
    validItems: CartItem[];
    removedItems: PendingSwitchRemovedItem[];
    priceChanges: PendingSwitchPriceChange[];
  }) => string | null;
}): Promise<LocationSwitchOrchestrationResult> {
  const isCurrent = params.isStillCurrent ?? (() => true);

  // Empty cart: commit directly via LocationContext without modal
  if (params.cartItems.length === 0 || !params.cartMerchantId) {
    await params.commitLocation(params.candidateLocation);
    return { outcome: "committed_empty_cart" };
  }

  const resolveFn = params.resolveLocationFn ?? ((loc) => resolveLocationViaApi(loc));
  const resolution = await resolveFn(params.candidateLocation);

  if (!isCurrent()) {
    return { outcome: "stale_ignored" };
  }

  // Non-serviceable or offline branch -> commit location directly so UI shows explicit state
  if (resolution.status !== "serviceable" || !resolution.branch) {
    await params.commitLocation(params.candidateLocation);
    return { outcome: "committed_non_serviceable", resolution };
  }

  // Same branch as current cart -> commit directly without modal
  if (resolution.branch.merchantId === params.cartMerchantId) {
    await params.commitLocation(params.candidateLocation);
    return { outcome: "committed_same_branch", resolution };
  }

  // Different serviceable branch with non-empty cart -> D4 live menu revalidation
  const fetchMenu =
    params.fetchTargetMenuFn ??
    (async (targetMerchantId: string) => {
      const db = getFirebaseFirestore();
      const snap = await getDocs(collection(db, `merchants/${targetMerchantId}/menus`));
      return snap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as Omit<TogetherMenuItem, "id">) }) as TogetherMenuItem
      );
    });

  const liveMenu = await fetchMenu(resolution.branch.merchantId);

  if (!isCurrent()) {
    return { outcome: "stale_ignored" };
  }

  const revalidated = revalidateOrderItemsForReorder(params.cartItems, liveMenu);

  params.stageBranchSwitch({
    candidateLocation: params.candidateLocation,
    targetBranch: resolution.branch,
    resolution,
    currentMerchantId: params.cartMerchantId,
  });

  params.queueCartSwitch({
    targetMerchantId: resolution.branch.merchantId,
    targetMerchantName: resolution.branch.branchName,
    validItems: revalidated.validItems,
    removedItems: revalidated.removedItems,
    priceChanges: revalidated.priceChanges,
  });

  return {
    outcome: "pending_branch_switch",
    resolution,
    revalidated,
  };
}
