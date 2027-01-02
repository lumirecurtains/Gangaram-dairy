import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  MAX_PROFILE_NAME_LENGTH,
  formatGreetingName,
  getActiveStaffRoles,
  reconcileAuthDisplayName,
  resolveRazorpayPrefillName,
  syncProfileName,
  validateProfileName,
} from "@/lib/profile/profileHelpers";
import {
  chunkItems,
  partitionNotificationsByAge,
  readAutoCleanupEnabled,
  writeAutoCleanupEnabled,
} from "@/lib/notifications/notificationCleanupHelpers";
import {
  popSmartBackTarget,
  recordRouteVisit,
  resolveSmartBackTarget,
} from "@/lib/navigation/navStack";
import {
  LoyaltyWalletCardView,
  fetchLoyaltyWallet,
} from "@/lib/components/profile/LoyaltyWalletCard";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  applyOptimisticPreferenceToggle,
  fetchNotificationPreferences,
} from "@/lib/notifications/preferencesClient";
import { NotificationSettingsView } from "@/lib/components/notification/NotificationSettingsView";
import {
  AddressSelector,
  executeAddressSave,
  isAddressComplete,
} from "@/lib/components/address/AddressSelector";
import { AddressForm, type AddressData } from "@/lib/components/address/AddressForm";

const mockAuthState: {
  user: {
    uid: string;
    displayName: string | null;
    phoneNumber: string | null;
    photoURL: string | null;
    getIdToken: () => Promise<string>;
  } | null;
  claims: Record<string, unknown> | null;
  claimsReady: boolean;
  loading: boolean;
  logout: ReturnType<typeof vi.fn>;
} = {
  user: {
    uid: "user-1",
    displayName: "Rohan Sharma",
    phoneNumber: "+919876543210",
    photoURL: "https://lh3.googleusercontent.com/avatar.png",
    getIdToken: async () => "mock-token",
  },
  claims: {},
  claimsReady: true,
  loading: false,
  logout: vi.fn(),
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
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useCart: () => ({
    items: [],
    merchantId: null,
    merchantName: null,
    itemCount: 0,
    openCartDrawer: vi.fn(),
    queueLocationBranchSwitch: vi.fn(),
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
  usePathname: () => "/profile",
  useRouter: () => ({ push: vi.fn() }),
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
    fill,
    sizes,
    className,
  }: {
    src: string;
    alt: string;
    fill?: boolean;
    sizes?: string;
    className?: string;
  }) =>
    React.createElement("img", {
      src,
      alt,
      "data-fill": fill ? "true" : undefined,
      sizes,
      className,
    }),
}));

vi.mock("@/lib/components/cart/FloatingCartButton", () => ({
  FloatingCartButton: () => null,
}));

