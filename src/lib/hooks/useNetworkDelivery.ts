"use client";

// ============================================================
// NETWORK ADAPTIVE DELIVERY ENGINE (BATCH 2)
// Independent root-mounted NetworkDeliveryProvider supplying
// delivery-only hints (imageQuality, allowNonCriticalPrefetch,
// deliveryProfile, isConstrainedNetwork, isOnline, reconnectEpoch).
//
// Strictly separated from VisualExperienceProvider (useAdaptiveTier.ts):
// network signals never alter Auto / 2D Fast / 3D Studio, reduced-motion,
// QuickAdd vs Plate Studio mode, product data, cart, or ordering.
// ============================================================

import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type EffectiveConnectionType = "slow-2g" | "2g" | "3g" | "4g";
export type DeliveryProfile = "standard" | "data_saver" | "offline";

export interface NetworkDeliverySignals {
  isOnline: boolean;
  saveData: boolean;
  effectiveType: EffectiveConnectionType | null;
}

export interface NetworkDeliveryState {
  /** Browser navigator.onLine hint (not guaranteed internet reachability). */
  isOnline: boolean;
  saveData: boolean;
  effectiveType: EffectiveConnectionType | null;
  isConstrainedNetwork: boolean;
  allowNonCriticalPrefetch: boolean;
  deliveryProfile: DeliveryProfile;
  imageQuality: 60 | 75;
  /** Increments by 1 strictly on offline (false) -> online (true) transitions. */
  reconnectEpoch: number;
}

interface NetworkInformationLike {
  saveData?: unknown;
  effectiveType?: unknown;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
}

interface NavigatorWithConnection extends Navigator {
  connection?: NetworkInformationLike;
  mozConnection?: NetworkInformationLike;
  webkitConnection?: NetworkInformationLike;
}

const VALID_EFFECTIVE_TYPES: ReadonlySet<EffectiveConnectionType> = new Set([
  "slow-2g",
  "2g",
  "3g",
  "4g",
]);

function normalizeEffectiveType(value: unknown): EffectiveConnectionType | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase() as EffectiveConnectionType;
  return VALID_EFFECTIVE_TYPES.has(normalized) ? normalized : null;
}

function getConnectionObject(): NetworkInformationLike | null {
  try {
    if (typeof navigator === "undefined") return null;
    const nav = navigator as NavigatorWithConnection;
    const conn = nav.connection ?? nav.mozConnection ?? nav.webkitConnection;
    return conn && typeof conn === "object" ? conn : null;
  } catch {
    return null;
  }
}

/**
 * Safely reads browser connectivity & Network Information hints without
 * throwing in SSR, Safari, Firefox, or restricted environments.
 */
export function readBrowserNetworkSignals(): NetworkDeliverySignals {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      isOnline: true,
      saveData: false,
      effectiveType: null,
    };
  }

  let isOnline = true;
  try {
    if (typeof navigator.onLine === "boolean") {
      isOnline = navigator.onLine;
    }
  } catch {
    isOnline = true;
  }

  let saveData = false;
  let effectiveType: EffectiveConnectionType | null = null;
  try {
    const conn = getConnectionObject();
    if (conn) {
      saveData = conn.saveData === true;
      effectiveType = normalizeEffectiveType(conn.effectiveType);
    }
  } catch {
    saveData = false;
    effectiveType = null;
  }

  return {
    isOnline,
    saveData,
    effectiveType,
  };
}

/**
 * Pure deterministic delivery-state resolver.
 */
