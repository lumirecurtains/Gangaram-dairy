import { parseRawClaims, type UserRole } from "@/lib/auth/tokenClaimsHelper";

export const MAX_PROFILE_NAME_LENGTH = 100;

export type ProfileNameValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

export function validateProfileName(raw: string): ProfileNameValidationResult {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return { ok: false, error: "Please enter your name." };
  }
  if (normalized.length > MAX_PROFILE_NAME_LENGTH) {
    return {
      ok: false,
      error: `Name cannot exceed ${MAX_PROFILE_NAME_LENGTH} characters.`,
    };
  }
  return { ok: true, value: normalized };
}

export type SyncProfileNameResult =
  | { status: "invalid"; error: string }
  | { status: "firestore_failed"; error: string }
  | { status: "partial_auth_failed"; savedName: string; error: string }
  | { status: "synced"; savedName: string };

/**
 * Persists the customer's name to Firestore FIRST (authoritative for orders/kitchen),
 * then synchronizes Firebase Auth displayName and triggers a best-effort ID token refresh.
 * Never updates Firebase Auth if the Firestore write fails.
 */
export async function syncProfileName(params: {
  rawName: string;
  persistFirestoreName: (name: string) => Promise<void>;
  updateAuthDisplayName: (name: string) => Promise<void>;
  refreshIdToken?: () => Promise<void>;
}): Promise<SyncProfileNameResult> {
  const validation = validateProfileName(params.rawName);
  if (!validation.ok) {
    return { status: "invalid", error: validation.error };
  }

  const normalizedName = validation.value;

  try {
    await params.persistFirestoreName(normalizedName);
  } catch (err: unknown) {
    return {
      status: "firestore_failed",
      error:
        err instanceof Error && err.message
          ? err.message
          : "Failed to save your name. Please try again.",
    };
  }

  try {
    await params.updateAuthDisplayName(normalizedName);
  } catch (err: unknown) {
    return {
      status: "partial_auth_failed",
      savedName: normalizedName,
      error:
        err instanceof Error && err.message
          ? err.message
          : "Saved for orders, but account display sync failed.",
    };
  }

  if (params.refreshIdToken) {
    try {
      await params.refreshIdToken();
    } catch {
      // Non-fatal: Firestore and Auth displayName are already synced.
    }
  }

  return { status: "synced", savedName: normalizedName };
}

/**
 * Best-effort background reconciliation when Firestore already holds a saved name
 * that differs from Firebase Auth's displayName. Never throws.
 */
export async function reconcileAuthDisplayName(params: {
  firestoreName: string | null | undefined;
  authDisplayName: string | null | undefined;
  updateAuthDisplayName: (name: string) => Promise<void>;
  refreshIdToken?: () => Promise<void>;
}): Promise<"reconciled" | "skipped" | "failed"> {
  if (typeof params.firestoreName !== "string") {
    return "skipped";
  }

  const validation = validateProfileName(params.firestoreName);
  if (!validation.ok) {
    return "skipped";
  }

  const currentAuthName =
    typeof params.authDisplayName === "string"
      ? params.authDisplayName.replace(/\s+/g, " ").trim()
      : "";

  if (currentAuthName === validation.value) {
    return "skipped";
  }

  try {
    await params.updateAuthDisplayName(validation.value);
    if (params.refreshIdToken) {
      await params.refreshIdToken().catch(() => {});
    }
    return "reconciled";
  } catch {
    return "failed";
  }
}

/**
 * Resolves Razorpay checkout prefill customer name with strict precedence:
 * 1) order.customerName  2) user.displayName  3) "Customer"
 */
export function resolveRazorpayPrefillName(params: {
  orderCustomerName?: string | null;
  authDisplayName?: string | null;
}): string {
  const fromOrder =
    typeof params.orderCustomerName === "string"
      ? params.orderCustomerName.replace(/\s+/g, " ").trim()
      : "";
  if (fromOrder) return fromOrder;

  const fromAuth =
    typeof params.authDisplayName === "string"
      ? params.authDisplayName.replace(/\s+/g, " ").trim()
      : "";
  if (fromAuth) return fromAuth;

  return "Customer";
}

/**
 * Derives canonical non-customer staff roles from boolean Firebase custom claims.
 * Fails closed to [] for customers or stale claims.role strings.
 */
export function getActiveStaffRoles(claims: unknown): UserRole[] {
  const parsed = parseRawClaims(claims);
  const roles: UserRole[] = [];

  if (parsed.isSuperAdmin) roles.push("super_admin");
  if (parsed.isSupportAgent) roles.push("support_agent");
  if (parsed.isHotelAdmin) roles.push("hotel_admin");
  if (parsed.isMerchantStaff) roles.push("merchant_staff");
  if (parsed.isRider) roles.push("rider");

  return roles;
}