function makeJsonResponse(body: Record<string, unknown>, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("Batch 2 — Profile Name Sync, Address Save, Loyalty Wallet & Notification Settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = {
      uid: "user-1",
      displayName: "Rohan Sharma",
      phoneNumber: "+919876543210",
      photoURL: "https://lh3.googleusercontent.com/avatar.png",
      getIdToken: async () => "mock-token",
    };
    mockAuthState.claims = {};
    mockAuthState.loading = false;
  });

  describe("Profile name validation, anti-spam, smart greeting, dual-store sync & Razorpay prefill", () => {
    it("enforces readable 40-char limit, rejects spam/gibberish, and accepts clean multi-word names", () => {
      expect(MAX_PROFILE_NAME_LENGTH).toBe(40);
      expect(validateProfileName("")).toEqual({ ok: false, error: "Please enter your name." });
      expect(validateProfileName("    ")).toEqual({ ok: false, error: "Please enter your name." });
      expect(validateProfileName("R").ok).toBe(false);
      expect(validateProfileName("  Asha   Devi  ")).toEqual({ ok: true, value: "Asha Devi" });
      expect(validateProfileName("rishi dev")).toEqual({ ok: true, value: "rishi dev" });
      expect(validateProfileName("राम शर्मा")).toEqual({ ok: true, value: "राम शर्मा" });
      expect(validateProfileName("प्रिया")).toEqual({ ok: true, value: "प्रिया" });
      const validMax = "Aaravendra Vikram Sharmaji Devender Pate".slice(0, MAX_PROFILE_NAME_LENGTH);
      expect(validMax.length).toBe(MAX_PROFILE_NAME_LENGTH);
      expect(validateProfileName(validMax).ok).toBe(true);
      expect(validateProfileName(`${validMax} X`).ok).toBe(false);
      // Reject repeated char spam, unbroken gibberish tokens > 18 chars, and digits
      expect(validateProfileName("aaaaaaa").ok).toBe(false);
      expect(validateProfileName("rishidevjsbeueiiwikdkskwkwkwkwk").ok).toBe(false);
      expect(validateProfileName("User 12345").ok).toBe(false);
      expect(validateProfileName("One Two Three Four Five Six").ok).toBe(false);
    });

    it("formats smart Title-Case greetings cleanly for short 2-word and multi-word names", () => {
      expect(formatGreetingName("rishi dev", "+919876543210")).toBe("Rishi Dev");
      expect(formatGreetingName("rishi", "+919876543210")).toBe("Rishi");
      expect(formatGreetingName("rishidev", "+919876543210")).toBe("Rishidev");
      expect(formatGreetingName("abhishek", "+919876543210")).toBe("Abhishek");
      expect(formatGreetingName("abhishek choudhary", "+919876543210")).toBe("Abhishek");
      expect(formatGreetingName("md danish", "+919876543210")).toBe("Md Danish");
      expect(formatGreetingName(null, "+919876543210")).toBe("there");
      expect(formatGreetingName(null, null)).toBeNull();
    });

    it("partitions notifications cleanly by age, chunks batches <= 400, and tracks smart back history without loops", () => {
      const now = Date.UTC(2026, 5, 20, 12, 0, 0);
      const dayMs = 86_400_000;
      const items = [
        { id: "fresh", createdAt: new Date(now - 2 * dayMs) },
        { id: "week-old", createdAt: new Date(now - 10 * dayMs) },
        { id: "month-old", createdAt: new Date(now - 35 * dayMs) },
      ];
      expect(partitionNotificationsByAge(items, 7, now).toDelete.map((i) => i.id)).toEqual([
        "week-old",
        "month-old",
      ]);
      expect(partitionNotificationsByAge(items, 30, now).toDelete.map((i) => i.id)).toEqual([
        "month-old",
      ]);
      expect(partitionNotificationsByAge(items, null, now).toDelete).toHaveLength(3);
      expect(chunkItems(Array.from({ length: 450 }, (_, i) => i), 400).map((c) => c.length)).toEqual([
        400,
        50,
      ]);

      const store = new Map<string, string>();
      const memStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      };
      expect(readAutoCleanupEnabled(memStorage)).toBe(false);
      writeAutoCleanupEnabled(true, memStorage);
      expect(readAutoCleanupEnabled(memStorage)).toBe(true);

      recordRouteVisit("/", memStorage);
      recordRouteVisit("/login", memStorage); // ignored
      recordRouteVisit("/orders", memStorage);
      expect(resolveSmartBackTarget("/orders", "/profile", memStorage)).toBe("/");
      expect(popSmartBackTarget("/orders", "/profile", memStorage)).toBe("/");

      recordRouteVisit("/profile", memStorage);
      recordRouteVisit("/orders", memStorage);
      expect(popSmartBackTarget("/orders", "/", memStorage)).toBe("/profile");
      expect(popSmartBackTarget("/profile", "/", memStorage)).toBe("/");
    });

    it("persists to Firestore first, then updates Auth displayName and refreshes ID token", async () => {
      const order: string[] = [];
      const res = await syncProfileName({
        rawName: "  Ananya  Roy ",
        persistFirestoreName: async (name) => {
          order.push(`firestore:${name}`);
        },
        updateAuthDisplayName: async (name) => {
          order.push(`auth:${name}`);
        },
        refreshIdToken: async () => {
          order.push("token-refresh");
        },
      });

      expect(res).toEqual({ status: "synced", savedName: "Ananya Roy" });
      expect(order).toEqual(["firestore:Ananya Roy", "auth:Ananya Roy", "token-refresh"]);
    });

    it("does NOT update Firebase Auth when Firestore write fails", async () => {
      const updateAuth = vi.fn();
      const res = await syncProfileName({
        rawName: "Rohan",
        persistFirestoreName: async () => {
          throw new Error("Permission denied");
        },
        updateAuthDisplayName: updateAuth,
      });

      expect(res).toEqual({ status: "firestore_failed", error: "Permission denied" });
      expect(updateAuth).not.toHaveBeenCalled();
    });

    it("preserves saved Firestore name on Auth partial failure and succeeds on retry", async () => {
      let attempt = 0;
      const updateAuth = vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("Auth network timeout");
      });
      const persistFirestore = vi.fn(async () => {});

      const first = await syncProfileName({
        rawName: "Kabir Singh",
        persistFirestoreName: persistFirestore,
        updateAuthDisplayName: updateAuth,
      });
      expect(first).toEqual({
        status: "partial_auth_failed",
        savedName: "Kabir Singh",
        error: "Auth network timeout",
      });

      const retry = await syncProfileName({
        rawName: first.status === "partial_auth_failed" ? first.savedName : "",
        persistFirestoreName: persistFirestore,
        updateAuthDisplayName: updateAuth,
      });
      expect(retry).toEqual({ status: "synced", savedName: "Kabir Singh" });
      expect(updateAuth).toHaveBeenCalledTimes(2);
    });

    it("performs best-effort background Auth reconciliation without throwing", async () => {
      const updateAuth = vi.fn(async () => {});
      const refreshToken = vi.fn(async () => {});

      expect(
        await reconcileAuthDisplayName({
          firestoreName: "Meera",
          authDisplayName: null,
          updateAuthDisplayName: updateAuth,
          refreshIdToken: refreshToken,
        })
      ).toBe("reconciled");
      expect(updateAuth).toHaveBeenCalledWith("Meera");
      expect(refreshToken).toHaveBeenCalledTimes(1);

      expect(
        await reconcileAuthDisplayName({
          firestoreName: "Meera",
          authDisplayName: "Meera",
          updateAuthDisplayName: updateAuth,
        })
      ).toBe("skipped");

      expect(
        await reconcileAuthDisplayName({
          firestoreName: "Meera",
          authDisplayName: "Old Name",
          updateAuthDisplayName: async () => {
            throw new Error("offline");
          },
        })
      ).toBe("failed");
    });

    it("resolves Razorpay prefill name as order.customerName -> user.displayName -> Customer", () => {
      expect(
        resolveRazorpayPrefillName({
          orderCustomerName: "Order Snapshot Name",
          authDisplayName: "Auth Name",
        })
      ).toBe("Order Snapshot Name");

      expect(
        resolveRazorpayPrefillName({
          orderCustomerName: "   ",
          authDisplayName: "Auth Name",
        })
      ).toBe("Auth Name");

      expect(
        resolveRazorpayPrefillName({
          orderCustomerName: null,
          authDisplayName: null,
        })
      ).toBe("Customer");
    });

    it("derives canonical staff roles and fails closed on stale claims.role", () => {
      expect(getActiveStaffRoles({})).toEqual([]);
      expect(getActiveStaffRoles({ role: "super_admin" })).toEqual([]);
      expect(
        getActiveStaffRoles({ hotel_admin: true, rider: true, support_agent: true })
      ).toEqual(["support_agent", "hotel_admin", "rider"]);
    });
  });

  describe("Shared AddressSelector / AddressForm & Checkout callback persistence contract", () => {
    const validAddress: AddressData = {
      flat: "12B",
      street: "Station Road",
      city: "Begusarai",
      pincode: "851101",
      landmark: "Near Clock Tower",
    };

    const emptyAddress: AddressData = {
      flat: "",
      street: "",
      city: "",
      pincode: "",
      landmark: "",
    };

    it("closes edit mode only when async save resolves, and keeps form open on failure", async () => {
      const okOutcome = await executeAddressSave(validAddress, async () => {});
      expect(okOutcome).toEqual({ ok: true, editing: false, error: null });

      const failOutcome = await executeAddressSave(validAddress, async () => {
        throw new Error("Firestore unavailable");
      });
      expect(failOutcome).toEqual({
        ok: false,
        editing: true,
        error: "Firestore unavailable",
      });
    });

    it("preserves persisted state and prevents unsaved data on checkout/profile failure or !user", async () => {
      let persistedState: AddressData = emptyAddress;
      const setAddress = vi.fn((next: AddressData) => {
        persistedState = next;
      });

      const makeCheckoutHandler = (
        user: { uid: string } | null,
        persistFn: (addr: AddressData) => Promise<void>
      ) => {
        return async (newAddr: AddressData) => {
          if (!user) {
            throw new Error("Please login to save your address.");
          }
          await persistFn(newAddr);
          setAddress(newAddr);
        };
      };

      // !user failure path
      const unauthOutcome = await executeAddressSave(
        validAddress,
        makeCheckoutHandler(null, async () => {})
      );
      expect(unauthOutcome.ok).toBe(false);
      expect(unauthOutcome.editing).toBe(true);
      expect(setAddress).not.toHaveBeenCalled();
      expect(persistedState).toEqual(emptyAddress);

      // Firestore rejection path
      const dbFailOutcome = await executeAddressSave(
        validAddress,
        makeCheckoutHandler({ uid: "u1" }, async () => {
          throw new Error("Network failure");
        })
      );
      expect(dbFailOutcome).toEqual({
        ok: false,
        editing: true,
        error: "Network failure",
      });
      expect(setAddress).not.toHaveBeenCalled();
      expect(persistedState).toEqual(emptyAddress);

      // Success path
      const successOutcome = await executeAddressSave(
        validAddress,
        makeCheckoutHandler({ uid: "u1" }, async () => {})
      );
      expect(successOutcome).toEqual({ ok: true, editing: false, error: null });
      expect(setAddress).toHaveBeenCalledWith(validAddress);
      expect(persistedState).toEqual(validAddress);
    });

    it("renders accessible AddressForm and hides Cancel when address is incomplete", () => {
      expect(isAddressComplete(emptyAddress)).toBe(false);
      expect(isAddressComplete(validAddress)).toBe(true);

      const incompleteHtml = renderToStaticMarkup(
        React.createElement(AddressSelector, {
          defaultAddress: emptyAddress,
          onChange: vi.fn(),
        })
      );
      expect(incompleteHtml).toContain('for="address-flat"');
      expect(incompleteHtml).toContain('for="address-street"');
      expect(incompleteHtml).toContain('for="address-city"');
      expect(incompleteHtml).toContain('for="address-pincode"');
      expect(incompleteHtml).toContain('for="address-landmark"');
      expect(incompleteHtml).not.toContain("outline-none");
      expect(incompleteHtml).not.toContain(">Cancel<");
      expect(incompleteHtml).toContain("min-h-[44px]");

      const errorFormHtml = renderToStaticMarkup(
        React.createElement(AddressForm, {
          initial: validAddress,
          onSave: vi.fn(),
          onCancel: vi.fn(),
          error: "Could not save address",
        })
      );
      expect(errorFormHtml).toContain('role="alert"');
      expect(errorFormHtml).toContain("Could not save address");
      expect(errorFormHtml).toContain(">Cancel<");
    });
  });

  describe("LoyaltyWalletCard — API fetch states, retry & read-only markup", () => {
    it("handles populated, zero-points, 403, and retry flows via /api/v1/promotions/loyalty", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(makeJsonResponse({ error: "Forbidden: User is banned" }, 403))
        .mockResolvedValueOnce(
          makeJsonResponse({ userId: "u1", pointsBalance: 0, lifetimePoints: 0 }, 200)
        )
        .mockResolvedValueOnce(
          makeJsonResponse({ userId: "u1", pointsBalance: 240, lifetimePoints: 640 }, 200)
        );

      const forbidden = await fetchLoyaltyWallet({
        getIdToken: async () => "tok",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(forbidden.ok).toBe(false);
      if (!forbidden.ok) expect(forbidden.httpStatus).toBe(403);

      const zero = await fetchLoyaltyWallet({
        getIdToken: async () => "tok",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(zero).toEqual({ ok: true, data: { pointsBalance: 0, lifetimePoints: 0 } });

      const populated = await fetchLoyaltyWallet({
        getIdToken: async () => "tok",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(populated).toEqual({
        ok: true,
        data: { pointsBalance: 240, lifetimePoints: 640 },
      });
    });

    it("D3: aborts cleanly on timeout and external unmount abort", async () => {
      const hangingFetch = vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          });
        });
      });

      const timedOut = await fetchLoyaltyWallet({
        getIdToken: async () => "tok",
        fetchImpl: hangingFetch as unknown as typeof fetch,
        timeoutMs: 15,
      });
      expect(timedOut.ok).toBe(false);
      if (!timedOut.ok) {
        expect(timedOut.message).toContain("timed out");
      }

      const externalController = new AbortController();
      const abortPromise = fetchLoyaltyWallet({
        getIdToken: async () => "tok",
        fetchImpl: hangingFetch as unknown as typeof fetch,
        signal: externalController.signal,
        timeoutMs: 5_000,
      });
      externalController.abort();
      const aborted = await abortPromise;
      expect(aborted.ok).toBe(false);
    });

    it("renders loading, error+Retry, zero-points, and populated read-only states", () => {
      const loadingHtml = renderToStaticMarkup(
        React.createElement(LoyaltyWalletCardView, { state: { status: "loading" } })
      );
      expect(loadingHtml).toContain('aria-busy="true"');
      expect(loadingHtml).toContain("skeleton");

      const errorHtml = renderToStaticMarkup(
        React.createElement(LoyaltyWalletCardView, {
          state: { status: "error", message: "Loyalty wallet unavailable", httpStatus: 500 },
          onRetry: vi.fn(),
        })
      );
      expect(errorHtml).toContain('role="alert"');
      expect(errorHtml).toContain("Loyalty wallet unavailable");
      expect(errorHtml).toContain(">Retry<");
      expect(errorHtml).toContain("min-h-[44px]");

      const zeroHtml = renderToStaticMarkup(
        React.createElement(LoyaltyWalletCardView, {
          state: { status: "ready", data: { pointsBalance: 0, lifetimePoints: 0 } },
        })
      );
      expect(zeroHtml).toContain("0 pts");
      expect(zeroHtml).toContain("No points yet");
      expect(zeroHtml).not.toContain("Redeem");

      const populatedHtml = renderToStaticMarkup(
        React.createElement(LoyaltyWalletCardView, {
          state: { status: "ready", data: { pointsBalance: 450, lifetimePoints: 1200 } },
        })
      );
      expect(populatedHtml).toContain("450");
      expect(populatedHtml).toContain("1,200");
      expect(populatedHtml).toContain("Available Points");
      expect(populatedHtml).toContain("Lifetime Earned");
      expect(populatedHtml).not.toContain("Redeem");
    });
  });

  describe("Notification Settings — API fetch, optimistic update/rollback & accessibility", () => {
    it("supports fetch error -> retry -> optimistic toggle confirm and failure rollback", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(makeJsonResponse({ error: "Server error" }, 500))
        .mockResolvedValueOnce(
          makeJsonResponse({ userId: "u1", preferences: DEFAULT_NOTIFICATION_PREFERENCES }, 200)
        )
        .mockResolvedValueOnce(
          makeJsonResponse(
            {
              success: true,
              userId: "u1",
              preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, marketingOptIn: true },
            },
            200
          )
        )
        .mockResolvedValueOnce(makeJsonResponse({ error: "Forbidden: User is banned" }, 403));

      const failedLoad = await fetchNotificationPreferences({
        getIdToken: async () => "tok",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(failedLoad.ok).toBe(false);

      const retriedLoad = await fetchNotificationPreferences({
        getIdToken: async () => "tok",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(retriedLoad).toEqual({ ok: true, preferences: DEFAULT_NOTIFICATION_PREFERENCES });

      const optimisticSnapshots: unknown[] = [];
      const saved = await applyOptimisticPreferenceToggle({
        current: DEFAULT_NOTIFICATION_PREFERENCES,
        key: "marketingOptIn",
        getIdToken: async () => "tok",
        fetchImpl: fetchMock as unknown as typeof fetch,
        onOptimistic: (next) => optimisticSnapshots.push(next),
      });
      expect(optimisticSnapshots[0]).toEqual({
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        marketingOptIn: true,
      });
      expect(saved).toEqual({
        ok: true,
        preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, marketingOptIn: true },
      });

      const rolledBack = await applyOptimisticPreferenceToggle({
        current: saved.preferences,
        key: "whatsappEnabled",
        getIdToken: async () => "tok",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(rolledBack.ok).toBe(false);
      expect(rolledBack.preferences).toEqual(saved.preferences);
    });

    it("renders loading skeleton, error+Retry, and accessible 4-switch layout", () => {
      const loadingHtml = renderToStaticMarkup(
        React.createElement(NotificationSettingsView, { state: { status: "loading" } })
      );
      expect(loadingHtml).toContain('aria-busy="true"');

      const errorHtml = renderToStaticMarkup(
        React.createElement(NotificationSettingsView, {
          state: { status: "error", message: "Network failure" },
          onRetry: vi.fn(),
        })
      );
      expect(errorHtml).toContain('role="alert"');
      expect(errorHtml).toContain(">Retry<");

      const readyHtml = renderToStaticMarkup(
        React.createElement(NotificationSettingsView, {
          state: {
            status: "ready",
            preferences: DEFAULT_NOTIFICATION_PREFERENCES,
            savingKey: null,
          },
        })
      );
      expect(readyHtml).toContain("WhatsApp Updates");
      expect(readyHtml).toContain("SMS Alerts");
      expect(readyHtml).toContain("Push Notifications");
      expect(readyHtml).toContain("Offers &amp; Promotions");
      expect(readyHtml).not.toContain("Order Updates");
      expect(readyHtml).toContain('role="switch"');
      expect(readyHtml).toContain('aria-labelledby="notif-pref-label-whatsappEnabled"');
      expect(readyHtml).toContain("min-w-[44px] min-h-[44px]");
    });
  });

  describe("Page-level Batch 2 accessibility & role visibility markup", () => {
    it("renders ProfilePage with id=main-content, bounded avatar, Your Name editor, and real role links only for staff", async () => {
      const { default: ProfilePage } = await import("@/app/profile/page");

      // Customer with stale claims.role sees no dashboard shortcuts
      mockAuthState.claims = { role: "super_admin" };
      const customerHtml = renderToStaticMarkup(React.createElement(ProfilePage));
      expect(customerHtml).toContain('id="main-content"');
      expect(customerHtml).toContain("relative overflow-hidden w-20 h-20");
      expect(customerHtml).toContain('sizes="80px"');
      expect(customerHtml).toContain('aria-label="Choose avatar"');
      expect(customerHtml).toContain('aria-label="Edit name"');
      expect(customerHtml).not.toContain('href="/admin"');
      expect(customerHtml).not.toContain('href="/kitchen"');

      // Multi-role staff sees canonical badges, scope labels & authorized dashboard links
      mockAuthState.claims = { hotel_admin: true, rider: true };
      const staffHtml = renderToStaticMarkup(React.createElement(ProfilePage));
      expect(staffHtml).toContain("Hotel Admin");
      expect(staffHtml).toContain("Delivery Rider");
      expect(staffHtml).toContain('href="/hotel"');
      expect(staffHtml).toContain('href="/kitchen"');
      expect(staffHtml).toContain('href="/driver"');
      expect(staffHtml).toContain("Assigned branch");
      expect(staffHtml).toContain("Your deliveries");
      expect(staffHtml).not.toContain('href="/admin"');

      // Pure super_admin (without rider claim) gets 3 scoped dashboards and NO dead-end /driver link
      mockAuthState.claims = { super_admin: true };
      const superHtml = renderToStaticMarkup(React.createElement(ProfilePage));
      expect(superHtml).toContain('href="/admin"');
      expect(superHtml).toContain('href="/hotel"');
      expect(superHtml).toContain('href="/kitchen"');
      expect(superHtml).toContain("All branches");
      expect(superHtml).toContain("All branches (switchable)");
      expect(superHtml).not.toContain('href="/driver"');
    });

    it("F-005 & F-006: ProfilePage uses SafeFoodImage with 'G' fallback on invalid/missing photoURL and 44px Retry Sync", async () => {
      const { default: ProfilePage } = await import("@/app/profile/page");
      const fs = await import("node:fs");
      const path = await import("node:path");

      // Malformed photoURL + missing displayName/phoneNumber falls back cleanly to "G" without <img>
      mockAuthState.user = {
        uid: "user-2",
        displayName: null,
        phoneNumber: null,
        photoURL: "javascript:alert(1)",
        getIdToken: async () => "mock-token",
      };
      const fallbackHtml = renderToStaticMarkup(React.createElement(ProfilePage));
      expect(fallbackHtml).not.toContain("<img");
      expect(fallbackHtml).toContain(">G<");
      // Unnamed phone OTP user sees the inline Your Name editor open right away
      expect(fallbackHtml).toContain('id="profile-name"');
      expect(fallbackHtml).toContain(`maxLength="${MAX_PROFILE_NAME_LENGTH}"`);

      const {
        PROFILE_AVATAR_PRESETS,
        ProfileAvatarArtwork,
        getProfileAvatarImageSrc,
        isValidProfileAvatarId,
        readProfileAvatarId,
        writeProfileAvatarId,
      } = await import("@/lib/profile/profileAvatars");
      expect(PROFILE_AVATAR_PRESETS).toHaveLength(7);
      expect(isValidProfileAvatarId("boy-joy")).toBe(true);
      expect(isValidProfileAvatarId("girl-wink")).toBe(true);
      expect(isValidProfileAvatarId("unknown")).toBe(false);
      expect(getProfileAvatarImageSrc("boy-joy")).toBe("/studio/avatars/boy-joy.png");
      expect(getProfileAvatarImageSrc("initial")).toBeNull();
      const avatarMap = new Map<string, string>();
      const avatarStore = {
        getItem: (k: string) => avatarMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          avatarMap.set(k, v);
        },
      };
      expect(readProfileAvatarId("u-av", avatarStore)).toBe("initial");
      writeProfileAvatarId("u-av", "boy-joy", avatarStore);
      expect(readProfileAvatarId("u-av", avatarStore)).toBe("boy-joy");
      const avatarImg = renderToStaticMarkup(
        React.createElement(ProfileAvatarArtwork, { avatarId: "boy-joy", initial: "R" })
      );
      expect(avatarImg).toContain('src="/studio/avatars/boy-joy.png"');

      const profileSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/profile/page.tsx"),
        "utf8"
      );
      expect(profileSrc).toContain("SafeFoodImage");
      expect(profileSrc).toContain('fallbackVariant="avatar"');
      expect(profileSrc).toContain("fallbackLabel={avatarInitial}");
      expect(profileSrc).not.toContain("min-h-[36px]");
      expect(profileSrc).toMatch(/Retry Sync/);
      expect(profileSrc).toContain('style={{ background: "var(--primary-fill)" }}');
    });

    it("renders NotificationSettingsPage with id=main-content and accessible back link", async () => {
      const { default: NotificationSettingsPage } = await import(
        "@/app/settings/notifications/page"
      );
      const html = renderToStaticMarkup(React.createElement(NotificationSettingsPage));
      expect(html).toContain('id="main-content"');
      expect(html).toContain('aria-label="Back to profile"');
      expect(html).toContain("min-w-[44px] min-h-[44px]");
    });

    it(
      "renders clean video_1.mp4 homepage with top Bell notification link and zero Food Preferences or clutter cards",
      async () => {
        const { default: HomePage } = await import("@/app/page");
        const html = renderToStaticMarkup(React.createElement(HomePage));
        expect(html).toContain('href="/notifications"');
        expect(html).not.toContain("Food Preferences");
      },
      15000
    );

    it("preserves sibling addresses and renders multi-address AddressSelector on Profile without breaking legacy mode", async () => {
      const { upsertSavedAddress } = await import("@/lib/address/addressHelpers");
      const first = upsertSavedAddress(
        [],
        { label: "Home", flat: "12A", street: "Station Road", city: "Begusarai", pincode: "851101" },
        { generateId: () => "addr-home" }
      );
      expect(first.ok).toBe(true);
      if (!first.ok) return;

      const second = upsertSavedAddress(
        first.addresses,
        { label: "Work", flat: "402", street: "Boring Road", city: "Patna", pincode: "800001" },
        { generateId: () => "addr-work" }
      );
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.addresses).toHaveLength(2);
      expect(second.addresses[0].id).toBe("addr-home");
      expect(second.addresses[0].isDefault).toBe(true);

      const multiHtml = renderToStaticMarkup(
        React.createElement(AddressSelector, {
          addresses: second.addresses,
          selectedAddressId: "addr-home",
          onSelect: vi.fn(),
          onSaveAddress: vi.fn(),
          onDeleteAddress: vi.fn(),
          onSetDefault: vi.fn(),
        })
      );
      expect(multiHtml).toContain("Delivery Addresses (2/10)");
      expect(multiHtml).toContain("Station Road");
      expect(multiHtml).toContain("Boring Road");
    });
  });
});
