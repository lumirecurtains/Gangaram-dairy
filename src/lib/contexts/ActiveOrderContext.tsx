"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from "firebase/firestore";
import { getFirebaseFirestore } from "../firebase";
import { useAuth } from "./AuthContext";
import {
  canSubscribeToActiveOrders,
  isCustomerSurfaceRoute,
} from "@/lib/navigation/surfacePolicy";

export const ACTIVE_FULFILLMENT_STATUSES = [
  "paid",
  "preparing",
  "ready",
  "out_for_delivery",
] as const;

export type ActiveOrderStatus = "loading" | "ready" | "unavailable";
export type ActiveOrderPresence = "none" | "single" | "multiple";

export interface LatestActiveOrderSummary {
  id: string;
  status: string;
}

export interface ActiveOrderContextType {
  status: ActiveOrderStatus;
  presence: ActiveOrderPresence;
  latestActiveOrder: LatestActiveOrderSummary | null;
  targetHref: string;
  isCustomerSurface: boolean;
}

interface ActiveOrderSnapshotState {
  status: ActiveOrderStatus;
  presence: ActiveOrderPresence;
  latestActiveOrder: LatestActiveOrderSummary | null;
}

/**
 * Fail-safe default when a component is rendered outside <ActiveOrderProvider>.
 * Never pretends the customer has zero active orders ("ready" + "none").
 */
export const MISSING_ACTIVE_ORDER_PROVIDER_STATE: ActiveOrderContextType = {
  status: "unavailable",
  presence: "none",
  latestActiveOrder: null,
  targetHref: "/orders",
  isCustomerSurface: false,
};

const ActiveOrderContext = createContext<ActiveOrderContextType>(
  MISSING_ACTIVE_ORDER_PROVIDER_STATE
);

export function resolveActiveOrderTargetHref(
  presence: ActiveOrderPresence,
  latestActiveOrder: LatestActiveOrderSummary | null
): string {
  if (presence === "single" && latestActiveOrder?.id) {
    return `/track/${latestActiveOrder.id}`;
  }
  return "/orders";
}

export function ActiveOrderProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, claims, claimsReady, loading: authLoading } = useAuth();
  const isCustomerSurface = isCustomerSurfaceRoute(pathname);

  const [state, setState] = useState<ActiveOrderSnapshotState>({
    status: "loading",
    presence: "none",
    latestActiveOrder: null,
  });

  useEffect(() => {
    if (authLoading || !claimsReady) {
      setState({ status: "loading", presence: "none", latestActiveOrder: null });
      return;
    }

    if (!isCustomerSurface || !user?.uid) {
      setState({ status: "ready", presence: "none", latestActiveOrder: null });
      return;
    }

    if (
      !canSubscribeToActiveOrders({
        pathname,
        user,
        claims,
        authLoading,
        claimsReady,
      })
    ) {
      // Failed or cleared claims while user session exists must not start a listener
      // or pretend there are zero active orders.
      setState({ status: "unavailable", presence: "none", latestActiveOrder: null });
      return;
    }

    let active = true;
    setState({ status: "loading", presence: "none", latestActiveOrder: null });

    const db = getFirebaseFirestore();
    const activeOrdersQuery = query(
      collection(db, "orders"),
      where("userId", "==", user.uid),
      where("status", "in", [...ACTIVE_FULFILLMENT_STATUSES]),
      orderBy("createdAt", "desc"),
      limit(2)
    );

    const unsubscribe = onSnapshot(
      activeOrdersQuery,
      (snapshot) => {
        if (!active) return;
        const docs = snapshot.docs;
        if (docs.length === 0) {
          setState({ status: "ready", presence: "none", latestActiveOrder: null });
          return;
        }
        const firstDoc = docs[0];
        const rawData =
          typeof firstDoc.data === "function" ? firstDoc.data() : undefined;
        const orderStatus =
          typeof rawData?.status === "string" ? rawData.status : "paid";
        const presence: ActiveOrderPresence =
          docs.length >= 2 ? "multiple" : "single";
        setState({
          status: "ready",
          presence,
          latestActiveOrder: { id: firstDoc.id, status: orderStatus },
        });
      },
      (err) => {
        if (!active) return;
        const errorCode =
          typeof (err as { code?: unknown })?.code === "string"
            ? (err as { code: string }).code
            : "unknown";
        console.warn("Active order subscription unavailable:", errorCode);
        setState({
          status: "unavailable",
          presence: "none",
          latestActiveOrder: null,
        });
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [pathname, isCustomerSurface, authLoading, claimsReady, user, claims]);

  const targetHref = resolveActiveOrderTargetHref(
    state.presence,
    state.latestActiveOrder
  );

  return (
    <ActiveOrderContext.Provider
      value={{
        status: state.status,
        presence: state.presence,
        latestActiveOrder: state.latestActiveOrder,
        targetHref,
        isCustomerSurface,
      }}
    >
      {children}
    </ActiveOrderContext.Provider>
  );
}

export function useActiveOrder() {
  return useContext(ActiveOrderContext);
}
