"use client";

import { type ReactNode } from "react";
import { Toaster } from "react-hot-toast";
import { ThemeProvider, AuthProvider, LocationProvider, CartProvider, NotificationProvider } from "@/lib/contexts";
import { GlobalCartDrawer } from "@/lib/components/cart/GlobalCartDrawer";
import { MerchantSwitchModal } from "@/lib/components/cart/MerchantSwitchModal";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <AuthProvider>
        <LocationProvider>
          <CartProvider>
            <NotificationProvider>
              <GlobalCartDrawer />
              <MerchantSwitchModal />
              {children}
              <Toaster
                position="top-right"
                toastOptions={{
                  duration: 4000,
                  style: {
                    borderRadius: "12px",
                    padding: "12px 16px",
                    fontSize: "14px",
                  },
                }}
              />
            </NotificationProvider>
          </CartProvider>
        </LocationProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
