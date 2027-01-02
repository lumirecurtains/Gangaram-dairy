import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Navbar } from "../layout/Navbar";
import { BottomNav } from "../layout/BottomNav";
import { StorefrontTopBar } from "../storefront/StorefrontTopBar";
import { SearchBar } from "../common/SearchBar";
import { Modal } from "../common/Modal";

const mockAuthState: {
  user: { uid: string; displayName?: string | null; phoneNumber?: string | null } | null;
  claims: Record<string, unknown> | null;
  claimsReady: boolean;
  logout: ReturnType<typeof vi.fn>;
} = {
  user: { uid: "user-1", displayName: "rishi dev", phoneNumber: "+919876543210" },
  claims: {},
  claimsReady: true,
  logout: vi.fn(),
};

const mockThemeState = {
  theme: "light" as "light" | "dark",
  toggleTheme: vi.fn(),
};

const mockCartState = {
  itemCount: 2,
  openCartDrawer: vi.fn(),
};

const mockNotificationState = {
  unreadCount: 3,
  loading: false,
};

vi.mock("@/lib/contexts", () => ({
  useAuth: () => mockAuthState,
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useTheme: () => mockThemeState,
  useCart: () => mockCartState,
  useNotification: () => mockNotificationState,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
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

describe("Batch 1 Global Shell Accessibility", () => {
  beforeEach(() => {
    mockAuthState.user = { uid: "user-1", displayName: "rishi dev", phoneNumber: "+919876543210" };
    mockNotificationState.unreadCount = 3;
    mockNotificationState.loading = false;
    mockAuthState.claims = {};
    mockAuthState.claimsReady = true;
    mockThemeState.theme = "light";
    mockCartState.itemCount = 2;
    mockNotificationState.unreadCount = 3;
    mockNotificationState.loading = false;
  });

  describe("Navbar — Profile vs Dashboard separation & accessible icon controls", () => {
    it("points Profile to /profile and renders no dashboard shortcut for regular customers", () => {
      const html = renderToStaticMarkup(React.createElement(Navbar));

      expect(html).toContain('href="/profile"');
      expect(html).toContain('aria-label="Profile"');
      expect(html).toContain('aria-label="Notifications, 3 unread"');
      expect(html).toContain('aria-label="Open cart, 2 items"');
      expect(html).toContain('aria-label="Switch to dark theme"');
      expect(html).toContain('aria-label="Log out"');
      expect(html).toContain('aria-label="Open navigation menu"');
      expect(html).not.toContain('href="/admin"');
      expect(html).not.toContain('href="/hotel"');
      expect(html).not.toContain('href="/kitchen"');
      expect(html).not.toContain('href="/driver"');
      expect(html).not.toContain('href="/together"');
    });

    it("keeps Profile pointing to /profile for super_admin while showing a separate Dashboard shortcut", () => {
      mockAuthState.claims = { super_admin: true };
      const html = renderToStaticMarkup(React.createElement(Navbar));

      expect(html).toContain('href="/profile"');
      expect(html).toContain('aria-label="Profile"');
      expect(html).toContain('href="/admin"');
      expect(html).toContain('aria-label="Admin Dashboard"');
    });

    it("shows only the authorized Hotel Dashboard shortcut for hotel_admin without exposing /admin", () => {
      mockAuthState.claims = { hotel_admin: true };
      const html = renderToStaticMarkup(React.createElement(Navbar));

      expect(html).toContain('href="/profile"');
      expect(html).toContain('href="/hotel"');
      expect(html).toContain('aria-label="Hotel Dashboard"');
      expect(html).not.toContain('href="/admin"');
      expect(html).not.toContain('href="/driver"');
    });

    it("shows only the Driver Dashboard shortcut for rider and fails closed on stale claims.role", () => {
      mockAuthState.claims = { rider: true };
      const riderHtml = renderToStaticMarkup(React.createElement(Navbar));
      expect(riderHtml).toContain('href="/profile"');
      expect(riderHtml).toContain('href="/driver"');
      expect(riderHtml).not.toContain('href="/admin"');
      expect(riderHtml).not.toContain('href="/hotel"');

      mockAuthState.claims = { role: "super_admin" };
      const staleRoleHtml = renderToStaticMarkup(React.createElement(Navbar));
      expect(staleRoleHtml).toContain('href="/profile"');
      expect(staleRoleHtml).not.toContain('href="/admin"');
    });
  });

  describe("BottomNav & StorefrontTopBar — 2-item obsidian dock (Home + Profile), landmarks & 44px touch targets", () => {
    it("renders clean 2-item floating obsidian BottomNav with active white Home pill, zero /together or /orders links, and >=44px touch targets", () => {
      const html = renderToStaticMarkup(React.createElement(BottomNav));

      expect(html).toContain('aria-label="Bottom navigation"');
      expect(html).toContain("bg-[#181512]");
      expect(html).toContain("bg-white text-[#181512]");
      expect(html).toContain('href="/"');
      expect(html).not.toContain('href="/together"');
      expect(html).not.toContain('href="/orders"');
      expect(html).toContain('href="/profile"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
      expect(html).not.toContain("text-[10px]");
    });

    it("renders StorefrontTopBar with accessible Bell, Bag, clickable location trigger, zero /together links, and role-safe dashboard isolation", () => {
      const customerHtml = renderToStaticMarkup(
        React.createElement(StorefrontTopBar, {
          locationStatus: "unset",
          onOpenLocationPicker: vi.fn(),
        })
      );
      expect(customerHtml).toContain('aria-label="Notifications, 3 unread"');
      expect(customerHtml).toContain(">3<");
      expect(customerHtml).toContain("Hi, Rishi Dev");
      expect(customerHtml).toContain('aria-label="Open cart, 2 items"');
      expect(customerHtml).toContain("Select location");
      expect(customerHtml).toContain("min-w-[44px] min-h-[44px]");
      expect(customerHtml).not.toContain('href="/together"');
      expect(customerHtml).not.toContain('href="/admin"');
      expect(customerHtml).not.toContain('href="/hotel"');

      mockNotificationState.unreadCount = 15;
      const manyUnreadHtml = renderToStaticMarkup(
        React.createElement(StorefrontTopBar, {
          locationStatus: "unset",
          onOpenLocationPicker: vi.fn(),
        })
      );
      expect(manyUnreadHtml).toContain('aria-label="Notifications, 15 unread"');
      expect(manyUnreadHtml).toContain(">9+<");

      mockAuthState.claims = { hotel_admin: true };
      const hotelHtml = renderToStaticMarkup(
        React.createElement(StorefrontTopBar, {
          locationStatus: "unset",
          onOpenLocationPicker: vi.fn(),
        })
      );
      expect(hotelHtml).toContain('href="/hotel"');
      expect(hotelHtml).not.toContain('href="/admin"');
    });

    it("F-010: CartPage back link uses aria-label='Back to menu'", async () => {
      const fs = await import("node:fs");
      const path = await import("node:path");
      const cartSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/cart/page.tsx"),
        "utf8"
      );
      expect(cartSrc).toContain('aria-label="Back to menu"');
      expect(cartSrc).not.toContain('aria-label="Back to restaurants"');
    });
  });

  describe("SearchBar — accessible label, visible focus & clear button", () => {
    it("renders an accessible input without outline-none and a 44px labeled clear button when populated", () => {
      const emptyHtml = renderToStaticMarkup(
        React.createElement(SearchBar, {
          value: "",
          onChange: vi.fn(),
          placeholder: "Search restaurants or cuisines...",
        })
      );
      expect(emptyHtml).toContain('aria-label="Search restaurants or cuisines..."');
      expect(emptyHtml).toContain("min-h-[44px]");
      expect(emptyHtml).not.toContain("outline-none");
      expect(emptyHtml).not.toContain('aria-label="Clear search"');

      const filledHtml = renderToStaticMarkup(
        React.createElement(SearchBar, {
          value: "paneer",
          onChange: vi.fn(),
          placeholder: "Search dishes",
        })
      );
      expect(filledHtml).toContain('aria-label="Clear search"');
      expect(filledHtml).toContain("min-w-[44px] min-h-[44px]");
    });
  });

  describe("Modal — accessible close control, dialog role & focus trap/restoration", () => {
    it("renders role=dialog, aria-modal, aria-labelledby, and a 44px accessible close button", () => {
      const html = renderToStaticMarkup(
        <Modal isOpen={true} onClose={vi.fn()} title="Confirm Action">
          <p>Modal body</p>
        </Modal>
      );

      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain("aria-labelledby=");
      expect(html).toContain('aria-label="Close modal"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
      expect(html).toContain("Confirm Action");
    });

    it("returns empty markup when closed", () => {
      const html = renderToStaticMarkup(
        <Modal isOpen={false} onClose={vi.fn()} title="Hidden">
          <p>Body</p>
        </Modal>
      );
      expect(html).toBe("");
    });

    it("preserves useFocusTrap Tab cycling and restores focus to triggering element on close", async () => {
      const triggerFocus = vi.fn();
      const firstFocus = vi.fn();
      const lastFocus = vi.fn();
      const listeners = new Map<string, (e: KeyboardEvent) => void>();

      const triggerEl = { focus: triggerFocus } as unknown as HTMLElement;
      const firstEl = { focus: firstFocus } as unknown as HTMLElement;
      const lastEl = { focus: lastFocus } as unknown as HTMLElement;

      const mockDocument = {
        activeElement: triggerEl as HTMLElement | null,
      };
      vi.stubGlobal("document", mockDocument);

      const containerEl = {
        querySelectorAll: () => [firstEl, lastEl],
        contains: (el: HTMLElement | null) => el === firstEl || el === lastEl,
        addEventListener: (event: string, fn: (e: KeyboardEvent) => void) => {
          listeners.set(event, fn);
        },
        removeEventListener: (event: string) => {
          listeners.delete(event);
        },
      } as unknown as HTMLElement;

      let cleanupFn: (() => void) | undefined;
      vi.resetModules();
      vi.doMock("react", async () => {
        const actual = await vi.importActual<typeof import("react")>("react");
        return {
          ...actual,
          useEffect: (effect: () => void | (() => void)) => {
            const result = effect();
            if (typeof result === "function") {
              cleanupFn = result;
            }
          },
        };
      });

      const { useFocusTrap } = await import("@/lib/hooks/useFocusTrap");
      useFocusTrap({ current: containerEl }, true);

      // Focus moves into first focusable element inside dialog
      expect(firstFocus).toHaveBeenCalledTimes(1);

      // Shift+Tab on first element wraps to last element
      mockDocument.activeElement = firstEl;
      const preventDefault = vi.fn();
      listeners.get("keydown")?.({
        key: "Tab",
        shiftKey: true,
        preventDefault,
      } as unknown as KeyboardEvent);
      expect(lastFocus).toHaveBeenCalledTimes(1);
      expect(preventDefault).toHaveBeenCalledTimes(1);

      // Tab on last element wraps to first element
      mockDocument.activeElement = lastEl;
      listeners.get("keydown")?.({
        key: "Tab",
        shiftKey: false,
        preventDefault,
      } as unknown as KeyboardEvent);
      expect(firstFocus).toHaveBeenCalledTimes(2);

      // Closing modal runs cleanup and restores focus to trigger element
      cleanupFn?.();
      expect(triggerFocus).toHaveBeenCalledTimes(1);

      vi.doUnmock("react");
      vi.resetModules();
      vi.unstubAllGlobals();
    });
  });

  describe("Batch 4 Part 4B: Together & Partner A11y, Contrast, Touch Targets & Mobile Nav (TWP-012..TWP-015)", () => {
    it("enforces TWP-012 contrast tokens, TWP-013 44px touch targets, TWP-014 landmarks/labels/ARIA, TWP-015 BottomNav, and Batch 3 OOS swipe polish", async () => {
      const fs = await import("node:fs");
      const path = await import("node:path");
      const readSrc = (rel: string) =>
        fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");

      const togetherSrc = readSrc("src/app/together/page.tsx");
      const roomSrc = readSrc("src/app/together/room/[roomId]/page.tsx");
      const partnerSrc = readSrc("src/app/track/partner/page.tsx");
      const orderPageSrc = readSrc("src/app/order/[id]/page.tsx");

      // TWP-012: zero legacy failing contrast classes across Together, Room, Partner
      for (const [label, src] of [
        ["together/page.tsx", togetherSrc],
        ["together/room/[roomId]/page.tsx", roomSrc],
        ["track/partner/page.tsx", partnerSrc],
      ] as const) {
        expect(src, `${label} must not use bg-emerald-600`).not.toContain("bg-emerald-600");
        expect(src, `${label} must not use bg-pink-600`).not.toContain("bg-pink-600");
        expect(src, `${label} must not use #ec4899`).not.toContain("#ec4899");
        expect(src, `${label} must not use #8b5cf6`).not.toContain("#8b5cf6");
        expect(src, `${label} must not use text-pink-600`).not.toContain("text-pink-600");
        expect(src, `${label} must not use text-amber-600`).not.toContain("text-amber-600");
        expect(src, `${label} must not use text-orange-600`).not.toContain("text-orange-600");
        expect(src, `${label} must not use text-emerald-600`).not.toContain("text-emerald-600");
        expect(src, `${label} must not use text-violet-600`).not.toContain("text-violet-600");
        expect(src, `${label} must not pair bg-emerald-500/15 with text-emerald-700`).not.toMatch(
          /bg-emerald-500\/15[^>]*text-emerald-700/
        );
      }

      // Specific verified TWP-012 tokens
      expect(togetherSrc).toContain("bg-pink-700 hover:bg-pink-800");
      expect(togetherSrc).toContain("bg-violet-700 hover:bg-violet-800");
      expect(togetherSrc).toContain("bg-emerald-700 hover:bg-emerald-800");
      expect(togetherSrc).toContain("text-emerald-700 dark:text-emerald-400");
      expect(togetherSrc).toContain("text-pink-800 dark:text-pink-300");
      expect(togetherSrc).toContain("text-amber-800 dark:text-amber-400");
      expect(roomSrc).toContain("bg-emerald-700 hover:bg-emerald-800");
      expect(roomSrc).toContain("bg-pink-700 hover:bg-pink-800");
      expect(roomSrc).toContain("text-orange-800 dark:text-orange-300");
      expect(roomSrc).toContain("text-red-700 dark:text-red-400");
      expect(partnerSrc).toContain("bg-emerald-500/15 text-emerald-800 dark:text-emerald-400");
      expect(partnerSrc).toContain("text-pink-800 dark:text-pink-300");
      expect(partnerSrc).toContain("text-violet-700 dark:text-violet-300");
      expect(orderPageSrc).not.toContain("Split this bill");
      expect(orderPageSrc).not.toContain("Safe Partner Tracking Link");

      // TWP-013: >=44px touch targets across all 3 pages
      expect(togetherSrc).toContain("min-h-[44px]");
      expect(roomSrc).toContain("min-h-[44px]");
      expect(partnerSrc).toContain("min-h-[44px]");

      // TWP-014: landmarks, tabIndex={-1}, scroll-mt-20, 4 input labels, aria-pressed, WAI-ARIA tabs, aria-live
      for (const src of [togetherSrc, roomSrc, partnerSrc]) {
        expect(src).toContain('id="main-content"');
        expect(src).toContain("tabIndex={-1}");
        expect(src).toContain("scroll-mt-20");
        expect(src).toContain('aria-live="polite"');
        expect(src).toContain('aria-atomic="true"');
      }

      // 4 explicit labels for hostName, partnerAName, partnerBName, joinName
      expect(togetherSrc).toContain('htmlFor="together-host-name"');
      expect(togetherSrc).toContain('id="together-host-name"');
      expect(togetherSrc).toContain('htmlFor="together-partner-a-name"');
      expect(togetherSrc).toContain('id="together-partner-a-name"');
      expect(togetherSrc).toContain('htmlFor="together-partner-b-name"');
      expect(togetherSrc).toContain('id="together-partner-b-name"');
      expect(roomSrc).toContain('htmlFor="room-join-name"');
      expect(roomSrc).toContain('id="room-join-name"');

      // aria-pressed on craving chips, wheel mode toggles, trivia options
      expect(togetherSrc).toContain("aria-pressed={personACraving === opt.key}");
      expect(togetherSrc).toContain("aria-pressed={personBCraving === opt.key}");
      expect(togetherSrc).toContain('aria-pressed={wheelMode === "food"}');
      expect(togetherSrc).toContain('aria-pressed={wheelMode === "bill"}');
      expect(partnerSrc).toContain("aria-pressed={selectedTriviaOption === idx}");

      // WAI-ARIA tabs on Shared Room
      expect(roomSrc).toContain('role="tablist"');
      expect(roomSrc).toContain('role="tab"');
      expect(roomSrc).toContain('aria-selected={activeTab === "cart"}');
      expect(roomSrc).toContain('aria-selected={activeTab === "swipe"}');
      expect(roomSrc).toContain('aria-controls="room-panel-cart"');
      expect(roomSrc).toContain('aria-controls="room-panel-swipe"');
      expect(roomSrc).toContain('role="tabpanel"');
      expect(roomSrc).toContain('aria-labelledby="room-tab-cart"');
      expect(roomSrc).toContain('aria-labelledby="room-tab-swipe"');

      // Batch 3 prefers-reduced-motion preserved + 1-option upright wheel landing
      expect(togetherSrc).toContain("(prefers-reduced-motion: reduce)");
      expect(togetherSrc).toContain("wheelFoodPool.length === 1 ? 0");

      // Batch 3 polish #2: last-card OOS swipe auto-retry excludes batchIds and honors finalBatch
      expect(roomSrc).toContain("const batchIds = new Set(batch.map((s) => s.itemId));");
      expect(roomSrc).toContain("!batchIds.has(item.id)");

      // TWP-015: Partner Tracking renders <BottomNav /> and pb-24 md:pb-14
      expect(partnerSrc).toContain("BottomNav");
      expect(partnerSrc).toContain("<BottomNav />");
      expect(partnerSrc).toContain("pb-24 md:pb-14");
    });
  });
});
