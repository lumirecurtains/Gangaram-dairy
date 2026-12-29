// ============================================================
// TOKEN CLAIMS HELPER — Gangaram Client
// Module 8 — UX-only helpers for reading and formatting claims
// ============================================================

import type { IdTokenResult } from "firebase/auth";

export type UserRole =
  | "customer"
  | "merchant_staff"
  | "hotel_admin"
  | "rider"
  | "support_agent"
  | "super_admin";

export interface ParsedClaims {
  isSuperAdmin: boolean;
  isSupportAgent: boolean;
  isHotelAdmin: boolean;
  isMerchantStaff: boolean;
  isRider: boolean;
  merchantId: string | null;
}

export interface DashboardShortcut {
  id: "admin" | "hotel" | "kitchen" | "driver";
  label: string;
  shortLabel: string;
  scopeLabel: string;
  href: "/admin" | "/hotel" | "/kitchen" | "/driver";
}

const EMPTY_CLAIMS: ParsedClaims = {
  isSuperAdmin: false,
  isSupportAgent: false,
  isHotelAdmin: false,
  isMerchantStaff: false,
  isRider: false,
  merchantId: null,
};

function isParsedClaims(value: unknown): value is ParsedClaims {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.isSuperAdmin === "boolean" &&
    typeof record.isSupportAgent === "boolean" &&
    typeof record.isHotelAdmin === "boolean" &&
    typeof record.isMerchantStaff === "boolean" &&
    typeof record.isRider === "boolean"
  );
}

/**
 * Strictly parses raw Firebase custom claims into canonical boolean flags.
 * Only strict boolean `true` values grant role access (fails closed on malformed/string claims).
 */
export function parseRawClaims(rawClaims: unknown): ParsedClaims {
  if (!rawClaims || typeof rawClaims !== "object" || Array.isArray(rawClaims)) {
    return { ...EMPTY_CLAIMS };
  }

  const claims = rawClaims as Record<string, unknown>;
  return {
    isSuperAdmin: claims.super_admin === true,
    isSupportAgent: claims.support_agent === true,
    isHotelAdmin: claims.hotel_admin === true,
    isMerchantStaff: claims.merchant_staff === true,
    isRider: claims.rider === true,
    merchantId:
      typeof claims.merchantId === "string" && claims.merchantId.trim().length > 0
        ? claims.merchantId
        : null,
  };
}

export function parseClaims(tokenResult: IdTokenResult | null): ParsedClaims {
  if (!tokenResult?.claims) {
    return { ...EMPTY_CLAIMS };
  }

  return parseRawClaims(tokenResult.claims);
}

/**
 * Checks whether the given role has kitchen dashboard access.
 */
export function canAccessKitchen(claims: ParsedClaims): boolean {
  return claims.isMerchantStaff || claims.isHotelAdmin || claims.isSuperAdmin;
}

export function canAccessHotelAdmin(claims: ParsedClaims): boolean {
  return claims.isHotelAdmin || claims.isSuperAdmin;
}

export function canAccessDriverDashboard(claims: ParsedClaims): boolean {
  return claims.isRider;
}

export function canAccessAdmin(claims: ParsedClaims): boolean {
  return claims.isSuperAdmin || claims.isSupportAgent;
}

/**
 * Derives the ordered, deduplicated list of dashboard portals authorized by
 * canonical boolean role claims. Never reads a stale `claims.role` string and
 * fails closed to `[]` for customers or malformed/unknown claims.
 */
export function getAccessibleDashboards(
  claims: ParsedClaims | IdTokenResult["claims"] | Record<string, unknown> | null | undefined
): DashboardShortcut[] {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    return [];
  }

  const parsed = isParsedClaims(claims) ? claims : parseRawClaims(claims);
  const dashboards: DashboardShortcut[] = [];

  if (canAccessAdmin(parsed)) {
    dashboards.push({
      id: "admin",
      label: "Admin Dashboard",
      shortLabel: "Admin",
      scopeLabel: "All branches",
      href: "/admin",
    });
  }
  if (canAccessHotelAdmin(parsed)) {
    dashboards.push({
      id: "hotel",
      label: "Hotel Dashboard",
      shortLabel: "Hotel",
      scopeLabel: parsed.isSuperAdmin ? "All branches (switchable)" : "Assigned branch",
      href: "/hotel",
    });
  }
  if (canAccessKitchen(parsed)) {
    dashboards.push({
      id: "kitchen",
      label: "Kitchen Dashboard",
      shortLabel: "Kitchen",
      scopeLabel: parsed.isSuperAdmin ? "All branches (switchable)" : "Assigned branch",
      href: "/kitchen",
    });
  }
  if (canAccessDriverDashboard(parsed)) {
    dashboards.push({
      id: "driver",
      label: "Driver Dashboard",
      shortLabel: "Driver",
      scopeLabel: "Your deliveries",
      href: "/driver",
    });
  }

  return dashboards;
}

/**
 * Returns a human-readable label for a role.
 */
export function getRoleLabel(role: UserRole): string {
  const labels: Record<UserRole, string> = {
    customer: "Customer",
    hotel_admin: "Hotel Admin",
    merchant_staff: "Restaurant Staff",
    rider: "Delivery Rider",
    support_agent: "Support Agent",
    super_admin: "Super Admin",
  };
  return labels[role] || "Unknown";
}

/**
 * Returns the color token for a role badge.
 */
export function getRoleBadgeColor(role: UserRole): string {
  const colors: Record<UserRole, string> = {
    customer: "var(--text-secondary)",
    hotel_admin: "var(--accent)",
    merchant_staff: "var(--accent)",
    rider: "var(--primary)",
    support_agent: "var(--warning)",
    super_admin: "var(--error)",
  };
  return colors[role] || "var(--text-secondary)";
}
