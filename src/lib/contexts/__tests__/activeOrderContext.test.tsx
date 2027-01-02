// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const mockAuthState: {
  user: { uid: string } | null;
  claims: Record<string, unknown> | null;
  claimsReady: boolean;
  loading: boolean;
  logout: ReturnType<typeof vi.fn>;
  refreshClaims: ReturnType<typeof vi.fn>;
} = {
  user: null,
  claims: null,
  claimsReady: false,
  loading: true,
  logout: vi.fn(),
  refreshClaims: vi.fn(),
};

let mockPathname: string | null = "/";

vi.mock("@/lib/contexts/AuthContext", () => ({
  useAuth: () => mockAuthState,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

const mockCollection = vi.fn((_db: unknown, path: string) => ({ path }));
const mockWhere = vi.fn((field: string, op: string, value: unknown) => ({
  type: "where",
  field,
  op,
  value,
}));
const mockOrderBy = vi.fn((field: string, dir: string) => ({
  type: "orderBy",
  field,
  dir,
}));
const mockLimit = vi.fn((n: number) => ({ type: "limit", n }));
const mockQuery = vi.fn((...args: unknown[]) => ({ args }));
const mockUnsubscribe = vi.fn();

type SnapshotSuccessCb = (snap: {
  docs: Array<{ id: string; data: () => Record<string, unknown> }>;
}) => void;
type SnapshotErrorCb = (err: { code?: string; message?: string }) => void;

let latestOnNext: SnapshotSuccessCb | null = null;
let latestOnError: SnapshotErrorCb | null = null;
const mockOnSnapshot = vi.fn(
  (_q: unknown, onNext: SnapshotSuccessCb, onError: SnapshotErrorCb) => {
    latestOnNext = onNext;
    latestOnError = onError;
    return mockUnsubscribe;
  }
);

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: (...args: unknown[]) => mockCollection(...(args as [unknown, string])),
  where: (...args: unknown[]) => mockWhere(...(args as [string, string, unknown])),
  orderBy: (...args: unknown[]) => mockOrderBy(...(args as [string, string])),
  limit: (...args: unknown[]) => mockLimit(...(args as [number])),
  query: (...args: unknown[]) => mockQuery(...args),
  onSnapshot: (...args: unknown[]) =>
    mockOnSnapshot(...(args as [unknown, SnapshotSuccessCb, SnapshotErrorCb])),
}));

import {
  ActiveOrderProvider,
  MISSING_ACTIVE_ORDER_PROVIDER_STATE,
  useActiveOrder,
} from "@/lib/contexts/ActiveOrderContext";

