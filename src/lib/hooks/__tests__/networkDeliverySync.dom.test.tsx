// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const mockFetchPublicBranchMenu = vi.fn();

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

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: () => ({}),
  doc: () => ({}),
  query: () => ({}),
  where: () => ({}),
  orderBy: () => ({}),
  limit: () => ({}),
  onSnapshot: () => () => {},
  getDocs: async () => ({ docs: [] }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch,
    children,
    ...rest
  }: {
    href: string;
    prefetch?: boolean;
    children: React.ReactNode;
    [key: string]: unknown;
  }) =>
    React.createElement(
      "a",
      {
        href,
        "data-prefetch": prefetch === false ? "false" : "default",
        ...rest,
      },
      children
    ),
}));

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    quality,
    priority,
    loading,
    className,
    onError,
    onLoad,
  }: {
    src: string;
    alt: string;
    quality?: number;
    priority?: boolean;
    loading?: string;
    className?: string;
    onError?: () => void;
    onLoad?: () => void;
  }) =>
    React.createElement("img", {
      src,
      alt,
      "data-next-image": "true",
      "data-quality": quality !== undefined ? String(quality) : undefined,
      "data-priority": priority ? "true" : undefined,
      loading,
      className,
      onError,
      onLoad,
    }),
}));

vi.mock("@/lib/storefront/publicMenuClient", () => {
  class PublicMenuFetchError extends Error {
    readonly status: number | null;
    readonly code: string;
    readonly retryable: boolean;
    constructor(
      message: string,
      details: { status: number | null; code: string; retryable: boolean }
    ) {
      super(message);
      this.status = details.status;
      this.code = details.code;
      this.retryable = details.retryable;
    }
  }
  return {
    PublicMenuFetchError,
    fetchPublicBranchMenu: (...args: unknown[]) => mockFetchPublicBranchMenu(...args),
  };
});

import {
  NetworkDeliveryProvider,
  useNetworkDelivery,
} from "@/lib/hooks/useNetworkDelivery";
import {
  VisualExperienceProvider,
  useAdaptiveTierControl,
} from "@/lib/hooks/useAdaptiveTier";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { BranchMenuExperience } from "@/lib/components/storefront/BranchMenuExperience";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { RestaurantCard } from "@/lib/components/restaurant/RestaurantCard";

function setupMockNetwork(initial: {
  onLine: boolean;
  saveData?: boolean;
  effectiveType?: string | null;
}) {
  let isOnline = initial.onLine;
  let saveData = initial.saveData ?? false;
  let effectiveType = initial.effectiveType ?? "4g";

  const winListeners = new Map<string, Set<EventListener>>();
  const connListeners = new Set<() => void>();

  const origWinAdd = window.addEventListener.bind(window);
  const origWinRemove = window.removeEventListener.bind(window);

  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
      if (type === "online" || type === "offline") {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        if (typeof fn === "function") winListeners.get(type)!.add(fn);
        return;
      }
      origWinAdd(type, fn, opts);
    }
  );
  vi.spyOn(window, "removeEventListener").mockImplementation(
    (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
      if (type === "online" || type === "offline") {
        if (typeof fn === "function") winListeners.get(type)?.delete(fn);
        return;
      }
      origWinRemove(type, fn, opts);
    }
  );

  const connectionObj = {
    get saveData() {
      return saveData;
    },
    get effectiveType() {
      return effectiveType;
    },
    addEventListener: (_t: string, cb: () => void) => {
      connListeners.add(cb);
    },
    removeEventListener: (_t: string, cb: () => void) => {
      connListeners.delete(cb);
    },
  };

  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => isOnline,
  });
  Object.defineProperty(navigator, "connection", {
    configurable: true,
    get: () => connectionObj,
  });
  Object.defineProperty(navigator, "deviceMemory", {
    configurable: true,
    get: () => 8,
  });
  Object.defineProperty(navigator, "hardwareConcurrency", {
    configurable: true,
    get: () => 8,
  });

  return {
    winListeners,
    connListeners,
    setOnline(next: boolean) {
      const prev = isOnline;
      isOnline = next;
      const evtName = next ? "online" : "offline";
      if (prev !== next) {
        winListeners.get(evtName)?.forEach((fn) => fn(new Event(evtName)));
      }
    },
    fireRawWindowEvent(evtName: "online" | "offline") {
      winListeners.get(evtName)?.forEach((fn) => fn(new Event(evtName)));
    },
    setConnection(next: { saveData?: boolean; effectiveType?: string | null }) {
      if (next.saveData !== undefined) saveData = next.saveData;
      if (next.effectiveType !== undefined) effectiveType = next.effectiveType ?? "4g";
      connListeners.forEach((cb) => cb());
    },
  };
}

