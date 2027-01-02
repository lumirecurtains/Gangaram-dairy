"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Toaster } from "react-hot-toast";
import {
  ThemeProvider,
  AuthProvider,
  LocationProvider,
  CartProvider,
  NotificationProvider,
  ActiveOrderProvider,
} from "@/lib/contexts";
import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import { GlobalCartDrawer } from "@/lib/components/cart/GlobalCartDrawer";
import { MerchantSwitchModal } from "@/lib/components/cart/MerchantSwitchModal";
import {
  VisualExperienceProvider,
  useAdaptiveTier,
} from "@/lib/hooks/useAdaptiveTier";
import { NetworkDeliveryProvider } from "@/lib/hooks/useNetworkDelivery";
import { recordRouteVisit } from "@/lib/navigation/navStack";

export function AdaptiveUiSync() {
  const tier = useAdaptiveTier();

  useEffect(() => {
    try {
      if (typeof document !== "undefined" && document.documentElement) {
        if (typeof document.documentElement.setAttribute === "function") {
          document.documentElement.setAttribute("data-ui-tier", tier);
        } else if (document.documentElement.dataset) {
          document.documentElement.dataset.uiTier = tier;
        }
      }
    } catch {
      // Non-fatal in restricted DOM environments
    }
  }, [tier]);

  return null;
}

function NavigationTracker() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname) return;
    recordRouteVisit(pathname);
  }, [pathname]);

  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <AuthProvider>
        <LanguageProvider>
          <VisualExperienceProvider>
            <NetworkDeliveryProvider>
              <LocationProvider>
                <CartProvider>
                  <ActiveOrderProvider>
                    <NotificationProvider>
                      <AdaptiveUiSync />
                      <NavigationTracker />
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
                  </ActiveOrderProvider>
                </CartProvider>
              </LocationProvider>
            </NetworkDeliveryProvider>
          </VisualExperienceProvider>
        </LanguageProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
