import type { User, IdTokenResult } from "firebase/auth";

/**
 * Exact non-parameterized customer-facing routes.
 * NOTE: `/menu`, `/orders/*`, and `/profile/*` do not exist in src/app/ and fail closed.
 */
export const CUSTOMER_SURFACE_EXACT_ROUTES: readonly string[] = [
  "/",
  "/orders",
  "/profile",
  "/cart",
  "/checkout",
  "/notifications",
  "/settings/notifications",
  "/help",
  "/privacy",
  "/terms",
  "/refund-policy",
  "/together",
  "/track/partner",
];

/**
 * Dynamic single-segment customer route prefixes.
 */
export const CUSTOMER_SURFACE_DYNAMIC_PREFIXES: readonly string[] = [
  "/h/",
  "/order/",
  "/track/",
  "/together/room/",
];

const CUSTOMER_EXACT_SET = new Set<string>(CUSTOMER_SURFACE_EXACT_ROUTES);

function normalizePathname(pathname: string | null | undefined): string | null {
  if (typeof pathname !== "string") return null;
  const withoutQueryOrHash = pathname.split(/[?#]/, 1)[0]?.trim() ?? "";
  if (!withoutQueryOrHash.startsWith("/")) return null;
  const collapsed = withoutQueryOrHash.replace(/\/{2,}/g, "/");
  if (collapsed.length > 1 && collapsed.endsWith("/")) {
    return collapsed.slice(0, -1);
  }
  return collapsed;
}

/**
 * A. Route-only classification policy (positive allowlist, fail-closed).
 */
export function isCustomerSurfaceRoute(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizePathname(pathname);
  if (!normalized) return false;

  if (CUSTOMER_EXACT_SET.has(normalized)) {
    return true;
  }

  for (const prefix of CUSTOMER_SURFACE_DYNAMIC_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      const remainder = normalized.slice(prefix.length);
      if (
        remainder.length > 0 &&
        !remainder.includes("/") &&
        remainder !== "." &&
        remainder !== ".."
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * B. Navigation visibility policy for customer Orders entry in shared chrome.
 * Visible to both guests and authenticated users on approved customer routes;
 * hidden on portal, auth, onboarding, system, and unclassified routes.
 */
export function shouldShowCustomerOrdersNav(
  pathname: string | null | undefined
): boolean {
  return isCustomerSurfaceRoute(pathname);
}

export interface ActiveOrderSubscriptionEligibilityParams {
  pathname: string | null | undefined;
  user: Pick<User, "uid"> | null | undefined;
  claims: IdTokenResult["claims"] | Record<string, unknown> | null | undefined;
  authLoading: boolean;
  claimsReady: boolean;
}

/**
 * C. Active-order Firestore listener eligibility policy.
 * Requires an approved customer surface, resolved auth, non-null resolved claims,
 * and an authenticated UID. Guests and pending/failed claims start zero listeners.
 */
export function canSubscribeToActiveOrders(
  params: ActiveOrderSubscriptionEligibilityParams
): boolean {
  if (!isCustomerSurfaceRoute(params.pathname)) return false;
  if (params.authLoading || !params.claimsReady) return false;
  if (!params.user || typeof params.user.uid !== "string" || params.user.uid.length === 0) {
    return false;
  }
  if (!params.claims || typeof params.claims !== "object") {
    return false;
  }
  return true;
}