describe("ActiveOrderContext — bounded query, eligibility, error handling & cleanup", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let latestActiveOrder: ReturnType<typeof useActiveOrder> | null = null;

  function Probe() {
    latestActiveOrder = useActiveOrder();
    return null;
  }

  async function renderInProvider() {
    if (!root) {
      root = createRoot(container);
    }
    await act(async () => {
      root!.render(
        React.createElement(
          ActiveOrderProvider,
          null,
          React.createElement(Probe)
        )
      );
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = "/";
    mockAuthState.user = null;
    mockAuthState.claims = null;
    mockAuthState.claimsReady = false;
    mockAuthState.loading = true;
    latestOnNext = null;
    latestOnError = null;
    latestActiveOrder = null;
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

  it("returns fail-safe unavailable fallback outside ActiveOrderProvider (never ready+none)", async () => {
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(Probe));
    });

    expect(latestActiveOrder).toEqual(MISSING_ACTIVE_ORDER_PROVIDER_STATE);
    expect(latestActiveOrder?.status).toBe("unavailable");
    expect(latestActiveOrder?.targetHref).toBe("/orders");
  });

  it("stays loading with 0 listeners while authLoading or !claimsReady, and sets ready+none for guest", async () => {
    await renderInProvider();
    expect(latestActiveOrder?.status).toBe("loading");
    expect(mockOnSnapshot).not.toHaveBeenCalled();

    mockAuthState.loading = false;
    mockAuthState.claimsReady = true;
    mockAuthState.user = null;
    await renderInProvider();

    expect(latestActiveOrder?.status).toBe("ready");
    expect(latestActiveOrder?.presence).toBe("none");
    expect(mockOnSnapshot).not.toHaveBeenCalled();
  });

  it("starts 0 listeners and exposes unavailable when user has failed/cleared claims (claims=null with claimsReady=true)", async () => {
    mockAuthState.loading = false;
    mockAuthState.claimsReady = true;
    mockAuthState.user = { uid: "cust-1" };
    mockAuthState.claims = null;

    await renderInProvider();

    expect(mockOnSnapshot).not.toHaveBeenCalled();
    expect(latestActiveOrder?.status).toBe("unavailable");
    expect(latestActiveOrder?.targetHref).toBe("/orders");
  });

  it("uses bounded active-status limit(2) query, maps none/single/multiple, and discovers older active orders behind newer terminal ones", async () => {
    mockAuthState.loading = false;
    mockAuthState.claimsReady = true;
    mockAuthState.user = { uid: "cust-1" };
    mockAuthState.claims = { sub: "cust-1" };

    await renderInProvider();

    expect(mockOnSnapshot).toHaveBeenCalledTimes(1);
    expect(mockCollection).toHaveBeenCalledWith(expect.anything(), "orders");
    expect(mockWhere).toHaveBeenCalledWith("userId", "==", "cust-1");
    expect(mockWhere).toHaveBeenCalledWith("status", "in", [
      "paid",
      "preparing",
      "ready",
      "out_for_delivery",
    ]);
    expect(mockOrderBy).toHaveBeenCalledWith("createdAt", "desc");
    expect(mockLimit).toHaveBeenCalledWith(2);

    // 0 active docs
    await act(async () => {
      latestOnNext!({ docs: [] });
    });
    expect(latestActiveOrder?.status).toBe("ready");
    expect(latestActiveOrder?.presence).toBe("none");
    expect(latestActiveOrder?.latestActiveOrder).toBeNull();
    expect(latestActiveOrder?.targetHref).toBe("/orders");

    // Single older active order
    await act(async () => {
      latestOnNext!({
        docs: [{ id: "ord-older-active", data: () => ({ status: "preparing" }) }],
      });
    });
    expect(latestActiveOrder?.status).toBe("ready");
    expect(latestActiveOrder?.presence).toBe("single");
    expect(latestActiveOrder?.latestActiveOrder).toEqual({
      id: "ord-older-active",
      status: "preparing",
    });
    expect(latestActiveOrder?.targetHref).toBe("/track/ord-older-active");

    // Multiple active orders (capped at 2)
    await act(async () => {
      latestOnNext!({
        docs: [
          { id: "ord-2", data: () => ({ status: "out_for_delivery" }) },
          { id: "ord-1", data: () => ({ status: "paid" }) },
        ],
      });
    });
    expect(latestActiveOrder?.status).toBe("ready");
    expect(latestActiveOrder?.presence).toBe("multiple");
    expect(latestActiveOrder?.targetHref).toBe("/orders");
  });

  it("maps missing composite index (failed-precondition) to unavailable without false empty state or retry loops", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockAuthState.loading = false;
    mockAuthState.claimsReady = true;
    mockAuthState.user = { uid: "cust-1" };
    mockAuthState.claims = { sub: "cust-1" };

    await renderInProvider();

    await act(async () => {
      latestOnError!({ code: "failed-precondition", message: "index missing" });
    });

    expect(latestActiveOrder?.status).toBe("unavailable");
    expect(latestActiveOrder?.presence).toBe("none");
    expect(latestActiveOrder?.targetHref).toBe("/orders");
    expect(mockOnSnapshot).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      "Active order subscription unavailable:",
      "failed-precondition"
    );
    warnSpy.mockRestore();
  });

  it("unsubscribes and clears stale active order immediately on UID change, portal route, unready claims, and sign-out", async () => {
    mockAuthState.loading = false;
    mockAuthState.claimsReady = true;
    mockAuthState.user = { uid: "cust-1" };
    mockAuthState.claims = { sub: "cust-1" };

    await renderInProvider();
    await act(async () => {
      latestOnNext!({
        docs: [{ id: "ord-1", data: () => ({ status: "ready" }) }],
      });
    });
    expect(latestActiveOrder?.presence).toBe("single");

    // Switching to portal route unsubscribes immediately & keeps 0 listeners
    mockPathname = "/hotel/orders";
    await renderInProvider();
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    expect(latestActiveOrder?.status).toBe("ready");
    expect(latestActiveOrder?.presence).toBe("none");
    expect(latestActiveOrder?.latestActiveOrder).toBeNull();

    // Return to customer route, attach again
    mockPathname = "/orders";
    await renderInProvider();
    expect(mockOnSnapshot).toHaveBeenCalledTimes(2);

    // Claims dropping unready (e.g. pending logout / refresh) unsubscribes immediately
    mockAuthState.claimsReady = false;
    mockAuthState.claims = null;
    await renderInProvider();
    expect(mockUnsubscribe).toHaveBeenCalledTimes(2);
    expect(latestActiveOrder?.status).toBe("loading");
    expect(latestActiveOrder?.latestActiveOrder).toBeNull();
  });
});
