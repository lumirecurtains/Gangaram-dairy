import type { RiderAvailabilityStatus, RiderPresenceState } from "@/lib/firestoreSchema";
import {
  DEFAULT_DISPATCH_GLOBAL_CONFIG,
  DEFAULT_MAX_ACTIVE_ORDERS,
  computeRiderPresenceState,
  resolveDispatchPresenceConfig,
  timestampToMillis,
  type DispatchPresenceConfig,
  type RiderSelfPresenceDTO,
} from "@/lib/dispatch/presence";

export interface ServerPresenceSnapshot {
  availabilityStatus: RiderAvailabilityStatus;
  lastHeartbeatAtMs: number | null;
  lastOnlineAtMs: number | null;
  lastOfflineAtMs: number | null;
  hasActiveDeliveries: boolean;
  activeOrderCount: number;
  effectiveMaxActiveOrders: number;
  config: DispatchPresenceConfig;
}

export interface RiderPresenceUIState {
  serverState: ServerPresenceSnapshot | null;
  loadingInitial: boolean;
  toggling: boolean;
  errorMessage: string | null;
  isReconnecting: boolean;
}

export interface TogglePresenceResult {
  ok: boolean;
  status: RiderAvailabilityStatus;
  error?: string;
}

export type SetTimeoutFn = (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
export type ClearTimeoutFn = (id: ReturnType<typeof setTimeout>) => void;

export interface RiderPresenceControllerDeps {
  getIdToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
  setTimeoutFn?: SetTimeoutFn;
  clearTimeoutFn?: ClearTimeoutFn;
  onStateChange?: (state: RiderPresenceUIState, nowMs: number) => void;
}

const RETRY_DELAYS_MS = [10_000, 20_000, 30_000];

export function toServerPresenceSnapshot(
  presence: RiderSelfPresenceDTO,
  rawConfig?: Partial<DispatchPresenceConfig> | null
): ServerPresenceSnapshot {
  const activeOrderCount =
    typeof presence.activeOrderCount === "number"
      ? presence.activeOrderCount
      : presence.hasActiveDeliveries
        ? 1
        : 0;
  const effectiveMaxActiveOrders =
    typeof presence.effectiveMaxActiveOrders === "number" && presence.effectiveMaxActiveOrders >= 1
      ? presence.effectiveMaxActiveOrders
      : DEFAULT_MAX_ACTIVE_ORDERS;

  return {
    availabilityStatus: presence.availabilityStatus,
    lastHeartbeatAtMs: timestampToMillis(presence.lastHeartbeatAt),
    lastOnlineAtMs: timestampToMillis(presence.lastOnlineAt),
    lastOfflineAtMs: timestampToMillis(presence.lastOfflineAt),
    hasActiveDeliveries: Boolean(presence.hasActiveDeliveries) || activeOrderCount > 0,
    activeOrderCount,
    effectiveMaxActiveOrders,
    config: resolveDispatchPresenceConfig(rawConfig),
  };
}

/**
 * Preserves server-confirmed active delivery state even while client subscriptions are still loading
 * or when an active delivery is older than the 12-hour client subscription window.
 */
export function resolveEffectiveHasActiveDeliveries(params: {
  serverHasActiveDeliveries: boolean;
  clientHasActiveDeliveries: boolean;
  clientDeliveriesLoaded: boolean;
}): boolean {
  if (params.serverHasActiveDeliveries) {
    return true;
  }
  return params.clientDeliveriesLoaded && params.clientHasActiveDeliveries;
}

export function computeControllerPresenceState(params: {
  serverState: ServerPresenceSnapshot;
  nowMs: number;
  clientHasActiveDeliveries: boolean;
  clientDeliveriesLoaded: boolean;
  isReconnecting: boolean;
}): RiderPresenceState {
  const effectiveActiveDeliveries = resolveEffectiveHasActiveDeliveries({
    serverHasActiveDeliveries: params.serverState.hasActiveDeliveries,
    clientHasActiveDeliveries: params.clientHasActiveDeliveries,
    clientDeliveriesLoaded: params.clientDeliveriesLoaded,
  });

  return computeRiderPresenceState({
    availabilityStatus: params.serverState.availabilityStatus,
    lastHeartbeatAtMs: params.serverState.lastHeartbeatAtMs,
    nowMs: params.nowMs,
    hasActiveDeliveries: effectiveActiveDeliveries,
    isReconnecting: params.isReconnecting,
    config: params.serverState.config,
  });
}

export class RiderPresenceController {
  private state: RiderPresenceUIState = {
    serverState: null,
    loadingInitial: true,
    toggling: false,
    errorMessage: null,
    isReconnecting: false,
  };

  private mounted = true;
  private presenceEpoch = 0;
  private inFlightToggle = false;
  private inFlightHeartbeat = false;
  private heartbeatAbortController: AbortController | null = null;
  private fetchAbortController: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;

  private readonly getIdToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => number;
  private readonly setTimeoutFn: SetTimeoutFn;
  private readonly clearTimeoutFn: ClearTimeoutFn;
  private readonly onStateChange?: (state: RiderPresenceUIState, nowMs: number) => void;

  constructor(deps: RiderPresenceControllerDeps) {
    this.getIdToken = deps.getIdToken;
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init));
    this.nowFn = deps.nowFn ?? (() => Date.now());
    this.setTimeoutFn = deps.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimeoutFn = deps.clearTimeoutFn ?? ((id) => clearTimeout(id));
    this.onStateChange = deps.onStateChange;
  }

  public getState(): RiderPresenceUIState {
    return this.state;
  }

  public getEpoch(): number {
    return this.presenceEpoch;
  }

  public hasActiveRetryTimer(): boolean {
    return this.retryTimer !== null;
  }

  private emit(patch: Partial<RiderPresenceUIState>) {
    if (!this.mounted) return;
    this.state = { ...this.state, ...patch };
    this.onStateChange?.(this.state, this.nowFn());
  }

  public clearRetryTimer() {
    if (this.retryTimer !== null) {
      this.clearTimeoutFn(this.retryTimer);
      this.retryTimer = null;
    }
  }

  public abortInFlightHeartbeat() {
    if (this.heartbeatAbortController) {
      this.heartbeatAbortController.abort();
      this.heartbeatAbortController = null;
    }
    this.inFlightHeartbeat = false;
  }

  private abortInFlightFetch() {
    if (this.fetchAbortController) {
      this.fetchAbortController.abort();
      this.fetchAbortController = null;
    }
  }

  public markReconnecting() {
    if (!this.mounted || this.state.serverState?.availabilityStatus !== "ONLINE") {
      return;
    }
    this.emit({ isReconnecting: true });
  }

  public setLoadingCompleteWithoutMerchant() {
    this.emit({ loadingInitial: false });
  }

  public dispose() {
    this.mounted = false;
    this.presenceEpoch += 1;
    this.abortInFlightHeartbeat();
    this.abortInFlightFetch();
    this.clearRetryTimer();
  }

  public async fetchPresence(showLoading = false): Promise<void> {
    if (!this.mounted) return;
    this.abortInFlightFetch();
    const requestEpoch = this.presenceEpoch;
    const controller = new AbortController();
    this.fetchAbortController = controller;

    this.emit({
      errorMessage: null,
      ...(showLoading ? { loadingInitial: true } : {}),
    });

    try {
      const token = await this.getIdToken();
      if (!this.mounted || requestEpoch !== this.presenceEpoch || controller.signal.aborted) {
        return;
      }

      const res = await this.fetchImpl("/api/v1/driver/presence", {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      const data = await res.json();

      if (!this.mounted || requestEpoch !== this.presenceEpoch || controller.signal.aborted) {
        return;
      }

      if (!res.ok || data.success !== true || !data.presence) {
        throw new Error(data.error || "Failed to load rider presence");
      }

      this.emit({
        serverState: toServerPresenceSnapshot(data.presence as RiderSelfPresenceDTO, data.config),
        isReconnecting: false,
        errorMessage: null,
        loadingInitial: false,
      });
    } catch (err) {
      if (!this.mounted || requestEpoch !== this.presenceEpoch || controller.signal.aborted) {
        return;
      }
      this.emit({
        errorMessage: err instanceof Error ? err.message : "Failed to load rider presence",
        loadingInitial: false,
      });
    } finally {
      if (this.fetchAbortController === controller) {
        this.fetchAbortController = null;
      }
    }
  }

  public async sendHeartbeat(): Promise<void> {
    if (
      !this.mounted ||
      this.inFlightHeartbeat ||
      this.inFlightToggle ||
      this.state.serverState?.availabilityStatus !== "ONLINE"
    ) {
      return;
    }

    const requestEpoch = this.presenceEpoch;
    const controller = new AbortController();
    this.heartbeatAbortController = controller;
    this.inFlightHeartbeat = true;

    try {
      const token = await this.getIdToken();
      if (!this.mounted || requestEpoch !== this.presenceEpoch || controller.signal.aborted) {
        return;
      }

      const res = await this.fetchImpl("/api/v1/driver/heartbeat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
        signal: controller.signal,
      });
      const data = await res.json();

      if (!this.mounted || requestEpoch !== this.presenceEpoch || controller.signal.aborted) {
        return;
      }

      if (res.status === 409 && data.code === "RIDER_OFFLINE") {
        this.clearRetryTimer();
        this.retryAttempt = 0;
        this.emit({ isReconnecting: false });
        await this.fetchPresence();
        return;
      }

      if (!res.ok || data.success !== true || !data.presence) {
        throw new Error(data.error || "Heartbeat failed");
      }

      this.clearRetryTimer();
      this.retryAttempt = 0;
      this.emit({
        isReconnecting: false,
        errorMessage: null,
        serverState: toServerPresenceSnapshot(data.presence as RiderSelfPresenceDTO, data.config),
      });
    } catch (err) {
      if (!this.mounted || requestEpoch !== this.presenceEpoch || controller.signal.aborted) {
        return;
      }

      this.emit({
        isReconnecting: true,
        errorMessage:
          err instanceof Error ? err.message : "Connection issue while syncing status",
      });

      const attempt = this.retryAttempt;
      const delayMs = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      this.retryAttempt = Math.min(attempt + 1, RETRY_DELAYS_MS.length);
      this.clearRetryTimer();
      this.retryTimer = this.setTimeoutFn(() => {
        this.retryTimer = null;
        if (
          !this.mounted ||
          requestEpoch !== this.presenceEpoch ||
          this.state.serverState?.availabilityStatus !== "ONLINE"
        ) {
          return;
        }
        void this.sendHeartbeat();
      }, delayMs);
    } finally {
      if (this.heartbeatAbortController === controller) {
        this.heartbeatAbortController = null;
        this.inFlightHeartbeat = false;
      }
    }
  }

  public async togglePresence(): Promise<TogglePresenceResult | null> {
    if (!this.mounted || !this.state.serverState || this.inFlightToggle) {
      return null;
    }

    const nextStatus: RiderAvailabilityStatus =
      this.state.serverState.availabilityStatus === "ONLINE" ? "OFFLINE" : "ONLINE";

    this.presenceEpoch += 1;
    const toggleEpoch = this.presenceEpoch;
    this.abortInFlightHeartbeat();
    this.abortInFlightFetch();
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.inFlightToggle = true;

    this.emit({ toggling: true, errorMessage: null });

    try {
      const token = await this.getIdToken();
      if (!this.mounted || toggleEpoch !== this.presenceEpoch) {
        return null;
      }

      const res = await this.fetchImpl("/api/v1/driver/presence", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();

      if (!this.mounted || toggleEpoch !== this.presenceEpoch) {
        return null;
      }

      if (!res.ok || data.success !== true || !data.presence) {
        throw new Error(data.error || "Failed to update presence");
      }

      this.presenceEpoch += 1;
      this.retryAttempt = 0;
      this.emit({
        serverState: toServerPresenceSnapshot(data.presence as RiderSelfPresenceDTO, data.config),
        isReconnecting: false,
        errorMessage: null,
        toggling: false,
      });

      return { ok: true, status: nextStatus };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update presence";
      if (this.mounted && toggleEpoch === this.presenceEpoch) {
        this.emit({ errorMessage: msg, toggling: false });
      }
      return { ok: false, status: nextStatus, error: msg };
    } finally {
      this.inFlightToggle = false;
      if (this.mounted && this.state.toggling) {
        this.emit({ toggling: false });
      }
    }
  }

  public getHeartbeatIntervalMs(): number {
    const seconds =
      this.state.serverState?.config.heartbeatIntervalSeconds ??
      DEFAULT_DISPATCH_GLOBAL_CONFIG.heartbeatIntervalSeconds;
    return seconds * 1000;
  }
}
