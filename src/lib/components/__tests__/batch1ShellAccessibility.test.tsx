import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Navbar } from "../layout/Navbar";
import { BottomNav } from "../layout/BottomNav";
import { SearchBar } from "../common/SearchBar";
import { Modal } from "../common/Modal";

const mockAuthState: {
  user: { uid: string } | null;
  claims: Record<string, unknown> | null;
  logout: ReturnType<typeof vi.fn>;
} = {
  user: { uid: "user-1" },
  claims: {},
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
    mockAuthState.user = { uid: "user-1" };
    mockAuthState.claims = {};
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

  describe("BottomNav — landmarks, accessible names & 44px touch targets", () => {
    it("renders accessible names, >=44px touch targets, and F-007 11px primary-fill cart badge", () => {
      const html = renderToStaticMarkup(React.createElement(BottomNav));

      expect(html).toContain('aria-label="Bottom navigation"');
      expect(html).toContain('aria-label="Open cart, 2 items"');
      expect(html).toContain('aria-label="Alerts, 3 unread"');
      expect(html).toContain('href="/profile"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
      // F-007: cart badge uses >= 11px typography and --primary-fill
      expect(html).toContain("text-[11px]");
      expect(html).toContain("min-w-[18px] h-[18px] px-1");
      expect(html).toContain("var(--primary-fill)");
      expect(html).not.toContain("text-[10px]");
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
});
