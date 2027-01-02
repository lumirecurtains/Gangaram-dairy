import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

const mockAuthState: {
  user: { uid: string; displayName: string | null; phoneNumber: string | null } | null;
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

const mockReplace = vi.fn();
const mockPush = vi.fn();

vi.mock("@/lib/contexts", () => ({
  useAuth: () => mockAuthState,
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useCart: () => ({
    items: [],
    merchantId: null,
    merchantName: null,
    pendingSwitch: null,
    addItem: vi.fn(() => "added"),
    addItems: vi.fn(() => "added"),
    queueLocationBranchSwitch: vi.fn(),
    confirmMerchantSwitch: vi.fn(() => true),
    cancelMerchantSwitch: vi.fn(),
    removeItem: vi.fn(),
    updateQty: vi.fn(),
    clearCart: vi.fn(),
    replaceCart: vi.fn(),
    cartDrawerOpen: false,
    openCartDrawer: vi.fn(),
    closeCartDrawer: vi.fn(),
    itemCount: 0,
    subTotal: 0,
  }),
  useLocation: () => ({
    status: "unset",
    location: null,
    resolvedBranch: null,
    reason: null,
    errorMessage: null,
    hydrated: true,
    pendingBranchSwitch: null,
    selectLocation: vi.fn(),
    selectPincode: vi.fn(),
    selectGpsLocation: vi.fn(),
    selectSavedAddress: vi.fn(),
    retryResolution: vi.fn(),
    clearLocation: vi.fn(),
    stageBranchSwitch: vi.fn(),
    confirmBranchSwitch: vi.fn(),
    cancelBranchSwitch: vi.fn(),
  }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: vi.fn() }),
  usePathname: () => "/admin/zones",
  useParams: () => ({ id: "test-id" }),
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

vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) =>
    React.createElement("img", { src, alt }),
}));

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
  getDoc: vi.fn(),
  getDocFromServer: vi.fn(),
  getDocs: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  writeBatch: vi.fn(),
  onSnapshot: vi.fn(),
}));

import { buildRoleGuardLoginRedirect } from "@/lib/components/auth/WithRoleGuard";
import OrderConfirmationPage from "@/app/order/[id]/page";
import TrackOrderPage from "@/app/track/[id]/page";
import CheckoutPage from "@/app/checkout/page";
import ProfilePage from "@/app/profile/page";
import MyOrdersPage from "@/app/orders/page";
import NotificationCenterPage from "@/app/notifications/page";

