// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  UI_TIER_OVERRIDE_STORAGE_KEY,
  VisualExperienceProvider,
  getVisualExperienceStatusLabel,
  readAdaptiveTierOverride,
  setAdaptiveTierOverride,
  useAdaptiveTierControl,
} from "@/lib/hooks/useAdaptiveTier";
import { AdaptiveUiSync } from "@/app/providers";
import { BranchMenuExperience } from "@/lib/components/storefront/BranchMenuExperience";
import type { PublicMenuItemDTO } from "@/lib/storefront/serverStorefrontLoader";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---- Peripheral mocks for BranchMenuExperience & providers.tsx imports ----
// NOTE: Neither VisualExperienceProvider, AdaptiveUiSync, useAdaptiveTierControl,
// BranchMenuExperience, QuickAddSheet, nor PlateStudioComposer are mocked.

const mockCartState = {
  items: [] as Array<{
    itemId: string;
    name: string;
    ourPrice: number;
    aggregatorPrice: number | null;
    qty: number;
  }>,
  merchantId: null as string | null,
  itemCount: 0,
  subTotal: 0,
  totalSavings: 0,
  addItem: vi.fn(),
  addItems: vi.fn(),
  removeItem: vi.fn(),
  updateQty: vi.fn(),
  openCartDrawer: vi.fn(),
};

vi.mock("@/lib/contexts", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
  LocationProvider: ({ children }: { children: React.ReactNode }) => children,
  CartProvider: ({ children }: { children: React.ReactNode }) => children,
  ActiveOrderProvider: ({ children }: { children: React.ReactNode }) => children,
  NotificationProvider: ({ children }: { children: React.ReactNode }) => children,
  useCart: () => mockCartState,
  useAuth: () => ({ user: null, claims: null, claimsReady: true, loading: false, logout: vi.fn() }),
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

vi.mock("@/lib/i18n/LanguageContext", () => ({
  LanguageProvider: ({ children }: { children: React.ReactNode }) => children,
  useLanguage: () => ({ locale: "en", t: (k: string) => k }),
}));

vi.mock("@/lib/components/cart/GlobalCartDrawer", () => ({
  GlobalCartDrawer: () => null,
}));

vi.mock("@/lib/components/cart/MerchantSwitchModal", () => ({
  MerchantSwitchModal: () => null,
}));

vi.mock("@/lib/navigation/navStack", () => ({
  recordRouteVisit: vi.fn(),
}));

vi.mock("react-hot-toast", () => ({
  Toaster: () => null,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/h/test-branch",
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
  default: ({
    src,
    alt,
    className,
  }: {
    src: string;
    alt: string;
    className?: string;
  }) => React.createElement("img", { src, alt, className }),
}));

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: () => ({}),
  doc: () => ({}),
  query: () => ({}),
  where: () => ({}),
  onSnapshot: () => () => {},
}));

vi.mock("@/lib/components/review/ReviewsSection", () => ({
  ReviewsSection: () => null,
}));

vi.mock("@/lib/storefront/publicMenuClient", () => ({
  PublicMenuFetchError: class extends Error {},
  fetchPublicBranchMenu: vi.fn(async () => []),
}));

interface MockBatteryManager {
  charging: boolean;
  level: number;
  addEventListener: (type: string, cb: () => void) => void;
  removeEventListener: (type: string, cb: () => void) => void;
  emit: (type: string) => void;
}

function createMockBattery(initial: { charging: boolean; level: number }): MockBatteryManager {
  const listeners = new Map<string, Set<() => void>>();
  return {
    charging: initial.charging,
    level: initial.level,
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type, cb) {
      listeners.get(type)?.delete(cb);
    },
    emit(type) {
      listeners.get(type)?.forEach((cb) => cb());
    },
  };
}