describe("Batch 2 DOM — NetworkDeliveryProvider, Visual Isolation, Single Retry & Menu Refresh", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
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
    vi.restoreAllMocks();
  });

  it("mounts single listener lifecycle, skips re-renders on no-op events, and never alters VisualExperienceProvider tier or reducedMotion", async () => {
    const net = setupMockNetwork({ onLine: true, saveData: false, effectiveType: "4g" });

    let renderCount = 0;
    let latestNet: ReturnType<typeof useNetworkDelivery> | null = null;
    let latestVisual: ReturnType<typeof useAdaptiveTierControl> | null = null;

    function Probe() {
      renderCount += 1;
      latestNet = useNetworkDelivery();
      latestVisual = useAdaptiveTierControl();
      return React.createElement(
        "div",
        null,
        React.createElement(BottomNav),
        React.createElement(RestaurantCard, {
          id: "r1",
          name: "Gangaram",
          slug: "gangaram",
          city: "Patna",
          isOnline: true,
        })
      );
    }

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(
          VisualExperienceProvider,
          null,
          React.createElement(NetworkDeliveryProvider, null, React.createElement(Probe))
        )
      );
    });

    expect(net.winListeners.get("online")?.size).toBe(1);
    expect(net.winListeners.get("offline")?.size).toBe(1);
    expect(net.connListeners.size).toBe(1);
    expect(latestVisual!.tier).toBe("flagship");
    expect(latestVisual!.reducedMotion).toBe(false);
    expect(latestNet!.deliveryProfile).toBe("standard");
    expect(latestNet!.imageQuality).toBe(75);
    expect(container.querySelectorAll('a[data-prefetch="false"]').length).toBe(0);

    // No-op online event produces zero extra renders
    const rendersBeforeNoOp = renderCount;
    await act(async () => {
      net.fireRawWindowEvent("online");
      net.setConnection({});
    });
    expect(renderCount).toBe(rendersBeforeNoOp);

    // 2G + Save-Data constrains delivery without touching Visual Experience tier
    await act(async () => {
      net.setConnection({ saveData: true, effectiveType: "2g" });
    });
    expect(latestNet!.deliveryProfile).toBe("data_saver");
    expect(latestNet!.imageQuality).toBe(60);
    expect(latestNet!.allowNonCriticalPrefetch).toBe(false);
    expect(latestVisual!.tier).toBe("flagship");
    expect(latestVisual!.effectiveUiMode).toBe("3d");
    expect(container.querySelectorAll('a[data-prefetch="false"]').length).toBeGreaterThan(0);

    // Offline -> Online transitions increment reconnectEpoch strictly once
    await act(async () => {
      net.setOnline(false);
    });
    expect(latestNet!.deliveryProfile).toBe("offline");
    expect(latestNet!.reconnectEpoch).toBe(0);
    expect(latestVisual!.tier).toBe("flagship");

    await act(async () => {
      net.setOnline(true);
    });
    expect(latestNet!.isOnline).toBe(true);
    expect(latestNet!.reconnectEpoch).toBe(1);
    expect(latestVisual!.tier).toBe("flagship");

    await act(async () => {
      root!.unmount();
      root = null;
    });
    expect(net.winListeners.get("online")?.size).toBe(0);
    expect(net.winListeners.get("offline")?.size).toBe(0);
    expect(net.connListeners.size).toBe(0);
  });

  it("SafeFoodImage retries at most once per failed valid source on offline -> online reconnect with zero retry storms", async () => {
    const net = setupMockNetwork({ onLine: true });

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(
          NetworkDeliveryProvider,
          null,
          React.createElement(
            "div",
            null,
            React.createElement(SafeFoodImage, {
              src: "https://images.unsplash.com/broken.jpg",
              alt: "Broken Dish",
              sizes: "120px",
              fallbackVariant: "veg",
            }),
            React.createElement(SafeFoodImage, {
              src: "https://images.unsplash.com/healthy.jpg",
              alt: "Healthy Dish",
              sizes: "120px",
              fallbackVariant: "veg",
            })
          )
        )
      );
    });

    const brokenImg = container.querySelector('img[alt="Broken Dish"]');
    expect(brokenImg).not.toBeNull();

    // Trigger initial failure while online (epoch 0) -> falls back to SVG
    await act(async () => {
      brokenImg!.dispatchEvent(new Event("error", { bubbles: false }));
    });
    expect(container.querySelector('img[alt="Broken Dish"]')).toBeNull();
    expect(container.querySelector('div[aria-label="Broken Dish"]')).not.toBeNull();

    // Going offline keeps fallback; coming online (epoch 1) triggers exactly 1 retry
    await act(async () => {
      net.setOnline(false);
    });
    expect(container.querySelector('img[alt="Broken Dish"]')).toBeNull();

    await act(async () => {
      net.setOnline(true);
    });
    const retriedImg = container.querySelector('img[alt="Broken Dish"]');
    expect(retriedImg).not.toBeNull();

    // Healthy image was never unmounted
    expect(container.querySelector('img[alt="Healthy Dish"]')).not.toBeNull();

    // If retry fails again at epoch 1, stays permanently in fallback until a new reconnect
    await act(async () => {
      retriedImg!.dispatchEvent(new Event("error", { bubbles: false }));
    });
    expect(container.querySelector('img[alt="Broken Dish"]')).toBeNull();

    // Connection change while staying online does NOT trigger a retry storm
    await act(async () => {
      net.setConnection({ effectiveType: "3g" });
    });
    expect(container.querySelector('img[alt="Broken Dish"]')).toBeNull();
  });

  it("BranchMenuExperience skips offline background focus refreshes, runs 1 deduplicated refresh on reconnect, and keeps manual Retry working offline", async () => {
    const net = setupMockNetwork({ onLine: false });
    mockFetchPublicBranchMenu.mockRejectedValue(new Error("Offline network error"));

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(
          NetworkDeliveryProvider,
          null,
          React.createElement(BranchMenuExperience, {
            merchantId: "branch-1",
          })
        )
      );
    });

    // Initial mount load fails -> Retry button visible and usable even while offline
    expect(mockFetchPublicBranchMenu).toHaveBeenCalledTimes(1);
    const retryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Retry")
    );
    expect(retryBtn).toBeDefined();

    // Manual Retry works even when browser reports offline
    await act(async () => {
      retryBtn!.click();
    });
    expect(mockFetchPublicBranchMenu).toHaveBeenCalledTimes(2);

    // Hydrated menu scenario: test background focus skip offline & single reconnect refresh
    mockFetchPublicBranchMenu.mockClear();
    mockFetchPublicBranchMenu.mockResolvedValue([
      {
        id: "dish-1",
        name: "Paneer Tikka",
        description: "Fresh",
        ourPrice: 220,
        aggregatorPrice: 260,
        category: "Starters",
        imageUrl: "/studio/dishes/paneer-tikka.png",
        veg: true,
        isAvailable: true,
        sortOrder: 1,
      },
    ]);

    await act(async () => {
      root!.render(
        React.createElement(
          NetworkDeliveryProvider,
          null,
          React.createElement(BranchMenuExperience, {
            key: "branch-2",
            merchantId: "branch-2",
            initialMenuItems: [
              {
                id: "dish-1",
                name: "Paneer Tikka",
                description: "Fresh",
                ourPrice: 220,
                aggregatorPrice: 260,
                category: "Starters",
                imageUrl: "/studio/dishes/paneer-tikka.png",
                veg: true,
                isAvailable: true,
                sortOrder: 1,
              },
            ],
          })
        )
      );
    });

    // Focus/visibility while offline -> skipped (0 fetches)
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mockFetchPublicBranchMenu).toHaveBeenCalledTimes(0);

    // Reconnect (offline -> online) triggers 1 deduplicated background refresh
    await act(async () => {
      net.setOnline(true);
    });
    expect(mockFetchPublicBranchMenu).toHaveBeenCalledTimes(1);

    // Immediate focus within MENU_REFRESH_DEDUPE_MS is deduplicated (still 1 call)
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(mockFetchPublicBranchMenu).toHaveBeenCalledTimes(1);
  });
});
