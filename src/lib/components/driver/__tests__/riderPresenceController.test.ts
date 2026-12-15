import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  RiderPresenceController,
  computeControllerPresenceState,
  resolveEffectiveHasActiveDeliveries,
  type ServerPresenceSnapshot,
} from "../riderPresenceController";
import { DEFAULT_DISPATCH_GLOBAL_CONFIG, type RiderSelfPresenceDTO } from "@/lib/dispatch/presence";

function makePresenceDto(overrides: Partial<RiderSelfPresenceDTO> = {}): RiderSelfPresenceDTO {
  return {
    riderUid: "rider-1",
    primaryMerchantId: "demo-merchant-1",
    dispatchGroupId: null,
    availabilityStatus: "ONLINE",
    presenceState: "ONLINE",
    lastHeartbeatAt: "2026-12-15T12:00:00.000Z",
    lastOnlineAt: "2026-12-15T12:00:00.000Z",
    lastOfflineAt: null,
    hasActiveDeliveries: false,
    updatedAt: "2026-12-15T12:00:00.000Z",
    ...overrides,
  };
}

function makeJsonResponse(body: Record<string, unknown>, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("RiderPresenceController — Race Conditions & Active Delivery Preservation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("1. Heartbeat in-flight -> Go Offline -> old heartbeat resolves without reverting OFFLINE to ONLINE", async () => {
    const hbDeferred = createDeferred<Response>();
    let hbSignal: AbortSignal | undefined;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/driver/presence" && init?.method === "GET") {
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({ availabilityStatus: "ONLINE" }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      if (url === "/api/v1/driver/heartbeat") {
        hbSignal = init?.signal ?? undefined;
        // Verify client sends empty body without recovering bypass
        expect(init?.body).toBe(JSON.stringify({}));
        return hbDeferred.promise;
      }
      if (url === "/api/v1/driver/presence" && init?.method === "POST") {
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({
            availabilityStatus: "OFFLINE",
            presenceState: "OFFLINE",
            lastOfflineAt: "2026-12-15T12:00:05.000Z",
          }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const controller = new RiderPresenceController({
      getIdToken: async () => "token",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await controller.fetchPresence(true);
    expect(controller.getState().serverState?.availabilityStatus).toBe("ONLINE");

    const inFlightHb = controller.sendHeartbeat();
    await Promise.resolve();

    const toggleResult = await controller.togglePresence();
    expect(toggleResult).toEqual({ ok: true, status: "OFFLINE" });
    expect(hbSignal?.aborted).toBe(true);
    expect(controller.getState().serverState?.availabilityStatus).toBe("OFFLINE");

    // Old heartbeat resolves late with stale ONLINE payload
    hbDeferred.resolve(
      makeJsonResponse({
        success: true,
        deduplicated: false,
        presence: makePresenceDto({
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: "2026-12-15T12:00:04.000Z",
        }),
        config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
      })
    );
    await inFlightHb;

    expect(controller.getState().serverState?.availabilityStatus).toBe("OFFLINE");
    expect(controller.hasActiveRetryTimer()).toBe(false);
    controller.dispose();
  });

  it("2. Heartbeat in-flight -> Go Offline -> old heartbeat rejects without scheduling retry timer", async () => {
    const hbDeferred = createDeferred<Response>();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/driver/presence" && init?.method === "GET") {
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({ availabilityStatus: "ONLINE" }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      if (url === "/api/v1/driver/heartbeat") {
        return hbDeferred.promise;
      }
      if (url === "/api/v1/driver/presence" && init?.method === "POST") {
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({
            availabilityStatus: "OFFLINE",
            presenceState: "OFFLINE",
          }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const controller = new RiderPresenceController({
      getIdToken: async () => "token",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await controller.fetchPresence(true);
    const inFlightHb = controller.sendHeartbeat();
    await Promise.resolve();

    await controller.togglePresence();
    expect(controller.getState().serverState?.availabilityStatus).toBe("OFFLINE");

    hbDeferred.reject(new Error("Network error"));
    await inFlightHb;

    expect(controller.getState().serverState?.availabilityStatus).toBe("OFFLINE");
    expect(controller.getState().isReconnecting).toBe(false);
    expect(controller.getState().errorMessage).toBeNull();
    expect(controller.hasActiveRetryTimer()).toBe(false);
    controller.dispose();
  });

  it("3 & 4. Component unmount -> in-flight heartbeat rejects and creates zero retry timers", async () => {
    const hbDeferred = createDeferred<Response>();
    const onStateChange = vi.fn();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/driver/presence" && init?.method === "GET") {
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({ availabilityStatus: "ONLINE" }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      if (url === "/api/v1/driver/heartbeat") {
        return hbDeferred.promise;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const controller = new RiderPresenceController({
      getIdToken: async () => "token",
      fetchImpl: fetchMock as unknown as typeof fetch,
      onStateChange,
    });

    await controller.fetchPresence(true);
    const callsBeforeUnmount = onStateChange.mock.calls.length;

    const inFlightHb = controller.sendHeartbeat();
    await Promise.resolve();

    // Unmount while heartbeat is in flight
    controller.dispose();

    // Rejection arrives after unmount
    hbDeferred.reject(new Error("Connection reset"));
    await inFlightHb;

    expect(onStateChange.mock.calls.length).toBe(callsBeforeUnmount);
    expect(controller.hasActiveRetryTimer()).toBe(false);

    // Advance timers well past retry backoff — confirm no extra heartbeat calls occur
    await vi.advanceTimersByTimeAsync(60_000);
    const heartbeatCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url) === "/api/v1/driver/heartbeat"
    );
    expect(heartbeatCalls).toHaveLength(1);
  });

  it("5. New online generation (Online -> Offline -> Online) ignores stale old-generation heartbeat", async () => {
    const oldHbDeferred = createDeferred<Response>();
    let postCallCount = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/driver/presence" && init?.method === "GET") {
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({
            availabilityStatus: "ONLINE",
            lastHeartbeatAt: "2026-12-15T12:00:00.000Z",
          }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      if (url === "/api/v1/driver/heartbeat") {
        return oldHbDeferred.promise;
      }
      if (url === "/api/v1/driver/presence" && init?.method === "POST") {
        postCallCount += 1;
        if (postCallCount === 1) {
          return makeJsonResponse({
            success: true,
            presence: makePresenceDto({
              availabilityStatus: "OFFLINE",
              presenceState: "OFFLINE",
              lastOfflineAt: "2026-12-15T12:00:10.000Z",
            }),
            config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
          });
        }
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({
            availabilityStatus: "ONLINE",
            presenceState: "ONLINE",
            lastHeartbeatAt: "2026-12-15T12:01:00.000Z",
            lastOnlineAt: "2026-12-15T12:01:00.000Z",
          }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const controller = new RiderPresenceController({
      getIdToken: async () => "token",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await controller.fetchPresence(true);
    const oldHb = controller.sendHeartbeat();
    await Promise.resolve();

    // Go Offline then back Online (new generation)
    await controller.togglePresence();
    await controller.togglePresence();

    const newGenHeartbeatMs = Date.parse("2026-12-15T12:01:00.000Z");
    expect(controller.getState().serverState?.availabilityStatus).toBe("ONLINE");
    expect(controller.getState().serverState?.lastHeartbeatAtMs).toBe(newGenHeartbeatMs);

    // Stale old-generation heartbeat finally resolves with older timestamp
    oldHbDeferred.resolve(
      makeJsonResponse({
        success: true,
        deduplicated: false,
        presence: makePresenceDto({
          availabilityStatus: "ONLINE",
          lastHeartbeatAt: "2026-12-15T11:59:59.000Z",
        }),
        config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
      })
    );
    await oldHb;

    // Newer generation timestamp must remain intact
    expect(controller.getState().serverState?.lastHeartbeatAtMs).toBe(newGenHeartbeatMs);
    controller.dispose();
  });

  it("Fix 4: preserves server-confirmed hasActiveDeliveries across initial load, >12h orders, no orders, and offline refresh", async () => {
    const nowMs = Date.parse("2026-12-15T12:00:00.000Z");

    const baseOfflineSnapshot: ServerPresenceSnapshot = {
      availabilityStatus: "OFFLINE",
      lastHeartbeatAtMs: nowMs - 10_000,
      lastOnlineAtMs: nowMs - 60_000,
      lastOfflineAtMs: nowMs - 5_000,
      hasActiveDeliveries: true,
      activeOrderCount: 1,
      effectiveMaxActiveOrders: 3,
      config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
    };

    // Case A: Server says active deliveries while client subscription is still loading/empty
    expect(
      resolveEffectiveHasActiveDeliveries({
        serverHasActiveDeliveries: true,
        clientHasActiveDeliveries: false,
        clientDeliveriesLoaded: false,
      })
    ).toBe(true);
    expect(
      computeControllerPresenceState({
        serverState: baseOfflineSnapshot,
        nowMs,
        clientHasActiveDeliveries: false,
        clientDeliveriesLoaded: false,
        isReconnecting: false,
      })
    ).toBe("OFFLINE_WITH_ACTIVE_ORDERS");

    // Case B: Active delivery older than 12-hour client subscription window (client loaded & empty)
    expect(
      computeControllerPresenceState({
        serverState: baseOfflineSnapshot,
        nowMs,
        clientHasActiveDeliveries: false,
        clientDeliveriesLoaded: true,
        isReconnecting: false,
      })
    ).toBe("OFFLINE_WITH_ACTIVE_ORDERS");

    // Case C: No active deliveries on server or client
    expect(
      computeControllerPresenceState({
        serverState: { ...baseOfflineSnapshot, hasActiveDeliveries: false },
        nowMs,
        clientHasActiveDeliveries: false,
        clientDeliveriesLoaded: true,
        isReconnecting: false,
      })
    ).toBe("OFFLINE");

    // Case D: Server state refresh after going offline preserves server hasActiveDeliveries, then clears when server confirms completion
    let getCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/driver/presence" && init?.method === "GET") {
        getCount += 1;
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({
            availabilityStatus: getCount === 1 ? "ONLINE" : "OFFLINE",
            presenceState: getCount === 1 ? "ONLINE" : "OFFLINE",
            hasActiveDeliveries: getCount === 1,
          }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      if (url === "/api/v1/driver/presence" && init?.method === "POST") {
        return makeJsonResponse({
          success: true,
          presence: makePresenceDto({
            availabilityStatus: "OFFLINE",
            presenceState: "OFFLINE_WITH_ACTIVE_ORDERS",
            hasActiveDeliveries: true,
          }),
          config: DEFAULT_DISPATCH_GLOBAL_CONFIG,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const controller = new RiderPresenceController({
      getIdToken: async () => "token",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await controller.fetchPresence(true);
    await controller.togglePresence();
    expect(controller.getState().serverState?.availabilityStatus).toBe("OFFLINE");
    expect(controller.getState().serverState?.hasActiveDeliveries).toBe(true);

    // Server refresh after active delivery completes updates hasActiveDeliveries to false
    await controller.fetchPresence(false);
    expect(controller.getState().serverState?.hasActiveDeliveries).toBe(false);
    expect(
      computeControllerPresenceState({
        serverState: controller.getState().serverState!,
        nowMs,
        clientHasActiveDeliveries: false,
        clientDeliveriesLoaded: true,
        isReconnecting: false,
      })
    ).toBe("OFFLINE");
    controller.dispose();
  });
});
