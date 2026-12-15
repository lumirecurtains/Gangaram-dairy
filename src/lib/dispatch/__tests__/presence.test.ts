import { describe, it, expect } from "vitest";
import {
  DEFAULT_DISPATCH_GLOBAL_CONFIG,
  DEFAULT_MAX_ACTIVE_ORDERS,
  computeRiderPresenceState,
  isDuplicateHeartbeat,
  isValidMaxActiveOrders,
  isValidMerchantId,
  normalizeActiveOrderIds,
  resolveDispatchPresenceConfig,
  resolveEffectiveMaxActiveOrders,
  timestampToMillis,
  validateDispatchPresenceConfig,
} from "../presence";

describe("dispatch presence state machine", () => {
  it("preserves Spark-safe approved defaults (60 / 150 / 30) and preserves valid custom configs untouched", () => {
    expect(DEFAULT_DISPATCH_GLOBAL_CONFIG).toEqual({
      heartbeatIntervalSeconds: 60,
      offlineThresholdSeconds: 150,
      staleThresholdSeconds: 30,
    });
    expect(resolveDispatchPresenceConfig(null)).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);
    expect(resolveDispatchPresenceConfig({})).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);

    // Valid custom config (e.g. Blaze plan) is preserved without silent alteration
    const blazeConfig = {
      heartbeatIntervalSeconds: 45,
      offlineThresholdSeconds: 120,
      staleThresholdSeconds: 20,
    };
    expect(validateDispatchPresenceConfig(blazeConfig)).toEqual({ valid: true });
    expect(resolveDispatchPresenceConfig(blazeConfig)).toEqual(blazeConfig);

    // Valid tight boundary: 30 < 60 and 60 + 30 = 90 < 91
    const tightValid = {
      heartbeatIntervalSeconds: 60,
      offlineThresholdSeconds: 91,
      staleThresholdSeconds: 30,
    };
    expect(validateDispatchPresenceConfig(tightValid)).toEqual({ valid: true });
    expect(resolveDispatchPresenceConfig(tightValid)).toEqual(tightValid);
  });

  it("rejects invalid presence timing relationships safely back to defaults", () => {
    // Non-positive / NaN
    expect(
      validateDispatchPresenceConfig({
        heartbeatIntervalSeconds: -5,
        offlineThresholdSeconds: 150,
        staleThresholdSeconds: 30,
      }).valid
    ).toBe(false);
    expect(
      resolveDispatchPresenceConfig({
        heartbeatIntervalSeconds: -5,
        offlineThresholdSeconds: 0,
        staleThresholdSeconds: Number.NaN,
      })
    ).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);

    // staleThresholdSeconds === heartbeatIntervalSeconds (boundary violation)
    const staleEqHeartbeat = {
      heartbeatIntervalSeconds: 60,
      offlineThresholdSeconds: 150,
      staleThresholdSeconds: 60,
    };
    expect(validateDispatchPresenceConfig(staleEqHeartbeat).valid).toBe(false);
    expect(resolveDispatchPresenceConfig(staleEqHeartbeat)).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);

    // staleThresholdSeconds > heartbeatIntervalSeconds
    const staleGtHeartbeat = {
      heartbeatIntervalSeconds: 60,
      offlineThresholdSeconds: 200,
      staleThresholdSeconds: 70,
    };
    expect(validateDispatchPresenceConfig(staleGtHeartbeat).valid).toBe(false);
    expect(resolveDispatchPresenceConfig(staleGtHeartbeat)).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);

    // heartbeatIntervalSeconds + staleThresholdSeconds === offlineThresholdSeconds (boundary violation)
    const sumEqOffline = {
      heartbeatIntervalSeconds: 60,
      offlineThresholdSeconds: 90,
      staleThresholdSeconds: 30,
    };
    expect(validateDispatchPresenceConfig(sumEqOffline).valid).toBe(false);
    expect(resolveDispatchPresenceConfig(sumEqOffline)).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);

    // heartbeatIntervalSeconds + staleThresholdSeconds > offlineThresholdSeconds
    const sumGtOffline = {
      heartbeatIntervalSeconds: 60,
      offlineThresholdSeconds: 80,
      staleThresholdSeconds: 30,
    };
    expect(validateDispatchPresenceConfig(sumGtOffline).valid).toBe(false);
    expect(resolveDispatchPresenceConfig(sumGtOffline)).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);
  });

  it("computes ONLINE, STALE, and OFFLINE across exact threshold boundaries", () => {
    const nowMs = 1_700_000_000_000;

    expect(
      computeRiderPresenceState({
        availabilityStatus: "ONLINE",
        lastHeartbeatAtMs: nowMs - 90_000,
        nowMs,
        hasActiveDeliveries: false,
      })
    ).toBe("ONLINE");

    expect(
      computeRiderPresenceState({
        availabilityStatus: "ONLINE",
        lastHeartbeatAtMs: nowMs - 91_000,
        nowMs,
        hasActiveDeliveries: false,
      })
    ).toBe("STALE");

    expect(
      computeRiderPresenceState({
        availabilityStatus: "ONLINE",
        lastHeartbeatAtMs: nowMs - 150_000,
        nowMs,
        hasActiveDeliveries: false,
      })
    ).toBe("STALE");

    expect(
      computeRiderPresenceState({
        availabilityStatus: "ONLINE",
        lastHeartbeatAtMs: nowMs - 151_000,
        nowMs,
        hasActiveDeliveries: false,
      })
    ).toBe("OFFLINE");

    expect(
      computeRiderPresenceState({
        availabilityStatus: "ONLINE",
        lastHeartbeatAtMs: nowMs - 151_000,
        nowMs,
        hasActiveDeliveries: true,
      })
    ).toBe("OFFLINE_WITH_ACTIVE_ORDERS");
  });

  it("computes RECONNECTING, OFFLINE, and OFFLINE_WITH_ACTIVE_ORDERS properly", () => {
    const nowMs = 1_700_000_000_000;

    expect(
      computeRiderPresenceState({
        availabilityStatus: "ONLINE",
        lastHeartbeatAtMs: nowMs - 20_000,
        nowMs,
        hasActiveDeliveries: false,
        isReconnecting: true,
      })
    ).toBe("RECONNECTING");

    expect(
      computeRiderPresenceState({
        availabilityStatus: "ONLINE",
        lastHeartbeatAtMs: null,
        nowMs,
        hasActiveDeliveries: false,
        isReconnecting: false,
      })
    ).toBe("STALE");

    expect(
      computeRiderPresenceState({
        availabilityStatus: "OFFLINE",
        lastHeartbeatAtMs: nowMs - 5_000,
        nowMs,
        hasActiveDeliveries: false,
      })
    ).toBe("OFFLINE");

    expect(
      computeRiderPresenceState({
        availabilityStatus: "OFFLINE",
        lastHeartbeatAtMs: nowMs - 5_000,
        nowMs,
        hasActiveDeliveries: true,
        isReconnecting: true,
      })
    ).toBe("OFFLINE_WITH_ACTIVE_ORDERS");
  });

  it("deduplicates rapid heartbeats strictly from server-authoritative lastHeartbeatAt timestamps", () => {
    const nowMs = 1_700_000_000_000;
    const cfg = DEFAULT_DISPATCH_GLOBAL_CONFIG;

    expect(isDuplicateHeartbeat(null, nowMs, cfg)).toBe(false);
    expect(isDuplicateHeartbeat(nowMs - 15_000, nowMs, cfg)).toBe(true);
    expect(isDuplicateHeartbeat(nowMs - 29_999, nowMs, cfg)).toBe(true);
    expect(isDuplicateHeartbeat(nowMs - 30_000, nowMs, cfg)).toBe(false);
    expect(isDuplicateHeartbeat(nowMs - 120_000, nowMs, cfg)).toBe(false);
  });

  it("validates merchant IDs and converts timestamps safely", () => {
    expect(isValidMerchantId("demo-merchant-1")).toBe(true);
    expect(isValidMerchantId(" demo-merchant-1 ")).toBe(false);
    expect(isValidMerchantId("")).toBe(false);
    expect(isValidMerchantId("a/b")).toBe(false);
    expect(isValidMerchantId("..")).toBe(false);

    expect(timestampToMillis({ toMillis: () => 1_700_000_000_000 })).toBe(1_700_000_000_000);
    expect(timestampToMillis({ _seconds: 1_700_000_000, _nanoseconds: 500_000_000 })).toBe(
      1_700_000_000_500
    );
    expect(timestampToMillis(null)).toBeNull();
  });

  it("resolves capacity precedence (rider > merchant > global > default 3) and deduplicates activeOrderIds", () => {
    expect(DEFAULT_MAX_ACTIVE_ORDERS).toBe(3);
    expect(isValidMaxActiveOrders(3)).toBe(true);
    expect(isValidMaxActiveOrders(0)).toBe(false);
    expect(isValidMaxActiveOrders(-2)).toBe(false);
    expect(isValidMaxActiveOrders(2.5)).toBe(false);

    expect(resolveEffectiveMaxActiveOrders({})).toBe(3);
    expect(resolveEffectiveMaxActiveOrders({ globalConfig: { maxActiveOrders: 4 } })).toBe(4);
    expect(
      resolveEffectiveMaxActiveOrders({
        merchantConfig: { maxActiveOrders: 2 },
        globalConfig: { maxActiveOrders: 5 },
      })
    ).toBe(2);
    expect(
      resolveEffectiveMaxActiveOrders({
        riderState: { maxActiveOrdersOverride: 6 },
        merchantConfig: { maxActiveOrders: 2 },
        globalConfig: { maxActiveOrders: 5 },
      })
    ).toBe(6);
    expect(
      resolveEffectiveMaxActiveOrders({
        riderState: { maxActiveOrdersOverride: 0 },
        merchantConfig: { maxActiveOrders: 2 },
        globalConfig: { maxActiveOrders: 5 },
      })
    ).toBe(2);

    expect(normalizeActiveOrderIds(["o1", " o2 ", "o1", "", null, 123])).toEqual(["o1", "o2"]);
  });
});
