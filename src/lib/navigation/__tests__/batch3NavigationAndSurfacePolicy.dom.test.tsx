// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import fs from "node:fs";
import path from "node:path";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const mockAuthState: {
  user: { uid: string; displayName?: string | null; phoneNumber?: string | null } | null;
  claims: Record<string, unknown> | null;
  claimsReady: boolean;
  loading: boolean;
  logout: ReturnType<typeof vi.fn>;
  refreshClaims: ReturnType<typeof vi.fn>;
} = {
  user: null,
  claims: null,
  claimsReady: true,
  loading: false,
  logout: vi.fn(),
  refreshClaims: vi.fn(),
};

const mockActiveOrderState = {
  status: "ready" as "loading" | "ready" | "unavailable",
  presence: "none" as "none" | "single" | "multiple",
  latestActiveOrder: null as { id: string; status: string } | null,
  targetHref: "/orders",
  isCustomerSurface: true,
};

let mockPathname = "/";
const mockReplace = vi.fn();
const mockShowToast = vi.fn();

vi.mock("@/lib/contexts", () => ({
  useAuth: () => mockAuthState,
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useCart: () => ({ items: [], itemCount: 2, subTotal: 300, totalSavings: 40, openCartDrawer: vi.fn() }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
  useActiveOrder: () => mockActiveOrderState,
}));

vi.mock("@/lib/hooks/useNetworkDelivery", () => ({
  useNetworkDelivery: () => ({ allowNonCriticalPrefetch: true, imageQuality: 75 }),
}));

vi.mock("@/lib/components/common/Toast", () => ({
  showToast: (...args: unknown[]) => mockShowToast(...args),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: mockReplace }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

import {
  isCustomerSurfaceRoute,
  shouldShowCustomerOrdersNav,
  canSubscribeToActiveOrders,
} from "@/lib/navigation/surfacePolicy";
import { LogoutIncompleteError } from "@/lib/contexts/AuthContext";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { Navbar, resetNavbarMaintenanceCacheForTests } from "@/lib/components/layout/Navbar";
import { WithRoleGuard } from "@/lib/components/auth/WithRoleGuard";

describe("Batch 3 surfacePolicy, navigation visibility, logout error handling & WithRoleGuard sync", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    resetNavbarMaintenanceCacheForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ maintenanceMode: false }) }))
    );
    mockPathname = "/";
    mockAuthState.user = null;
    mockAuthState.claims = null;
    mockAuthState.claimsReady = true;
    mockAuthState.loading = false;
    mockActiveOrderState.status = "ready";
    mockActiveOrderState.presence = "none";
    mockActiveOrderState.latestActiveOrder = null;
    mockActiveOrderState.targetHref = "/orders";
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("enforces exact 17-route customer allowlist, excludes /menu & portal routes, and separates nav vs listener eligibility", () => {
    const approvedRoutes = [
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
      "/h/gangaram-main",
      "/order/ord-123",
      "/track/ord-123",
      "/together/room/room-99",
    ];
    for (const route of approvedRoutes) {
      expect(isCustomerSurfaceRoute(route)).toBe(true);
      expect(shouldShowCustomerOrdersNav(route)).toBe(true);
    }

    const excludedRoutes = [
      "/menu",
      "/orders/sub",
      "/profile/sub",
      "/admin",
      "/admin/orders",
      "/hotel",
      "/hotel/orders",
      "/kitchen",
      "/driver",
      "/login",
      "/onboarding",
      "/api/v1/orders",
      "/_not-found",
      "/unknown",
      "",
      null,
      undefined,
    ];
    for (const route of excludedRoutes) {
      expect(isCustomerSurfaceRoute(route)).toBe(false);
      expect(shouldShowCustomerOrdersNav(route)).toBe(false);
    }

    // Guest sees Orders nav on "/" but has zero listener eligibility
    expect(shouldShowCustomerOrdersNav("/")).toBe(true);
    expect(
      canSubscribeToActiveOrders({
        pathname: "/",
        user: null,
        claims: null,
        authLoading: false,
        claimsReady: true,
      })
    ).toBe(false);

    // Pending or failed claims start zero listeners
    expect(
      canSubscribeToActiveOrders({
        pathname: "/",
        user: { uid: "u-1" },
        claims: { sub: "u-1" },
        authLoading: false,
        claimsReady: false,
      })
    ).toBe(false);
    expect(
      canSubscribeToActiveOrders({
        pathname: "/",
        user: { uid: "u-1" },
        claims: null,
        authLoading: false,
        claimsReady: true,
      })
    ).toBe(false);

    // Resolved customer & Option-A hybrid on customer surface are eligible
    expect(
      canSubscribeToActiveOrders({
        pathname: "/h/patna",
        user: { uid: "u-1" },
        claims: { sub: "u-1", hotel_admin: true },
        authLoading: false,
        claimsReady: true,
      })
    ).toBe(true);
  });

  it("renders 2-item BottomNav without false active indicators on /orders or /track/*", async () => {
    root = createRoot(container);

    // Active on /h/branch
    mockPathname = "/h/patna";
    await act(async () => {
      root!.render(React.createElement(BottomNav));
    });
    let links = Array.from(container.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute("href")).toBe("/");
    expect(links[0].getAttribute("aria-current")).toBe("page");
    expect(links[1].getAttribute("aria-current")).toBeNull();

    // Neutral on /orders and /track/ord-1 (no misleading active tab)
    for (const p of ["/orders", "/order/ord-1", "/track/ord-1", "/track/partner", "/cart", "/checkout"]) {
      mockPathname = p;
      await act(async () => {
        root!.render(React.createElement(BottomNav));
      });
      links = Array.from(container.querySelectorAll("a"));
      expect(links).toHaveLength(2);
      expect(links.every((l) => l.getAttribute("aria-current") === null)).toBe(true);
    }

    // Active dot on Profile when customer has active order
    mockAuthState.user = { uid: "c-1" };
    mockActiveOrderState.status = "ready";
    mockActiveOrderState.presence = "single";
    await act(async () => {
      root!.render(React.createElement(BottomNav));
    });
    expect(container.querySelector('a[href="/profile"]')?.getAttribute("aria-label")).toContain(
      "active order in progress"
    );
  });

  it("renders Navbar customer Orders for guests & live badge, hides on /admin, and keeps mobile drawer open on incomplete logout", async () => {
    root = createRoot(container);

    // Guest sees Orders link on /orders
    mockPathname = "/orders";
    await act(async () => {
      root!.render(React.createElement(Navbar));
    });
    expect(container.querySelector('a[href="/orders"]')?.textContent).toContain("Orders");

    // Admin portal route hides customer Orders link
    mockPathname = "/admin/orders";
    await act(async () => {
      root!.render(React.createElement(Navbar));
    });
    expect(container.querySelector('a[href="/orders"]')).toBeNull();

    // Authenticated user opens mobile drawer and hits LogoutIncompleteError -> drawer stays open + toast shown
    mockPathname = "/profile";
    mockAuthState.user = { uid: "c-1", displayName: "Asha" };
    mockAuthState.claims = { sub: "c-1" };
    mockAuthState.logout.mockRejectedValueOnce(new LogoutIncompleteError());

    await act(async () => {
      root!.render(React.createElement(Navbar));
    });

    const menuBtn = container.querySelector(
      'button[aria-label="Open navigation menu"]'
    ) as HTMLButtonElement;
    await act(async () => {
      menuBtn.click();
    });
    expect(container.textContent).toContain("Notification Settings");

    const drawerLogoutBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Logout")
    ) as HTMLButtonElement;
    await act(async () => {
      drawerLogoutBtn.click();
    });

    expect(mockShowToast).toHaveBeenCalledWith(
      "Could not complete logout. Please try again.",
      "error"
    );
    expect(container.textContent).toContain("Notification Settings");
  });

  it("synchronizes WithRoleGuard with claimsReady, prevents stale children, and avoids infinite refresh loops", async () => {
    root = createRoot(container);
    mockPathname = "/hotel/orders";
    mockAuthState.user = { uid: "h-1" };
    mockAuthState.claims = null;
    mockAuthState.claimsReady = false;
    mockAuthState.loading = false;

    await act(async () => {
      root!.render(
        React.createElement(WithRoleGuard, {
          routeType: "hotel",
          children: React.createElement("div", null, "PROTECTED_HOTEL_UI"),
        })
      );
    });
    expect(container.textContent).not.toContain("PROTECTED_HOTEL_UI");
    expect(mockAuthState.refreshClaims).not.toHaveBeenCalled();

    // Claims fail to grant hotel_admin -> single refresh attempt then redirect "/"
    mockAuthState.claimsReady = true;
    mockAuthState.refreshClaims.mockResolvedValueOnce({});
    await act(async () => {
      root!.render(
        React.createElement(WithRoleGuard, {
          routeType: "hotel",
          children: React.createElement("div", null, "PROTECTED_HOTEL_UI"),
        })
      );
    });
    expect(mockAuthState.refreshClaims).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/");
    expect(container.textContent).not.toContain("PROTECTED_HOTEL_UI");
  });

  it("wires shared safe-area tokens cleanly and removes unhandled logout & double safe-area bugs", () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    expect(css).toContain("--bottom-nav-offset:");
    expect(css).toContain("--floating-cart-bottom:");
    expect(css).toContain("--footer-floating-cart-clearance:");

    for (const file of [
      "src/app/page.tsx",
      "src/app/h/[slug]/RestaurantPageClient.tsx",
      "src/app/together/page.tsx",
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(src).toContain("<Footer hasFloatingCart />");
    }

    for (const caller of [
      "src/app/hotel/layout.tsx",
      "src/app/kitchen/layout.tsx",
      "src/app/profile/page.tsx",
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), caller), "utf8");
      expect(src).toContain("handleLogout");
      expect(src).toContain("showToast");
    }
  });
});
