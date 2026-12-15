"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { AlertCircle, Clock, Loader2, Power, RefreshCw, Wifi } from "lucide-react";
import type { RiderAvailabilityStatus, RiderPresenceState } from "@/lib/firestoreSchema";
import {
  DEFAULT_DISPATCH_GLOBAL_CONFIG,
  computeRiderPresenceState,
  resolveDispatchPresenceConfig,
  timestampToMillis,
  type DispatchPresenceConfig,
  type RiderSelfPresenceDTO,
} from "@/lib/dispatch/presence";
import { showToast } from "@/lib/components/common/Toast";

interface RiderPresenceControlProps {
  user: User;
  merchantId: string | null;
  hasActiveDeliveries: boolean;
}

interface ServerPresenceSnapshot {
  availabilityStatus: RiderAvailabilityStatus;
  lastHeartbeatAtMs: number | null;
  lastOnlineAtMs: number | null;
  lastOfflineAtMs: number | null;
  config: DispatchPresenceConfig;
}

const PRESENCE_BADGE_CONFIG: Record<
  RiderPresenceState,
  { label: string; bg: string; border: string; text: string; dot: string }
> = {
  ONLINE: {
    label: "Online",
    bg: "bg-emerald-50",
    border: "border-emerald-200",
    text: "text-emerald-700",
    dot: "bg-emerald-500",
  },
  OFFLINE: {
    label: "Offline",
    bg: "bg-slate-100",
    border: "border-slate-300",
    text: "text-slate-700",
    dot: "bg-slate-400",
  },
  STALE: {
    label: "Stale Signal",
    bg: "bg-amber-50",
    border: "border-amber-200",
    text: "text-amber-700",
    dot: "bg-amber-500",
  },
  RECONNECTING: {
    label: "Reconnecting",
    bg: "bg-orange-50",
    border: "border-orange-200",
    text: "text-orange-700",
    dot: "bg-orange-500",
  },
  OFFLINE_WITH_ACTIVE_ORDERS: {
    label: "Offline (Active Deliveries)",
    bg: "bg-blue-50",
    border: "border-blue-200",
    text: "text-blue-700",
    dot: "bg-blue-500",
  },
};

function toSnapshot(
  presence: RiderSelfPresenceDTO,
  rawConfig?: Partial<DispatchPresenceConfig> | null
): ServerPresenceSnapshot {
  return {
    availabilityStatus: presence.availabilityStatus,
    lastHeartbeatAtMs: timestampToMillis(presence.lastHeartbeatAt),
    lastOnlineAtMs: timestampToMillis(presence.lastOnlineAt),
    lastOfflineAtMs: timestampToMillis(presence.lastOfflineAt),
    config: resolveDispatchPresenceConfig(rawConfig),
  };
}

