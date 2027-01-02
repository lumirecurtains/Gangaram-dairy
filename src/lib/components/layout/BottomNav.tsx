"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, LogIn, User } from "lucide-react";
import { useActiveOrder, useAuth } from "@/lib/contexts";
import { useNetworkDelivery } from "@/lib/hooks/useNetworkDelivery";

export function BottomNav() {
  const { user } = useAuth();
  const { status: activeOrderStatus, presence: activeOrderPresence } =
    useActiveOrder();
  const { allowNonCriticalPrefetch } = useNetworkDelivery();
  const linkPrefetch = allowNonCriticalPrefetch ? undefined : false;
  const pathname = usePathname() || "/";

  const isHome = pathname === "/" || pathname.startsWith("/h/");
  const isAccount = pathname === "/profile" || pathname === "/login";
  const hasActiveOrder =
    activeOrderStatus === "ready" && activeOrderPresence !== "none";

  const items = [
    {
      href: "/",
      label: "Home",
      ariaLabel: "Home",
      active: isHome,
      icon: Home,
      showLiveOrderDot: false,
    },
    {
      href: user ? "/profile" : "/login",
      label: user ? "Profile" : "Login",
      ariaLabel:
        user && hasActiveOrder
          ? "Profile, active order in progress"
          : user
            ? "Profile"
            : "Login",
      active: isAccount,
      icon: user ? User : LogIn,
      showLiveOrderDot: Boolean(user && hasActiveOrder),
    },
  ];

  return (
    <nav
      aria-label="Bottom navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 px-4 pb-[var(--bottom-nav-offset)] pointer-events-none"
    >
      <div className="pointer-events-auto mx-auto w-fit max-w-[calc(100vw-24px)] rounded-full bg-[#181512] dark:bg-[#221F2A] border border-white/15 shadow-2xl p-1.5 flex items-center gap-1">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={linkPrefetch}
              aria-label={item.ariaLabel}
              aria-current={item.active ? "page" : undefined}
              className={`relative inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                item.active
                  ? "bg-white text-[#181512] px-4 gap-2 font-semibold text-xs shadow-xs"
                  : "w-11 h-11 text-white/80 hover:text-white"
              }`}
            >
              <Icon className="w-[18px] h-[18px] flex-shrink-0" aria-hidden="true" />
              {item.showLiveOrderDot && (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#22C55E] ring-2 ring-[#181512]"
                />
              )}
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
