import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

// ============================================================
// MOCKS FOR BAN ROUTE, VERIFYAUTH CACHE, LOGIN PAGE & MODAL
// ============================================================

const mockRevokeRefreshTokens = vi.fn();
const mockVerifyIdToken = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockClearLocation = vi.fn();
const mockOnClose = vi.fn();
const mockClearCart = vi.fn();
const mockReplaceCart = vi.fn();

type MockDocData = Record<string, unknown>;
let mockUsers: Record<string, MockDocData | undefined> = {};
let userGetCount = 0;

let capturedModalChildren: React.ReactNode = null;

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/auth", () => ({
  getAuth: () => ({
    revokeRefreshTokens: (...args: unknown[]) => mockRevokeRefreshTokens(...args),
    verifyIdToken: (...args: unknown[]) => mockVerifyIdToken(...args),
    setCustomUserClaims: vi.fn(async () => {}),
  }),
}));

vi.mock("firebase-admin/firestore", () => ({
  Timestamp: {
    now: () => ({ seconds: 1_766_571_000 }),
  },
  getFirestore: () => ({
    collection: (col: string) => ({
      doc: (id: string) => ({
        get: async () => {
          if (col === "users") userGetCount += 1;
          const d = col === "users" ? mockUsers[id] : undefined;
          return {
            exists: Boolean(d),
            id,
            data: () => (d ? { ...d } : undefined),
          };
        },
        update: async (patch: Record<string, unknown>) => {
          if (col === "users" && mockUsers[id]) {
            mockUsers[id] = { ...mockUsers[id], ...patch };
          }
        },
        set: async () => {},
      }),
    }),
  }),
}));

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/contexts", () => ({
  useAuth: () => ({
    user: null,
    claims: null,
    claimsReady: true,
    loading: false,
    logout: vi.fn(),
    refreshClaims: vi.fn(),
  }),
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
    addItem: vi.fn(),
    addItems: vi.fn(),
    queueLocationBranchSwitch: vi.fn(),
    confirmMerchantSwitch: vi.fn(),
    cancelMerchantSwitch: vi.fn(),
    removeItem: vi.fn(),
    updateQty: vi.fn(),
    clearCart: mockClearCart,
    replaceCart: mockReplaceCart,
    cartDrawerOpen: false,
    openCartDrawer: vi.fn(),
    closeCartDrawer: vi.fn(),
    itemCount: 0,
    subTotal: 0,
  }),
  useLocation: () => ({
    status: "serviceable",
    location: {
      source: "pincode",
      label: "Begusarai · 851101",
      pincode: "851101",
      city: "Begusarai",
      area: null,
      lat: null,
      lng: null,
      savedAddressId: null,
      updatedAtMs: 1000,
    },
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
    clearLocation: mockClearLocation,
    stageBranchSwitch: vi.fn(),
    confirmBranchSwitch: vi.fn(),
    cancelBranchSwitch: vi.fn(),
  }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/login",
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

vi.mock("@/lib/components/auth/OTPLogin", () => ({
  OTPLogin: () => React.createElement("div", { "data-testid": "otp-login" }, "OTP Login"),
}));

vi.mock("@/lib/components/common/Modal", () => ({
  Modal: ({ children }: { children: React.ReactNode }) => {
    capturedModalChildren = children;
    return React.createElement("div", { role: "dialog" }, children);
  },
}));

import { POST as banPOST } from "@/app/api/v1/admin/customers/ban/route";
import { verifyAuth, evictBannedCache } from "@/lib/api/verifyAuth";
import { isSafeSameOriginRedirect } from "@/lib/auth/recaptchaLifecycle";
import LoginPage from "@/app/login/page";
import { LocationPickerModal } from "@/lib/components/location/LocationPickerModal";

function findButtonByText(
  node: React.ReactNode,
  label: string
): { onClick?: () => void } | null {
  if (!node) return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButtonByText(child, label);
      if (found) return found;
    }
    return null;
  }
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode; onClick?: () => void };
    if (node.type === "button") {
      const text = renderToStaticMarkup(React.createElement(React.Fragment, null, props.children));
      if (text.includes(label)) {
        return props;
      }
    }
    return findButtonByText(props.children, label);
  }
  return null;
}

