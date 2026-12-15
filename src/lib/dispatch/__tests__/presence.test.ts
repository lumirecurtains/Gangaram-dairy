import { describe, it, expect } from "vitest";
import {
  DEFAULT_DISPATCH_GLOBAL_CONFIG,
  computeRiderPresenceState,
  isDuplicateHeartbeat,
  isValidMerchantId,
  resolveDispatchPresenceConfig,
  timestampToMillis,
} from "../presence";

describe("dispatch presence state machine", () => {
  it("uses Spark-safe approved defaults (60 / 150 / 30)", () => {
    expect(DEFAULT_DISPATCH_GLOBAL_CONFIG).toEqual({
      heartbeatIntervalSeconds: 60,
      offlineThresholdSeconds: 150,
      staleThresholdSeconds: 30,
    });
    expect(resolveDispatchPresenceConfig(null)).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);
    expect(
      resolveDispatchPresenceConfig({
        heartbeatIntervalSeconds: -5,
        offlineThresholdSeconds: 0,
        staleThresholdSeconds: Number.NaN,
      })
    ).toEqual(DEFAULT_DISPATCH_GLOBAL_CONFIG);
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

  it("deduplicates rapid heartbeats within staleThresholdSeconds unless recovering", () => {
    const nowMs = 1_700_000_000_000;
    const cfg = DEFAULT_DISPATCH_GLOBAL_CONFIG;

    expect(isDuplicateHeartbeat(null, nowMs, cfg, false)).toBe(false);
    expect(isDuplicateHeartbeat(nowMs - 15_000, nowMs, cfg, false)).toBe(true);
    expect(isDuplicateHeartbeat(nowMs - 29_999, nowMs, cfg, false)).toBe(true);
    expect(isDuplicateHeartbeat(nowMs - 30_000, nowMs, cfg, false)).toBe(false);
    expect(isDuplicateHeartbeat(nowMs - 5_000, nowMs, cfg, true)).toBe(false);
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
});
