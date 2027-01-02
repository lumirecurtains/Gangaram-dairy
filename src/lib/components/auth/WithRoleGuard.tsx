"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/lib/contexts";
import { isSafeSameOriginRedirect } from "@/lib/auth/recaptchaLifecycle";
import { parseClaims, canAccessKitchen, canAccessHotelAdmin, canAccessDriverDashboard, canAccessAdmin } from "@/lib/auth/tokenClaimsHelper";
import { Loader2 } from "lucide-react";

export type RoleGuardRouteType = "kitchen" | "hotel" | "driver" | "admin";

export function buildRoleGuardLoginRedirect(
  pathname: string | null | undefined,
  search: string | null | undefined,
  routeType: RoleGuardRouteType
): string {
  const normalizedSearch =
    typeof search === "string" && search.length > 0
      ? search.startsWith("?")
        ? search
        : `?${search}`
      : "";
  const candidate =
    typeof pathname === "string" && pathname.length > 0
      ? `${pathname}${normalizedSearch}`
      : "";
  const target = isSafeSameOriginRedirect(candidate) ? candidate : `/${routeType}`;
  return `/login?redirect=${encodeURIComponent(target)}`;
}

interface WithRoleGuardProps {
  children: React.ReactNode;
  routeType: RoleGuardRouteType;
}

export function WithRoleGuard({ children, routeType }: WithRoleGuardProps) {
  const { user, claims, claimsReady, loading, refreshClaims } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [isVerifying, setIsVerifying] = useState(true);
  const attemptedRefreshUidRef = useRef<string | null>(null);

  useEffect(() => {
    let mounted = true;

    async function verifyAccess() {
      if (loading || !claimsReady) {
        if (mounted) setIsVerifying(true);
        return;
      }

      if (!user) {
        attemptedRefreshUidRef.current = null;
        if (mounted) setIsVerifying(true);
        const search = typeof window !== "undefined" ? window.location.search : "";
        router.replace(buildRoleGuardLoginRedirect(pathname, search, routeType));
        return;
      }

      const currentClaims = parseClaims({ claims } as any);

      const checkAccess = (c: any) => {
        if (routeType === "kitchen") return canAccessKitchen(c);
        if (routeType === "hotel") return canAccessHotelAdmin(c);
        if (routeType === "driver") return canAccessDriverDashboard(c);
        if (routeType === "admin") return canAccessAdmin(c);
        return false;
      };

      if (!checkAccess(currentClaims)) {
        if (attemptedRefreshUidRef.current !== user.uid) {
          attemptedRefreshUidRef.current = user.uid;
          if (mounted) setIsVerifying(true);
          try {
            const refreshed = await refreshClaims();
            if (!mounted) return;
            if (refreshed !== undefined) {
              const updatedClaims = parseClaims({ claims: refreshed } as any);
              if (checkAccess(updatedClaims)) {
                attemptedRefreshUidRef.current = null;
                setIsVerifying(false);
                return;
              }
              router.replace("/");
              return;
            }
          } catch (e) {
            console.error("Failed to refresh claims", e);
          }
        }
        if (mounted) router.replace("/");
        return;
      }

      attemptedRefreshUidRef.current = null;
      if (mounted) setIsVerifying(false);
    }

    verifyAccess();

    return () => {
      mounted = false;
    };
  }, [user, claims, claimsReady, loading, routeType, pathname, router, refreshClaims]);

  if (loading || !claimsReady || isVerifying) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)]">
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
      </div>
    );
  }

  return <>{children}</>;
}
