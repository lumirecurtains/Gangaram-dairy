"use client";

import { useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { AlertCircle, Clock, Loader2, Power, RefreshCw, Wifi } from "lucide-react";
import type { RiderPresenceState } from "@/lib/firestoreSchema";
import { DEFAULT_DISPATCH_GLOBAL_CONFIG } from "@/lib/dispatch/presence";
import {
  RiderPresenceController,
  computeControllerPresenceState,
  type RiderPresenceUIState,
} from "@/lib/components/driver/riderPresenceController";
import { showToast } from "@/lib/components/common/Toast";

interface RiderPresenceControlProps {
  user: User;
  merchantId: string | null;
  hasActiveDeliveries: boolean;
  loadingDeliveries?: boolean;
  refreshTrigger?: number;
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
  loadingDeliveries = false,
  refreshTrigger = 0,
}: RiderPresenceControlProps) {
  const [uiState, setUiState] = useState<RiderPresenceUIState>({
    serverState: null,
    loadingInitial: true,
    toggling: false,
    errorMessage: null,
    isReconnecting: false,
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const controllerRef = useRef<RiderPresenceController | null>(null);
  const prevClientActiveRef = useRef(hasActiveDeliveries);

  useEffect(() => {
    const controller = new RiderPresenceController({
      getIdToken: () => user.getIdToken(),
      onStateChange: (nextState, updatedAtMs) => {
        setUiState(nextState);
        setNowMs(updatedAtMs);
      },
    });
    controllerRef.current = controller;

    if (!merchantId) {
      controller.setLoadingCompleteWithoutMerchant();
    } else {
      void controller.fetchPresence(true);
    }

    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [user, merchantId]);

  const heartbeatIntervalSeconds =
    uiState.serverState?.config.heartbeatIntervalSeconds ??
    DEFAULT_DISPATCH_GLOBAL_CONFIG.heartbeatIntervalSeconds;
  const isOnlineAvailability = uiState.serverState?.availabilityStatus === "ONLINE";

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || !isOnlineAvailability || !merchantId) {
      controller?.abortInFlightHeartbeat();
      controller?.clearRetryTimer();
      return;
    }

    const intervalMs = heartbeatIntervalSeconds * 1000;
    const heartbeatTimer = setInterval(() => {
      void controller.sendHeartbeat();
    }, intervalMs);

    const handleOffline = () => {
      controller.markReconnecting();
    };
    const handleOnline = () => {
      controller.markReconnecting();
      void controller.sendHeartbeat();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void controller.sendHeartbeat();
      }
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      clearInterval(heartbeatTimer);
      controller.abortInFlightHeartbeat();
      controller.clearRetryTimer();
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [heartbeatIntervalSeconds, isOnlineAvailability, merchantId]);

  // Refresh authoritative server active-delivery status if rider completes their last active order.
  useEffect(() => {
    const wasActive = prevClientActiveRef.current;
    prevClientActiveRef.current = hasActiveDeliveries;
    if (
      wasActive &&
      !hasActiveDeliveries &&
      !loadingDeliveries &&
      merchantId &&
      uiState.serverState?.hasActiveDeliveries
    ) {
      void controllerRef.current?.fetchPresence(false);
    }
  }, [hasActiveDeliveries, loadingDeliveries, merchantId, uiState.serverState?.hasActiveDeliveries]);

  useEffect(() => {
    if (refreshTrigger > 0 && merchantId) {
      void controllerRef.current?.fetchPresence(false);
    }
  }, [merchantId, refreshTrigger]);

  useEffect(() => {
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => clearInterval(tick);
  }, []);

  const handleTogglePresence = async () => {
    const controller = controllerRef.current;
    if (!controller) return;
    const result = await controller.togglePresence();
    if (!result) return;
    if (result.ok) {
      showToast(
        result.status === "ONLINE" ? "You are now Online for dispatch" : "You are now Offline",
        "success"
      );
    } else {
      showToast(result.error || "Failed to update presence", "error");
    }
  };

  if (!merchantId) {
    return null;
  }

  if (uiState.loadingInitial) {
    return (
      <div className="mb-4 p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] flex items-center gap-3">
        <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--primary)" }} />
        <span className="text-sm font-medium" style={{ color: "var(--text-secondary)" }}>
          Loading rider availability status...
        </span>
      </div>
    );
  }

  if (!uiState.serverState) {
    return (
      <div className="mb-4 p-4 rounded-xl border border-red-200 bg-red-50 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-red-700 text-sm font-medium">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{uiState.errorMessage || "Unable to load rider presence state."}</span>
        </div>
        <button
          type="button"
          onClick={() => void controllerRef.current?.fetchPresence(true)}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      </div>
    );
  }

  const serverState = uiState.serverState;
  const computedState = computeControllerPresenceState({
    serverState,
    nowMs,
    clientHasActiveDeliveries: hasActiveDeliveries,
    clientDeliveriesLoaded: !loadingDeliveries,
    isReconnecting: uiState.isReconnecting,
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
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                serverState.activeOrderCount >= serverState.effectiveMaxActiveOrders
                  ? "bg-amber-50 border-amber-200 text-amber-800"
                  : "bg-slate-50 border-slate-200 text-slate-700"
              }`}
            >
              Active: {serverState.activeOrderCount} / {serverState.effectiveMaxActiveOrders}
            </span>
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
          disabled={uiState.toggling}
          className={`px-4 py-2.5 rounded-xl text-sm font-bold text-white transition-all active:scale-95 disabled:opacity-60 flex items-center gap-2 ${
            serverState.availabilityStatus === "ONLINE"
              ? "bg-slate-700 hover:bg-slate-800"
              : "bg-emerald-600 hover:bg-emerald-700"
          }`}
        >
          {uiState.toggling ? (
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

      {uiState.errorMessage && (
        <div className="flex items-center justify-between gap-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{uiState.errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() =>
              serverState.availabilityStatus === "ONLINE"
                ? void controllerRef.current?.sendHeartbeat()
                : void controllerRef.current?.fetchPresence(false)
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