export function resolveNetworkDeliveryState(params: {
  signals: NetworkDeliverySignals;
  reconnectEpoch?: number;
}): NetworkDeliveryState {
  const isOnline = Boolean(params.signals.isOnline);
  const saveData = Boolean(params.signals.saveData);
  const effectiveType = normalizeEffectiveType(params.signals.effectiveType);
  const isConstrainedNetwork =
    saveData || effectiveType === "slow-2g" || effectiveType === "2g";
  const deliveryProfile: DeliveryProfile = !isOnline
    ? "offline"
    : isConstrainedNetwork
      ? "data_saver"
      : "standard";
  const allowNonCriticalPrefetch = isOnline && !isConstrainedNetwork;
  const imageQuality: 60 | 75 = isConstrainedNetwork ? 60 : 75;
  const reconnectEpoch =
    typeof params.reconnectEpoch === "number" &&
    Number.isFinite(params.reconnectEpoch) &&
    params.reconnectEpoch >= 0
      ? Math.floor(params.reconnectEpoch)
      : 0;

  return {
    isOnline,
    saveData,
    effectiveType,
    isConstrainedNetwork,
    allowNonCriticalPrefetch,
    deliveryProfile,
    imageQuality,
    reconnectEpoch,
  };
}

export const INITIAL_SSR_NETWORK_DELIVERY_STATE: NetworkDeliveryState = {
  isOnline: true,
  saveData: false,
  effectiveType: null,
  isConstrainedNetwork: false,
  allowNonCriticalPrefetch: true,
  deliveryProfile: "standard",
  imageQuality: 75,
  reconnectEpoch: 0,
};

export function isSameNetworkDeliveryState(
  a: NetworkDeliveryState,
  b: NetworkDeliveryState
): boolean {
  return (
    a.isOnline === b.isOnline &&
    a.saveData === b.saveData &&
    a.effectiveType === b.effectiveType &&
    a.isConstrainedNetwork === b.isConstrainedNetwork &&
    a.allowNonCriticalPrefetch === b.allowNonCriticalPrefetch &&
    a.deliveryProfile === b.deliveryProfile &&
    a.imageQuality === b.imageQuality &&
    a.reconnectEpoch === b.reconnectEpoch
  );
}

/**
 * Registers the single app-wide set of network delivery listeners
 * (window online/offline + optional navigator.connection change).
 */
export function subscribeNetworkDeliveryListeners(
  onSignalChange: () => void
): () => void {
  const conn = getConnectionObject();

  try {
    if (typeof window !== "undefined") {
      window.addEventListener("online", onSignalChange);
      window.addEventListener("offline", onSignalChange);
    }
  } catch {
    // Ignore restricted window environments
  }

  try {
    conn?.addEventListener?.("change", onSignalChange);
  } catch {
    // Ignore unsupported NetworkInformation event listeners
  }

  return () => {
    try {
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onSignalChange);
        window.removeEventListener("offline", onSignalChange);
      }
    } catch {
      // Ignore cleanup errors
    }
    try {
      conn?.removeEventListener?.("change", onSignalChange);
    } catch {
      // Ignore cleanup errors
    }
  };
}

const NetworkDeliveryContext = createContext<NetworkDeliveryState | null>(null);

/**
 * Root-mounted Network Adaptive Delivery provider.
 * Initializes to SSR-safe standard defaults and synchronizes defensively post-mount.
 */
export function NetworkDeliveryProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<NetworkDeliveryState>(
    INITIAL_SSR_NETWORK_DELIVERY_STATE
  );

  useEffect(() => {
    const recompute = () => {
      const signals = readBrowserNetworkSignals();
      setState((prev) => {
        const nextEpoch =
          !prev.isOnline && signals.isOnline
            ? prev.reconnectEpoch + 1
            : prev.reconnectEpoch;
        const next = resolveNetworkDeliveryState({
          signals,
          reconnectEpoch: nextEpoch,
        });
        return isSameNetworkDeliveryState(prev, next) ? prev : next;
      });
    };

    recompute();
    return subscribeNetworkDeliveryListeners(recompute);
  }, []);

  const contextValue = useMemo<NetworkDeliveryState>(() => state, [state]);

  return createElement(
    NetworkDeliveryContext.Provider,
    { value: contextValue },
    children
  );
}

/**
 * Shared consumer hook reading NetworkDeliveryProvider state.
 * Outside NetworkDeliveryProvider (SSR or isolated tests), returns a static,
 * side-effect-free standard default snapshot.
 */
export function useNetworkDelivery(): NetworkDeliveryState {
  return useContext(NetworkDeliveryContext) ?? INITIAL_SSR_NETWORK_DELIVERY_STATE;
}