function installBrowserEnvironment(opts: {
  deviceMemory?: number;
  hardwareConcurrency?: number;
  finePointer?: boolean;
  reducedMotion?: boolean;
  battery?: MockBatteryManager;
}) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches:
        (query.includes("prefers-reduced-motion") && Boolean(opts.reducedMotion)) ||
        (query.includes("pointer: fine") && Boolean(opts.finePointer)),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });

  Object.defineProperty(navigator, "deviceMemory", {
    configurable: true,
    value: opts.deviceMemory,
  });
  Object.defineProperty(navigator, "hardwareConcurrency", {
    configurable: true,
    value: opts.hardwareConcurrency,
  });
  Object.defineProperty(navigator, "getBattery", {
    configurable: true,
    value: opts.battery ? () => Promise.resolve(opts.battery) : undefined,
  });
}

const SAMPLE_MENU_ITEMS: PublicMenuItemDTO[] = [
  {
    id: "item-barfi",
    name: "Kaju Barfi",
    description: "Rich cashew fudge",
    category: "Sweets",
    ourPrice: 320,
    aggregatorPrice: 380,
    veg: true,
    isAvailable: true,
    imageUrl: "https://example.com/barfi.jpg",
    sortOrder: 1,
    measureUnit: "250g",
    packingZone: "mithai_box",
  },
  {
    id: "item-lassi",
    name: "Malai Lassi",
    description: "Chilled churned yogurt",
    category: "Beverages",
    ourPrice: 80,
    aggregatorPrice: 95,
    veg: true,
    isAvailable: true,
    imageUrl: "https://example.com/lassi.jpg",
    sortOrder: 2,
    measureUnit: "250ml",
    packingZone: "chilled_dairy",
  },
];

const ORIGINAL_MATCH_MEDIA = Object.getOwnPropertyDescriptor(window, "matchMedia");
const ORIGINAL_LOCAL_STORAGE = Object.getOwnPropertyDescriptor(window, "localStorage");
const ORIGINAL_DEVICE_MEMORY = Object.getOwnPropertyDescriptor(navigator, "deviceMemory");
const ORIGINAL_HARDWARE_CONCURRENCY = Object.getOwnPropertyDescriptor(
  navigator,
  "hardwareConcurrency"
);
const ORIGINAL_GET_BATTERY = Object.getOwnPropertyDescriptor(navigator, "getBattery");

function restorePropertyDescriptor(
  target: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined
) {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    Reflect.deleteProperty(target, key);
  }
}

function restoreBrowserEnvironment() {
  restorePropertyDescriptor(window, "matchMedia", ORIGINAL_MATCH_MEDIA);
  restorePropertyDescriptor(window, "localStorage", ORIGINAL_LOCAL_STORAGE);
  restorePropertyDescriptor(navigator, "deviceMemory", ORIGINAL_DEVICE_MEMORY);
  restorePropertyDescriptor(
    navigator,
    "hardwareConcurrency",
    ORIGINAL_HARDWARE_CONCURRENCY
  );
  restorePropertyDescriptor(navigator, "getBattery", ORIGINAL_GET_BATTERY);
}