function formatTimestamp(ms: number | null): string {
  if (ms === null) return "Never";
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function RiderPresenceControl({
  user,
  merchantId,
  hasActiveDeliveries,
}: RiderPresenceControlProps) {
  const [serverState, setServerState] = useState<ServerPresenceSnapshot | null>(null);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const inFlightToggleRef = useRef(false);
  const inFlightHeartbeatRef = useRef(false);
  const retryAttemptRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const fetchPresence = useCallback(async () => {
    setErrorMessage(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/driver/presence", {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || data.success !== true || !data.presence) {
        throw new Error(data.error || "Failed to load rider presence");
      }
      setServerState(toSnapshot(data.presence as RiderSelfPresenceDTO, data.config));
      setNowMs(Date.now());
      setIsReconnecting(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load rider presence");
    } finally {
      setLoadingInitial(false);
    }
  }, [user]);

  useEffect(() => {
    if (!merchantId) {
      setLoadingInitial(false);
      return;
    }
    void fetchPresence();
  }, [fetchPresence, merchantId]);

  const sendHeartbeat = useCallback(
    async (recovering: boolean) => {
      if (inFlightHeartbeatRef.current) return;
      inFlightHeartbeatRef.current = true;
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/v1/driver/heartbeat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ recovering }),
        });
        const data = await res.json();
        if (res.status === 409 && data.code === "RIDER_OFFLINE") {
          clearRetryTimer();
          retryAttemptRef.current = 0;
          setIsReconnecting(false);
          await fetchPresence();
          return;
        }
        if (!res.ok || data.success !== true || !data.presence) {
          throw new Error(data.error || "Heartbeat failed");
        }
        clearRetryTimer();
        retryAttemptRef.current = 0;
        setIsReconnecting(false);
        setErrorMessage(null);
        setServerState(toSnapshot(data.presence as RiderSelfPresenceDTO, data.config));
        setNowMs(Date.now());
      } catch (err) {
        setIsReconnecting(true);
        setErrorMessage(err instanceof Error ? err.message : "Connection issue while syncing status");
        const attempt = retryAttemptRef.current;
        const delays = [10_000, 20_000, 30_000];
        const delayMs = delays[Math.min(attempt, delays.length - 1)];
        retryAttemptRef.current = Math.min(attempt + 1, delays.length);
        clearRetryTimer();
        retryTimerRef.current = setTimeout(() => {
          void sendHeartbeat(true);
        }, delayMs);
      } finally {
        inFlightHeartbeatRef.current = false;
      }
    },
    [clearRetryTimer, fetchPresence, user]
  );

  const heartbeatIntervalSeconds =
    serverState?.config.heartbeatIntervalSeconds ??
    DEFAULT_DISPATCH_GLOBAL_CONFIG.heartbeatIntervalSeconds;
  const isOnlineAvailability = serverState?.availabilityStatus === "ONLINE";

  useEffect(() => {
    if (!isOnlineAvailability || !merchantId) {
      clearRetryTimer();
      retryAttemptRef.current = 0;
      setIsReconnecting(false);
      return;
    }

    const intervalMs = heartbeatIntervalSeconds * 1000;
    const heartbeatTimer = setInterval(() => {
      void sendHeartbeat(false);
    }, intervalMs);

    const handleOffline = () => {
      setIsReconnecting(true);
    };
    const handleOnline = () => {
      setIsReconnecting(true);
      void sendHeartbeat(true);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void sendHeartbeat(true);
      }
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      clearInterval(heartbeatTimer);
      clearRetryTimer();
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [clearRetryTimer, heartbeatIntervalSeconds, isOnlineAvailability, merchantId, sendHeartbeat]);

  useEffect(() => {
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => clearInterval(tick);
  }, []);

  const handleTogglePresence = async () => {
    if (!serverState || inFlightToggleRef.current || toggling) return;
    const nextStatus: RiderAvailabilityStatus =
      serverState.availabilityStatus === "ONLINE" ? "OFFLINE" : "ONLINE";

    inFlightToggleRef.current = true;
    setToggling(true);
    setErrorMessage(null);
    clearRetryTimer();

    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/v1/driver/presence", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok || data.success !== true || !data.presence) {
        throw new Error(data.error || "Failed to update presence");
      }
      setServerState(toSnapshot(data.presence as RiderSelfPresenceDTO, data.config));
      setNowMs(Date.now());
      setIsReconnecting(false);
      retryAttemptRef.current = 0;
      showToast(
        nextStatus === "ONLINE" ? "You are now Online for dispatch" : "You are now Offline",
        "success"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update presence";
      setErrorMessage(msg);
      showToast(msg, "error");
    } finally {
      inFlightToggleRef.current = false;
      setToggling(false);
    }
  };

  if (!merchantId) {
    return null;
  }

  if (loadingInitial) {
    return (
      <div className="mb-4 p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] flex items-center gap-3">
        <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--primary)" }} />
        <span className="text-sm font-medium" style={{ color: "var(--text-secondary)" }}>
          Loading rider availability status...
        </span>
      </div>
    );
  }

  if (!serverState) {
    return (
      <div className="mb-4 p-4 rounded-xl border border-red-200 bg-red-50 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-red-700 text-sm font-medium">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{errorMessage || "Unable to load rider presence state."}</span>
        </div>
        <button
          type="button"
          onClick={() => {
            setLoadingInitial(true);
            void fetchPresence();
          }}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      </div>
    );
  }

  const computedState = computeRiderPresenceState({
    availabilityStatus: serverState.availabilityStatus,
    lastHeartbeatAtMs: serverState.lastHeartbeatAtMs,
    nowMs,
    hasActiveDeliveries,
    isReconnecting,
    config: serverState.config,
  });

  const badge = PRESENCE_BADGE_CONFIG[computedState];
  const lastSeenMs =
    serverState.availabilityStatus === "ONLINE"
      ? serverState.lastHeartbeatAtMs ?? serverState.lastOnlineAtMs
      : serverState.lastOfflineAtMs ?? serverState.lastHeartbeatAtMs;

  return (
    <div className="mb-4 p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold border ${badge.bg} ${badge.border} ${badge.text}`}
            >
              <span className={`w-2 h-2 rounded-full ${badge.dot}`} />
              {badge.label}
            </span>
            {computedState === "ONLINE" && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                <Wifi className="w-3.5 h-3.5" />
                Live
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            <Clock className="w-3.5 h-3.5" />
            <span>
              {serverState.availabilityStatus === "ONLINE" ? "Last heartbeat" : "Last seen"}:{" "}
              {formatTimestamp(lastSeenMs)}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleTogglePresence()}
          disabled={toggling}
          className={`px-4 py-2.5 rounded-xl text-sm font-bold text-white transition-all active:scale-95 disabled:opacity-60 flex items-center gap-2 ${
            serverState.availabilityStatus === "ONLINE"
              ? "bg-slate-700 hover:bg-slate-800"
              : "bg-emerald-600 hover:bg-emerald-700"
          }`}
        >
          {toggling ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Updating...
            </>
          ) : (
            <>
              <Power className="w-4 h-4" />
              {serverState.availabilityStatus === "ONLINE" ? "Go Offline" : "Go Online"}
            </>
          )}
        </button>
      </div>

      {computedState === "OFFLINE_WITH_ACTIVE_ORDERS" && (
        <p className="text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
          You are offline for new shifts. Complete your active deliveries below.
        </p>
      )}

      {errorMessage && (
        <div className="flex items-center justify-between gap-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() =>
              serverState.availabilityStatus === "ONLINE"
                ? void sendHeartbeat(true)
                : void fetchPresence()
            }
            className="underline font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}
    </div>
  );
}
