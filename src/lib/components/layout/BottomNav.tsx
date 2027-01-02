"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, LogIn, User, UtensilsCrossed } from "lucide-react";
import { useAuth } from "@/lib/contexts";
import { useNetworkDelivery } from "@/lib/hooks/useNetworkDelivery";

export function BottomNav() {
  const { user } = useAuth();
  const { allowNonCriticalPrefetch } = useNetworkDelivery();
  const linkPrefetch = allowNonCriticalPrefetch ? undefined : false;
  const pathname = usePathname() || "/";

  const isHome = pathname === "/" || pathname.startsWith("/h/");
  const isOrders =
    pathname === "/orders" ||
    pathname.startsWith("/orders/") ||
    pathname.startsWith("/order/") ||
    pathname.startsWith("/track/");
  const isAccount =
    pathname === "/profile" ||
    pathname.startsWith("/profile/") ||
    pathname === "/login";

  const items = [
    {
      href: "/",
      label: "Home",
      active: isHome,
      icon: Home,
    },
    {
      href: "/orders",
      label: "Orders",
      active: isOrders,
      icon: UtensilsCrossed,
    },
    {
      href: user ? "/profile" : "/login",
      label: user ? "Profile" : "Login",
      active: isAccount,
      icon: user ? User : LogIn,
    },
  ];

  return (
    <nav
      aria-label="Bottom navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pointer-events-none"
    >
      <div className="pointer-events-auto mx-auto w-fit max-w-[calc(100vw-24px)] rounded-full bg-[#181512] dark:bg-[#221F2A] border border-white/15 shadow-2xl p-1.5 flex items-center gap-1">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={linkPrefetch}
              aria-label={item.label}
              aria-current={item.active ? "page" : undefined}
              className={`inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                item.active
                  ? "bg-white text-[#181512] px-4 gap-2 font-semibold text-xs shadow-xs"
                  : "w-11 h-11 text-white/80 hover:text-white"
              }`}
            >
              <Icon className="w-[18px] h-[18px] flex-shrink-0" aria-hidden="true" />
              {item.active && (
                <span className="whitespace-nowrap text-xs font-semibold">
                  {item.label}
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