describe("Part A — F-001, F-008 & F-009 Unauthenticated Redirects & Role Guard Paths", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = null;
    mockAuthState.claims = null;
    mockAuthState.claimsReady = true;
    mockAuthState.loading = false;
  });

  describe("F-009 — WithRoleGuard nested path preservation", () => {
    it("preserves nested admin, hotel, kitchen, and driver paths (with optional search params)", () => {
      expect(buildRoleGuardLoginRedirect("/admin/zones", "", "admin")).toBe(
        "/login?redirect=%2Fadmin%2Fzones"
      );
      expect(buildRoleGuardLoginRedirect("/hotel/settings", "", "hotel")).toBe(
        "/login?redirect=%2Fhotel%2Fsettings"
      );
      expect(buildRoleGuardLoginRedirect("/admin/zones", "?status=active", "admin")).toBe(
        "/login?redirect=%2Fadmin%2Fzones%3Fstatus%3Dactive"
      );
      expect(buildRoleGuardLoginRedirect("/driver/earnings", "tab=today", "driver")).toBe(
        "/login?redirect=%2Fdriver%2Fearnings%3Ftab%3Dtoday"
      );
    });

    it("falls back to /{routeType} when pathname is missing or fails same-origin validation", () => {
      expect(buildRoleGuardLoginRedirect(null, "", "admin")).toBe(
        "/login?redirect=%2Fadmin"
      );
      expect(buildRoleGuardLoginRedirect("//evil.com/phish", "", "hotel")).toBe(
        "/login?redirect=%2Fhotel"
      );
      expect(buildRoleGuardLoginRedirect("/\\evil.com", "", "kitchen")).toBe(
        "/login?redirect=%2Fkitchen"
      );
      expect(buildRoleGuardLoginRedirect("https://evil.com", "", "driver")).toBe(
        "/login?redirect=%2Fdriver"
      );
    });

    it("wires usePathname, window guard, isSafeSameOriginRedirect, and router.replace in WithRoleGuard.tsx", () => {
      const source = fs.readFileSync(
        path.join(process.cwd(), "src/lib/components/auth/WithRoleGuard.tsx"),
        "utf8"
      );
      expect(source).toContain("usePathname");
      expect(source).toContain('typeof window !== "undefined"');
      expect(source).toContain("isSafeSameOriginRedirect");
      expect(source).toContain("claimsReady");
      expect(source).not.toContain("user.getIdTokenResult");
      expect(source).toContain("router.replace(");
    });
  });

  describe("F-001 & F-008 — Uniform unauthenticated redirects & loading shells", () => {
    const protectedPages = [
      {
        name: "OrderConfirmationPage (/order/[id])",
        Component: OrderConfirmationPage,
        filePath: "src/app/order/[id]/page.tsx",
        expectedRedirectSnippet: 'router.replace("/login?redirect=" + encodeURIComponent(fullPath))',
        expectedPathExpr: "`/order/${id}`",
      },
      {
        name: "TrackOrderPage (/track/[id])",
        Component: TrackOrderPage,
        filePath: "src/app/track/[id]/page.tsx",
        expectedRedirectSnippet: 'router.replace("/login?redirect=" + encodeURIComponent(fullPath))',
        expectedPathExpr: "`/track/${id}`",
      },
      {
        name: "CheckoutPage (/checkout)",
        Component: CheckoutPage,
        filePath: "src/app/checkout/page.tsx",
        expectedRedirectSnippet: 'router.replace("/login?redirect=" + encodeURIComponent("/checkout"))',
        expectedPathExpr: '"/checkout"',
      },
      {
        name: "ProfilePage (/profile)",
        Component: ProfilePage,
        filePath: "src/app/profile/page.tsx",
        expectedRedirectSnippet: 'router.replace("/login?redirect=" + encodeURIComponent("/profile"))',
        expectedPathExpr: '"/profile"',
      },
      {
        name: "MyOrdersPage (/orders)",
        Component: MyOrdersPage,
        filePath: "src/app/orders/page.tsx",
        expectedRedirectSnippet: 'router.replace("/login?redirect=" + encodeURIComponent("/orders"))',
        expectedPathExpr: '"/orders"',
      },
      {
        name: "NotificationCenterPage (/notifications)",
        Component: NotificationCenterPage,
        filePath: "src/app/notifications/page.tsx",
        expectedRedirectSnippet: 'router.replace("/login?redirect=" + encodeURIComponent("/notifications"))',
        expectedPathExpr: '"/notifications"',
      },
    ];

    for (const page of protectedPages) {
      it(`${page.name} renders Navbar + clean shell while authLoading or unauthenticated (no bare login link)`, () => {
        // authLoading === true
        mockAuthState.loading = true;
        mockAuthState.user = null;
        const loadingHtml = renderToStaticMarkup(React.createElement(page.Component));
        expect(loadingHtml).toContain("<nav");
        expect(loadingHtml).toContain('id="main-content"');
        expect(loadingHtml).toContain("Checking your session");
        expect(loadingHtml).not.toContain("Sign in to track your order");
        expect(loadingHtml).not.toContain("Login to checkout");

        // authLoading === false && !user
        mockAuthState.loading = false;
        mockAuthState.user = null;
        const unauthHtml = renderToStaticMarkup(React.createElement(page.Component));
        expect(unauthHtml).toContain("<nav");
        expect(unauthHtml).toContain('id="main-content"');
        expect(unauthHtml).toContain("Redirecting to login");
        expect(unauthHtml).not.toContain("Sign in to track your order");
        expect(unauthHtml).not.toContain("Login to checkout");
        expect(unauthHtml).not.toContain("Sign in to view profile");

        // Source contract verification
        const source = fs.readFileSync(path.join(process.cwd(), page.filePath), "utf8");
        expect(source).toContain("loading: authLoading");
        expect(source).toContain("if (!authLoading && !user)");
        expect(source).toContain(page.expectedRedirectSnippet);
        expect(source).toContain(page.expectedPathExpr);
      });
    }
  });
});
