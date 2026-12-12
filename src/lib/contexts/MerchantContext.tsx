"use client";

import { createContext, useContext, ReactNode } from "react";
import { useAuth } from "./AuthContext";
import { KITCHEN_CONFIG } from "../config/constants";

interface MerchantContextType {
  merchantId: string;
}

const MerchantContext = createContext<MerchantContextType | undefined>(undefined);

export function MerchantProvider({ children }: { children: ReactNode }) {
  const { claims } = useAuth();
  
  // Read 'merchantId' from Firebase Auth Custom Claims for Hotel Admins, Staff, or Super Admins.
  // Fallback to the configuration constant for current dev flow.
  const hasMerchantRole = Boolean(
    claims?.hotel_admin || claims?.merchant_staff || claims?.super_admin
  );
  const merchantId =
    hasMerchantRole && claims?.merchantId
      ? String(claims.merchantId)
      : KITCHEN_CONFIG.DEMO_MERCHANT_ID;

  return (
    <MerchantContext.Provider value={{ merchantId }}>
      {children}
    </MerchantContext.Provider>
  );
}

export function useMerchant() {
  const ctx = useContext(MerchantContext);
  if (!ctx) throw new Error("useMerchant must be used within MerchantProvider");
  return ctx;
}