describe("Part 2A — F-011 Login Redirect/Focus, AUD-16b Ban Revocation & Cache Eviction, F-013 Clear Location Action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userGetCount = 0;
    capturedModalChildren = null;
    mockRevokeRefreshTokens.mockResolvedValue(undefined);
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockUsers = {
      "super-admin-1": { isBanned: false },
      "cust-1": { isBanned: false },
    };
    evictBannedCache("super-admin-1");
    evictBannedCache("cust-1");
  });

  it("F-011: login/page.tsx validates sessionStorage redirect with isSafeSameOriginRedirect (rejecting //evil.com and /\\evil.com and clearing key) and renders focusable main landmark", () => {
    // 1. Render check for <main id="main-content" tabIndex={-1}>
    const html = renderToStaticMarkup(React.createElement(LoginPage));
    expect(html).toContain('id="main-content"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("focus:outline-none");

    // 2. Same-origin redirect validator rejects protocol-relative, backslash, and external URLs
    expect(isSafeSameOriginRedirect("//evil.com")).toBe(false);
    expect(isSafeSameOriginRedirect("/\\evil.com")).toBe(false);
    expect(isSafeSameOriginRedirect("https://evil.com/phish")).toBe(false);
    expect(isSafeSameOriginRedirect("/admin/zones?tab=1")).toBe(true);

    // 3. Verify login/page.tsx uses isSafeSameOriginRedirect (no raw storedRedirect.startsWith("/"))
    // and clears sessionStorage loginRedirect even when unsafe
    const loginSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/login/page.tsx"),
      "utf8"
    );
    expect(loginSource).toContain("isSafeSameOriginRedirect(storedRedirect)");
    expect(loginSource).not.toContain('storedRedirect.startsWith("/")');
    const removeIdx = loginSource.indexOf('sessionStorage.removeItem("loginRedirect")');
    const validateIdx = loginSource.indexOf("isSafeSameOriginRedirect(storedRedirect)");
    expect(removeIdx).toBeGreaterThan(-1);
    expect(validateIdx).toBeGreaterThan(removeIdx);
  });

  it("AUD-16b: POST /api/v1/admin/customers/ban revokes refresh tokens, evicts BANNED_CACHE immediately, and sets private, no-store on all responses", async () => {
    // Prime BANNED_CACHE for cust-1 as NOT banned (1 Firestore read)
    mockVerifyIdToken.mockResolvedValueOnce({ uid: "cust-1" });
    await verifyAuth(
      new NextRequest("http://localhost/api/v1/orders", {
        headers: { Authorization: "Bearer cust-token" },
      })
    );
    expect(userGetCount).toBe(1);

    // Second verifyAuth hits cache (still 1 read)
    mockVerifyIdToken.mockResolvedValueOnce({ uid: "cust-1" });
    await verifyAuth(
      new NextRequest("http://localhost/api/v1/orders", {
        headers: { Authorization: "Bearer cust-token" },
      })
    );
    expect(userGetCount).toBe(1);

    // Super admin bans cust-1
    mockVerifyIdToken.mockResolvedValueOnce({ uid: "super-admin-1", super_admin: true });
    const banRes = await banPOST(
      new NextRequest("http://localhost/api/v1/admin/customers/ban", {
        method: "POST",
        headers: {
          Authorization: "Bearer admin-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ targetUid: "cust-1", ban: true, reason: "Abuse" }),
      })
    );
    expect(banRes.status).toBe(200);
    expect(banRes.headers.get("cache-control")).toBe("private, no-store");
    expect(mockRevokeRefreshTokens).toHaveBeenCalledWith("cust-1");

    // Immediately after ban, cust-1 verifyAuth MUST miss cache, re-read Firestore, and throw 403 banned!
    mockVerifyIdToken.mockResolvedValueOnce({ uid: "cust-1" });
    await expect(
      verifyAuth(
        new NextRequest("http://localhost/api/v1/orders", {
          headers: { Authorization: "Bearer cust-token" },
        })
      )
    ).rejects.toThrow(/banned/i);

    // Unauthenticated call returns 401 with private, no-store
    const unauthRes = await banPOST(
      new NextRequest("http://localhost/api/v1/admin/customers/ban", {
        method: "POST",
        body: JSON.stringify({ targetUid: "cust-1", ban: true }),
      })
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");
  });

  it("F-013: clicking Clear / Reset Location in LocationPickerModal invokes clearLocation() and onClose() without mutating cart", () => {
    renderToStaticMarkup(
      React.createElement(LocationPickerModal, { isOpen: true, onClose: mockOnClose })
    );
    const clearBtn = findButtonByText(capturedModalChildren, "Clear / Reset Location");
    expect(clearBtn).not.toBeNull();
    expect(typeof clearBtn?.onClick).toBe("function");

    clearBtn!.onClick!();

    expect(mockClearLocation).toHaveBeenCalledTimes(1);
    expect(mockOnClose).toHaveBeenCalledTimes(1);
    expect(mockClearCart).not.toHaveBeenCalled();
    expect(mockReplaceCart).not.toHaveBeenCalled();
  });
});
