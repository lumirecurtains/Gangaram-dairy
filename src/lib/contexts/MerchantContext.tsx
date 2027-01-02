"use client";

import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "./AuthContext";
import { isValidMerchantId } from "@/lib/dispatch/presence";

export interface MerchantContextType {
  merchantId: string | null;
  isSuperAdmin: boolean;
  hasFixedMerchantClaim: boolean;
  selectBranchForSuperAdmin: (merchantId: string | null) => void;
}

/**
 * Pure fail-closed merchant scope resolver.
 * - Never falls back to any demo merchant ID.
 * - Grants a merchantId ONLY when:
 *     (a) User holds a valid merchant-scoped role (hotel_admin, merchant_staff, super_admin)
 *         and claims.merchantId passes isValidMerchantId(), OR
 *     (b) User is super_admin and explicitly selected a valid branch via the layout UI.
 * - Returns null in every other case.
 */
export function resolveScopedMerchantId(params: {
  claims: Record<string, unknown> | null | undefined;
  selectedSuperAdminBranchId?: string | null;
}): {
  merchantId: string | null;
  isSuperAdmin: boolean;
  hasFixedMerchantClaim: boolean;
} {
  const claims = params.claims ?? null;
  const isSuperAdmin = claims?.super_admin === true;
  const hasMerchantRole = Boolean(
    claims?.hotel_admin === true ||
      claims?.merchant_staff === true ||
      isSuperAdmin
  );

  if (!hasMerchantRole) {
    return { merchantId: null, isSuperAdmin: false, hasFixedMerchantClaim: false };
  }

  const claimMerchantId = claims?.merchantId;
  const validClaimMerchantId = isValidMerchantId(claimMerchantId) ? claimMerchantId : null;

  if (isSuperAdmin) {
    const selectedBranchId = isValidMerchantId(params.selectedSuperAdminBranchId)
      ? params.selectedSuperAdminBranchId
      : null;
    return {
      merchantId: selectedBranchId ?? validClaimMerchantId,
      isSuperAdmin: true,
      hasFixedMerchantClaim: false,
    };
  }

  if (validClaimMerchantId) {
    return {
      merchantId: validClaimMerchantId,
      isSuperAdmin: false,
      hasFixedMerchantClaim: true,
    };
  }

  return {
    merchantId: null,
    isSuperAdmin: false,
    hasFixedMerchantClaim: false,
  };
}

const MerchantContext = createContext<MerchantContextType | undefined>(undefined);

export function MerchantProvider({ children }: { children: ReactNode }) {
  const { claims, claimsReady } = useAuth();
  const [selectedSuperAdminBranchId, setSelectedSuperAdminBranchId] = useState<string | null>(
    null
  );

  const selectBranchForSuperAdmin = useCallback((nextMerchantId: string | null) => {
    if (nextMerchantId === null || nextMerchantId === "") {
      setSelectedSuperAdminBranchId(null);
      return;
    }
    setSelectedSuperAdminBranchId(isValidMerchantId(nextMerchantId) ? nextMerchantId : null);
  }, []);

  const resolved = resolveScopedMerchantId({
    claims: claimsReady ? (claims as Record<string, unknown> | null) : null,
    selectedSuperAdminBranchId: claimsReady ? selectedSuperAdminBranchId : null,
  });

  return (
    <MerchantContext.Provider
      value={{
        merchantId: resolved.merchantId,
        isSuperAdmin: resolved.isSuperAdmin,
        hasFixedMerchantClaim: resolved.hasFixedMerchantClaim,
        selectBranchForSuperAdmin,
      }}
    >
      {children}
    </MerchantContext.Provider>
  );
}

export function useMerchant() {
  const ctx = useContext(MerchantContext);
  if (!ctx) throw new Error("useMerchant must be used within MerchantProvider");
  return ctx;
}