describe("Batch 1.1 Mounted React Synchronization & Session Stability", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-ui-tier");
    setAdaptiveTierOverride("auto");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    restoreBrowserEnvironment();
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    container?.remove();
    try {
      window.localStorage.clear();
    } catch {
      // Ignore storage cleanup errors
    }
    setAdaptiveTierOverride("auto");
    document.documentElement.removeAttribute("data-ui-tier");
  });

  it("synchronizes two mounted sibling consumers, AdaptiveUiSync DOM attribute, battery transitions, and suppresses no-op re-renders", async () => {
    const battery = createMockBattery({ charging: false, level: 0.8 });
    installBrowserEnvironment({
      deviceMemory: 8,
      hardwareConcurrency: 8,
      finePointer: true,
      battery,
    });

    let consumerBRenders = 0;

    function SiblingA() {
      const ctrl = useAdaptiveTierControl();
      return React.createElement(
        "div",
        null,
        React.createElement(
          "span",
          { "data-testid": "sibling-a-tier" },
          `${ctrl.tier}|${getVisualExperienceStatusLabel({
            uiMode: ctrl.uiMode,
            tier: ctrl.tier,
            safetyClamped: ctrl.safetyClamped,
          })}`
        ),
        React.createElement(
          "button",
          { type: "button", onClick: () => ctrl.setUiMode("2d") },
          "mode-2d"
        ),
        React.createElement(
          "button",
          { type: "button", onClick: () => ctrl.setUiMode("3d") },
          "mode-3d"
        ),
        React.createElement(
          "button",
          { type: "button", onClick: () => ctrl.setUiMode("auto") },
          "mode-auto"
        )
      );
    }

    function SiblingB() {
      const ctrl = useAdaptiveTierControl();
      consumerBRenders += 1;
      return React.createElement(
        "span",
        { "data-testid": "sibling-b-tier" },
        `${ctrl.tier}|low:${String(Boolean(ctrl.lowBattery))}|mode:${ctrl.uiMode}`
      );
    }

    await act(async () => {
      root.render(
        React.createElement(
          VisualExperienceProvider,
          null,
          React.createElement(AdaptiveUiSync),
          React.createElement(SiblingA),
          React.createElement(SiblingB)
        )
      );
    });

    const aText = () =>
      container.querySelector('[data-testid="sibling-a-tier"]')?.textContent;
    const bText = () =>
      container.querySelector('[data-testid="sibling-b-tier"]')?.textContent;

    expect(aText()).toBe("flagship|Auto · 3D Studio");
    expect(bText()).toBe("flagship|low:false|mode:auto");
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("flagship");

    const settledRenders = consumerBRenders;

    // No-op events must not trigger extra consumer re-renders
    await act(async () => {
      battery.level = 0.79;
      battery.emit("levelchange");
      battery.level = 0.5;
      battery.emit("levelchange");
      window.dispatchEvent(
        new StorageEvent("storage", { key: "unrelated_key", newValue: "1" })
      );
      const autoBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "mode-auto"
      )!;
      autoBtn.click();
    });
    expect(consumerBRenders).toBe(settledRenders);

    // Battery drops below 15% unplugged -> updates both siblings + data-ui-tier
    await act(async () => {
      battery.level = 0.14;
      battery.emit("levelchange");
    });
    expect(consumerBRenders).toBe(settledRenders + 1);
    expect(aText()).toBe("light|Auto · 2D Fast");
    expect(bText()).toBe("light|low:true|mode:auto");
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("light");

    // Additional level drop while already below threshold does not re-render
    await act(async () => {
      battery.level = 0.1;
      battery.emit("levelchange");
    });
    expect(consumerBRenders).toBe(settledRenders + 1);

    // Plugging in recovers Auto cleanly
    await act(async () => {
      battery.charging = true;
      battery.emit("chargingchange");
    });
    expect(consumerBRenders).toBe(settledRenders + 2);
    expect(aText()).toBe("flagship|Auto · 3D Studio");
    expect(bText()).toBe("flagship|low:false|mode:auto");
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("flagship");

    // Calling setUiMode from SiblingA synchronizes SiblingB & DOM attribute
    await act(async () => {
      const btn2d = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "mode-2d"
      )!;
      btn2d.click();
    });
    expect(aText()).toBe("light|2D Fast");
    expect(bText()).toBe("light|low:false|mode:2d");
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("light");

    // Cross-tab StorageEvent uses event.newValue authoritatively
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: UI_TIER_OVERRIDE_STORAGE_KEY,
          newValue: "flagship",
        })
      );
    });
    expect(aText()).toBe("flagship|3D Studio");
    expect(bText()).toBe("flagship|low:false|mode:3d");
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("flagship");

    // sessionStorage clear & matching-key events must NOT affect localStorage override
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: null,
          newValue: null,
          storageArea: window.sessionStorage,
        })
      );
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: UI_TIER_OVERRIDE_STORAGE_KEY,
          newValue: "light",
          storageArea: window.sessionStorage,
        })
      );
    });
    expect(aText()).toBe("flagship|3D Studio");
    expect(bText()).toBe("flagship|low:false|mode:3d");
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("flagship");

    // Genuine localStorage clear (key === null, storageArea === window.localStorage) resets to Auto
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: null,
          newValue: null,
          storageArea: window.localStorage,
        })
      );
    });
    expect(aText()).toBe("flagship|Auto · 3D Studio");
    expect(bText()).toBe("flagship|low:false|mode:auto");
  });

  it("handles mounted storage failures (SecurityError, QuotaExceededError, failed removeItem) and cross-tab recovery", async () => {
    installBrowserEnvironment({
      deviceMemory: 8,
      hardwareConcurrency: 8,
      finePointer: true,
    });

    function Probe() {
      const ctrl = useAdaptiveTierControl();
      return React.createElement(
        "div",
        null,
        React.createElement(
          "span",
          { "data-testid": "probe-state" },
          `${ctrl.tier}:${ctrl.uiMode}`
        ),
        React.createElement(
          "button",
          { type: "button", onClick: () => ctrl.setUiMode("2d") },
          "set-2d"
        ),
        React.createElement(
          "button",
          { type: "button", onClick: () => ctrl.setUiMode("auto") },
          "set-auto"
        )
      );
    }

    await act(async () => {
      root.render(
        React.createElement(
          VisualExperienceProvider,
          null,
          React.createElement(AdaptiveUiSync),
          React.createElement(Probe)
        )
      );
    });

    const probeText = () =>
      container.querySelector('[data-testid="probe-state"]')?.textContent;
    expect(probeText()).toBe("flagship:auto");

    // Stub Storage prototype to throw QuotaExceededError on setItem while stale value stays in getItem
    const getSpy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockReturnValue("flagship");
    const setSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota", "QuotaExceededError");
      });
    const removeSpy = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(() => {
        throw new DOMException("Blocked", "SecurityError");
      });

    // Failed write preserves "light" in memory rather than reverting to stale "flagship"
    await act(async () => {
      const btn2d = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "set-2d"
      )!;
      btn2d.click();
    });
    expect(probeText()).toBe("light:2d");
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("light");
    expect(readAdaptiveTierOverride()).toBe("light");

    // Unrelated storage event must NOT clear the active failed-write fallback
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "other_setting", newValue: "abc" })
      );
    });
    expect(probeText()).toBe("light:2d");

    // Failed removeItem for Auto still switches UI cleanly to Auto
    await act(async () => {
      const btnAuto = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "set-auto"
      )!;
      btnAuto.click();
    });
    expect(probeText()).toBe("flagship:auto");
    expect(readAdaptiveTierOverride()).toBe("auto");

    // Relevant StorageEvent recovers and obeys event.newValue even while storage throws
    await act(async () => {
      btnClick("set-2d");
    });
    expect(probeText()).toBe("light:2d");

    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: UI_TIER_OVERRIDE_STORAGE_KEY,
          newValue: "flagship",
        })
      );
    });
    expect(probeText()).toBe("flagship:3d");

    getSpy.mockRestore();
    setSpy.mockRestore();
    removeSpy.mockRestore();

    // Throwing window.localStorage getter must not crash StorageEvent storageArea check
    try {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          throw new DOMException("Blocked", "SecurityError");
        },
      });
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: null,
            newValue: null,
            storageArea: window.sessionStorage,
          })
        );
      });
      expect(probeText()).toBe("flagship:3d");
    } finally {
      restorePropertyDescriptor(window, "localStorage", ORIGINAL_LOCAL_STORAGE);
    }

    function btnClick(label: string) {
      const btn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === label
      )!;
      btn.click();
    }
  });

  it("preserves open BranchMenuExperience PlateStudioComposer & QuickAddSheet sessions across tier transitions and clears on close/branch switch", async () => {
    const battery = createMockBattery({ charging: false, level: 0.85 });
    installBrowserEnvironment({
      deviceMemory: 8,
      hardwareConcurrency: 8,
      finePointer: true,
      battery,
    });

    const renderExperience = (merchantId = "m-1") =>
      React.createElement(
        VisualExperienceProvider,
        null,
        React.createElement(AdaptiveUiSync),
        React.createElement(BranchMenuExperience, {
          merchantId,
          slug: "main-branch",
          initialStorefront: {
            merchantId,
            name: "Gangaram Main",
            slug: "main-branch",
            city: "Jaipur",
            isOnline: true,
            brandColor: null,
            cuisine: "Sweets",
            openingHours: null,
            priceForTwo: null,
            promoBanner: null,
            onboardingStatus: "LIVE",
          },
          initialMenuItems: SAMPLE_MENU_ITEMS,
        })
      );

    await act(async () => {
      root.render(renderExperience("m-1"));
    });
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("flagship");

    // 1. Direction A: Studio -> light (Auto low battery while PlateStudioComposer is open)
    await act(async () => {
      const cardBtn = container.querySelector<HTMLButtonElement>("#product-item-barfi button");
      expect(cardBtn).not.toBeNull();
      cardBtn!.click();
    });

    // Wait for dynamic PlateStudioComposer chunk resolution cleanly inside act(...)
    const waitForStudioDialog = async () => {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
        const match = container.querySelector(
          '[role="dialog"][aria-label*="Kaju Barfi"]:not([aria-label^="Quick add"])'
        );
        if (match) return match;
      }
      throw new Error("Timed out waiting for PlateStudioComposer dialog");
    };

    const studioDialog = await waitForStudioDialog();
    expect(container.querySelector('[role="dialog"][aria-label="Quick add Kaju Barfi"]')).toBeNull();

    // Mutate composer state: pick the 2nd pack step (500g)
    const studioSteps = Array.from(
      studioDialog.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")
    );
    expect(studioSteps.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      studioSteps[1].click();
    });
    expect(studioSteps[1].getAttribute("aria-pressed")).toBe("true");

    // Trigger Auto low battery -> global Visual Experience Engine updates to "light",
    // but open PlateStudioComposer MUST stay mounted with unsaved selection intact!
    await act(async () => {
      battery.level = 0.1;
      battery.emit("levelchange");
    });
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("light");
    expect(container.querySelector('[role="dialog"][aria-label="Quick add Kaju Barfi"]')).toBeNull();
    const stillOpenDialog = container.querySelector(
      '[role="dialog"][aria-label*="Kaju Barfi"]:not([aria-label^="Quick add"])'
    );
    expect(stillOpenDialog).not.toBeNull();
    const preservedSteps = Array.from(
      stillOpenDialog!.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")
    );
    expect(preservedSteps[1].getAttribute("aria-pressed")).toBe("true");

    // Close PlateStudioComposer; next dish open uses updated "light" tier -> QuickAddSheet
    await act(async () => {
      const closeBtn = stillOpenDialog!.querySelector<HTMLButtonElement>(
        'button[aria-label="Close plate composer"]'
      );
      closeBtn!.click();
    });
    expect(container.querySelector('[role="dialog"][aria-label*="Kaju Barfi"]')).toBeNull();

    // 2. Direction B: Quick -> higher tier (QuickAddSheet stays mounted when charger is plugged in)
    await act(async () => {
      const cardBtn = container.querySelector<HTMLButtonElement>("#product-item-barfi button");
      cardBtn!.click();
    });
    const quickDialog = container.querySelector('[role="dialog"][aria-label="Quick add Kaju Barfi"]');
    expect(quickDialog).not.toBeNull();

    const quickSteps = Array.from(
      quickDialog!.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")
    );
    expect(quickSteps.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      quickSteps[1].click();
    });
    expect(quickSteps[1].getAttribute("aria-pressed")).toBe("true");

    // Charger plugged in -> global tier recovers to "flagship", QuickAddSheet remains open & preserves selection
    await act(async () => {
      battery.charging = true;
      battery.emit("chargingchange");
    });
    expect(document.documentElement.getAttribute("data-ui-tier")).toBe("flagship");
    const quickStillOpen = container.querySelector('[role="dialog"][aria-label="Quick add Kaju Barfi"]');
    expect(quickStillOpen).not.toBeNull();
    expect(
      Array.from(
        quickStillOpen!.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")
      )[1].getAttribute("aria-pressed")
    ).toBe("true");

    // Branch switch closes active session cleanly; reopening selects latest "flagship" PlateStudioComposer
    await act(async () => {
      root.render(renderExperience("m-2"));
    });
    expect(container.querySelector('[role="dialog"][aria-label*="Kaju Barfi"]')).toBeNull();

    await act(async () => {
      const cardBtn = container.querySelector<HTMLButtonElement>("#product-item-barfi button");
      cardBtn!.click();
    });
    const reopenedStudio = await waitForStudioDialog();
    expect(reopenedStudio).not.toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Quick add Kaju Barfi"]')).toBeNull();
  });
});
