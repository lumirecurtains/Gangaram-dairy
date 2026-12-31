import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  ALLOWED_LAYOUT_CONFIG_KEYS,
  normalizeBranchLayoutConfig,
  validateLayoutConfigPatch,
} from "@/lib/hotel/settingsHelpers";

// Mock next/link for NotificationCard SSR check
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

// Mocks for API route tests (loyalty, preferences, hotel/branch)
const mockVerifyAuth = vi.fn();
const mockGetLoyaltyAccount = vi.fn();
const mockGetUserPreferences = vi.fn();

const mockBatchUpdate = vi.fn();
const mockBatchSet = vi.fn();
const mockBatchCommit = vi.fn();
const mockMerchantGet = vi.fn();
const mockStorefrontGet = vi.fn();
const mockPrefsDocSet = vi.fn();

vi.mock("@/lib/api/verifyAuth", () => ({
  verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  getAuthErrorStatus: (err: unknown) => {
    if (err && typeof err === "object" && "status" in err) {
      return Number((err as { status: number }).status);
    }
    return 500;
  },
}));

vi.mock("@/lib/promotions/loyaltyAccrual", () => ({
  getLoyaltyAccount: (...args: unknown[]) => mockGetLoyaltyAccount(...args),
}));

vi.mock("@/lib/dispatch/preferenceGate", () => ({
  getUserPreferences: (...args: unknown[]) => mockGetUserPreferences(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", () => ({
  Timestamp: { now: () => ({ seconds: 1700000000, nanoseconds: 0 }) },
  getFirestore: () => ({
    collection: (name: string) => ({
      doc: (id: string) => {
        if (name === "merchants") {
          return { __col: "merchants", id, get: () => mockMerchantGet(id) };
        }
        if (name === "storefronts") {
          return { __col: "storefronts", id, get: () => mockStorefrontGet(id) };
        }
        if (name === "notificationPreferences") {
          return { __col: "notificationPreferences", id, set: (...a: unknown[]) => mockPrefsDocSet(...a) };
        }
        return { __col: name, id };
      },
    }),
    batch: () => ({
      update: mockBatchUpdate,
      set: mockBatchSet,
      commit: mockBatchCommit,
    }),
  }),
}));

import { NotificationCard } from "@/lib/components/notification/NotificationCard";
import { GET as getLoyalty } from "@/app/api/v1/promotions/loyalty/route";
import {
  GET as getPreferences,
  PUT as putPreferences,
} from "@/app/api/v1/notifications/preferences/route";
import {
  GET as getHotelBranch,
  POST as postHotelBranch,
} from "@/app/api/v1/hotel/branch/route";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Final UI & Accessibility Polish Batch — Part A & Part B", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBatchCommit.mockResolvedValue(undefined);
    mockPrefsDocSet.mockResolvedValue(undefined);
  });

  it("Part A.1: NotificationCard renders <article> with sibling 44px Delete button outside <Link>", () => {
    const html = renderToStaticMarkup(
      React.createElement(NotificationCard, {
        id: "notif-1",
        type: "order.ready",
        title: "Order Ready",
        body: "Your order is ready for pickup",
        link: "/order/ord-123",
        read: false,
        createdAt: { seconds: 1700000000 },
        onMarkRead: vi.fn(),
        onDelete: vi.fn(),
      })
    );

    expect(html.startsWith("<article")).toBe(true);
    expect(html).toContain('aria-label="Delete notification"');
    expect(html).toContain("min-w-[44px]");
    expect(html).toContain("min-h-[44px]");

    // Verify <button> is NOT nested inside <a>
    const anchorEnd = html.indexOf("</a>");
    const buttonStart = html.indexOf("<button");
    expect(anchorEnd).toBeGreaterThan(-1);
    expect(buttonStart).toBeGreaterThan(anchorEnd);

    const notifPageSrc = readSource("src/app/notifications/page.tsx");
    expect(notifPageSrc).toContain('id="main-content"');
    expect(notifPageSrc).toContain("tabIndex={-1}");
    expect(notifPageSrc).toContain("max-w-3xl");
    expect(notifPageSrc).toContain('aria-label="Back to home"');
    expect(notifPageSrc).toContain("min-h-[44px]");
  });

  it("Part A.2: loyalty GET and notification preferences GET/PUT set Cache-Control: private, no-store", async () => {
    mockVerifyAuth.mockResolvedValue({ uid: "u-1" });
    mockGetLoyaltyAccount.mockResolvedValue({ pointsBalance: 120, lifetimePoints: 300 });
    mockGetUserPreferences.mockResolvedValue({
      whatsappEnabled: true,
      smsEnabled: true,
      pushEnabled: true,
      marketingOptIn: false,
    });

    const loyaltyRes = await getLoyalty(
      new NextRequest("http://localhost/api/v1/promotions/loyalty", {
        headers: { Authorization: "Bearer tok" },
      })
    );
    expect(loyaltyRes.status).toBe(200);
    expect(loyaltyRes.headers.get("cache-control")).toBe("private, no-store");

    const prefGetRes = await getPreferences(
      new NextRequest("http://localhost/api/v1/notifications/preferences", {
        headers: { Authorization: "Bearer tok" },
      })
    );
    expect(prefGetRes.status).toBe(200);
    expect(prefGetRes.headers.get("cache-control")).toBe("private, no-store");

    const prefPutRes = await putPreferences(
      new NextRequest("http://localhost/api/v1/notifications/preferences", {
        method: "PUT",
        headers: {
          Authorization: "Bearer tok",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ marketingOptIn: true }),
      })
    );
    expect(prefPutRes.status).toBe(200);
    expect(prefPutRes.headers.get("cache-control")).toBe("private, no-store");
  });

  it("Part A.3 & A.4: target customer pages include tabIndex={-1} on #main-content and /profile uses clean centered max-w-xl", () => {
    const pages = [
      "src/app/page.tsx",
      "src/app/h/[slug]/RestaurantPageClient.tsx",
      "src/app/together/page.tsx",
      "src/app/profile/page.tsx",
      "src/app/settings/notifications/page.tsx",
      "src/app/order/[id]/page.tsx",
      "src/app/notifications/page.tsx",
    ];
    for (const p of pages) {
      const src = readSource(p);
      expect(src, `${p} missing id="main-content"`).toContain('id="main-content"');
      expect(src, `${p} missing tabIndex={-1}`).toContain("tabIndex={-1}");
    }

    const profileSrc = readSource("src/app/profile/page.tsx");
    expect(profileSrc).toContain("max-w-xl");
    expect(profileSrc).toContain('aria-label="Profile Identity"');
    expect(profileSrc).toContain('aria-label="Account menu"');
  });

  it("Part B.6: validateLayoutConfigPatch strictly allowlists the 7 boolean keys and hotel/branch enforces scope", async () => {
    expect(ALLOWED_LAYOUT_CONFIG_KEYS).toEqual([
      "showHeroBanner",
      "showSearch",
      "showCouponSlot",
      "showFeaturedSection",
      "showCategories",
      "showMenu",
      "showReviews",
    ]);

    expect(validateLayoutConfigPatch({ showHeroBanner: false, showReviews: true })).toEqual({
      ok: true,
      patch: { showHeroBanner: false, showReviews: true },
    });
    expect(validateLayoutConfigPatch({ hackedKey: true }).ok).toBe(false);
    expect(validateLayoutConfigPatch({ showMenu: "yes" }).ok).toBe(false);
    expect(validateLayoutConfigPatch({}).ok).toBe(false);
    expect(normalizeBranchLayoutConfig({ showReviews: false })).toMatchObject({
      showHeroBanner: true,
      showReviews: false,
    });

    // Cross-branch hotel_admin must be rejected with 403
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-1",
      isHotelAdmin: true,
      isSuperAdmin: false,
      merchantId: "branch-a",
    });
    const crossBranchRes = await postHotelBranch(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
        body: JSON.stringify({ merchantId: "branch-b", layoutConfig: { showReviews: false } }),
      })
    );
    expect(crossBranchRes.status).toBe(403);

    // Same-branch hotel_admin unknown layoutConfig key rejected with 400
    mockMerchantGet.mockResolvedValue({
      exists: true,
      data: () => ({ onboardingStatus: "LIVE", isFrozen: false }),
    });
    mockStorefrontGet.mockResolvedValue({
      exists: true,
      data: () => ({ name: "Branch A", slug: "branch-a", isOnline: true, layoutConfig: {} }),
    });
    const badKeyRes = await postHotelBranch(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
        body: JSON.stringify({ merchantId: "branch-a", layoutConfig: { evilFlag: true } }),
      })
    );
    expect(badKeyRes.status).toBe(400);

    // Valid same-branch layoutConfig update persists merged allowlisted object
    const validRes = await postHotelBranch(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
        body: JSON.stringify({ merchantId: "branch-a", layoutConfig: { showReviews: false } }),
      })
    );
    expect(validRes.status).toBe(200);
    expect(validRes.headers.get("cache-control")).toBe("private, no-store");
    const validJson = await validRes.json();
    expect(validJson.layoutConfig.showReviews).toBe(false);
    expect(validJson.layoutConfig.showMenu).toBe(true);
    expect(mockBatchCommit).toHaveBeenCalledTimes(1);

    // GET returns layoutConfig + Cache-Control: private, no-store
    const getRes = await getHotelBranch(
      new NextRequest("http://localhost/api/v1/hotel/branch?merchantId=branch-a", {
        headers: { Authorization: "Bearer tok" },
      })
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("private, no-store");
    const getJson = await getRes.json();
    expect(getJson.layoutConfig.showHeroBanner).toBe(true);
  });

  it("Part B.5, B.6, B.7 & B.8: zero native prompt/confirm, real Hotel Settings, admin/orders inline controls, sidebar md:flex, and theme tokens", () => {
    const hotelMenuSrc = readSource("src/app/hotel/menu/page.tsx");
    expect(hotelMenuSrc).toContain('aria-label="Search menu items"');
    expect(hotelMenuSrc).toContain("aria-label={`Edit ${item.name}`}");
    expect(hotelMenuSrc).toContain("aria-label={`Delete ${item.name}`}");
    expect(hotelMenuSrc).not.toMatch(/\bconfirm\s*\(/);

    const adminCouponsSrc = readSource("src/app/admin/coupons/page.tsx");
    expect(adminCouponsSrc).not.toMatch(/\bprompt\s*\(/);
    expect(adminCouponsSrc).toContain("Confirm Delete");

    const hotelSettingsSrc = readSource("src/app/hotel/settings/page.tsx");
    expect(hotelSettingsSrc).not.toContain("Coming Soon");
    expect(hotelSettingsSrc).toContain('role="switch"');

    const adminOrdersSrc = readSource("src/app/admin/orders/page.tsx");
    expect(adminOrdersSrc).toContain("/api/v1/admin/orders/override-status");
    expect(adminOrdersSrc).toContain("/api/v1/admin/orders/force-cancel");
    expect(adminOrdersSrc).not.toMatch(/\bconfirm\s*\(/);
    expect(adminOrdersSrc).not.toMatch(/\bprompt\s*\(/);

    const hotelLayoutSrc = readSource("src/app/hotel/layout.tsx");
    expect(hotelLayoutSrc).toContain("md:flex md:flex-col");
    expect(hotelLayoutSrc).not.toContain("md:block");

    const globalsSrc = readSource("src/app/globals.css");
    expect(globalsSrc).toContain("--color-surface: var(--surface)");
    expect(globalsSrc).toContain("--color-surface-border: var(--border)");
    expect(globalsSrc).toContain("--color-text-secondary: var(--text-secondary)");
    expect(globalsSrc).toContain("--color-text: var(--text)");
    expect(globalsSrc).toContain("--color-primary-fill: var(--primary-fill)");
    expect(globalsSrc).toContain(".theme-switching");
  });

  it("Batch 4 Part 4A (F-015 & F-016): Admin Coupons binds 6 labels + paginated list, Admin Orders has #main-content, 44px controls, and dark-mode Load More", () => {
    const adminCouponsSrc = readSource("src/app/admin/coupons/page.tsx");
    for (const fieldId of [
      "coupon-code",
      "coupon-discount-percent",
      "coupon-max-uses-total",
      "coupon-max-uses-per-user",
      "coupon-expires-days",
      "coupon-merchant-id",
    ]) {
      expect(adminCouponsSrc, `Missing htmlFor="${fieldId}"`).toContain(`htmlFor="${fieldId}"`);
      expect(adminCouponsSrc, `Missing id="${fieldId}"`).toContain(`id="${fieldId}"`);
    }
    expect(adminCouponsSrc).toContain("/api/v1/promotions/coupons?");
    expect(adminCouponsSrc).toContain("Load More Coupons");
    expect(adminCouponsSrc).toContain("more available");
    expect(adminCouponsSrc).toContain("Showing all");
    expect(adminCouponsSrc).toContain('style={{ background: "var(--primary-fill)" }}');

    const adminOrdersSrc = readSource("src/app/admin/orders/page.tsx");
    expect(adminOrdersSrc).toContain('id="main-content"');
    expect(adminOrdersSrc).toContain("tabIndex={-1}");
    expect(adminOrdersSrc).toContain("scroll-mt-20");
    expect(adminOrdersSrc).toContain("min-h-[44px]");
    expect(adminOrdersSrc).not.toContain("min-h-[40px]");
    expect(adminOrdersSrc).not.toContain("hover:bg-gray-100");
    expect(adminOrdersSrc).not.toContain("border-gray-200");
    expect(adminOrdersSrc).not.toContain("text-gray-500");
    expect(adminOrdersSrc).toContain("bg-[var(--surface)] border-[var(--border)] text-[var(--text)]");
    // Preserve Batch 1 F-003 transitions & badges
    expect(adminOrdersSrc).toContain("getAllowedAdminOverrideTargets");
    expect(adminOrdersSrc).toContain("Partial refund — manual accounting required");
  });
});
