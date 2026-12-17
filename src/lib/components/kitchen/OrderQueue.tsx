import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { Order, OrderStatus } from "../../firestoreSchema";
import {
  subscribeToActiveOrders,
  transitionOrderStatus,
  updateChefOwnership,
  fetchOrderCustomerContact,
  KitchenApiError,
  type OrderCustomerContact,
} from "../../api/kitchen";
import { useMerchant } from "../../contexts/MerchantContext";
import { useAuth } from "../../contexts/AuthContext";
import { showToast } from "../common/Toast";
import { Skeleton } from "../common/Skeleton";
import { KitchenOrderCard } from "./KitchenOrderCard";
import { chimeManager } from "@/lib/audio/chimeManager";
import { computeChefWorkloads } from "@/lib/kitchen/chefOwnership";
import {
  AlertCircle,
  CookingPot,
  Package,
  WifiOff,
  Volume2,
  VolumeX,
  Filter,
  AlertTriangle,
  ChefHat,
} from "lucide-react";

const COLUMNS: { key: OrderStatus; label: string; icon: React.ReactNode }[] = [
  { key: "paid", label: "New Orders", icon: <AlertCircle className="w-4 h-4" /> },
  { key: "preparing", label: "Preparing", icon: <CookingPot className="w-4 h-4" /> },
  { key: "ready", label: "Ready", icon: <Package className="w-4 h-4" /> },
];

interface OrderQueueProps {
  isHighContrast?: boolean;
}

export function OrderQueue({ isHighContrast = false }: OrderQueueProps) {
  const { merchantId } = useMerchant();
  const { user, claims } = useAuth();
  const isManager = Boolean(claims?.hotel_admin || claims?.super_admin);

  const [orders, setOrders] = useState<(Order & { id: string })[]>([]);
  const [loading, setLoading] = useState(true);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [transitioningId, setTransitioningId] = useState<string | null>(null);
  const [chefBusyId, setChefBusyId] = useState<string | null>(null);
  const [contactMap, setContactMap] = useState<Record<string, OrderCustomerContact>>({});
  const [contactLoadingId, setContactLoadingId] = useState<string | null>(null);

  // Guard against rapid duplicate clicks before state re-renders
  const inFlightStatusRef = useRef<Set<string>>(new Set());
  const inFlightChefRef = useRef<Set<string>>(new Set());
  const statusIdemKeysRef = useRef<Record<string, string>>({});

  // Module C1 Refinements State
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(true);
  const prevNewOrderCountRef = useRef<number>(0);

  useEffect(() => {
    setAudioUnlocked(chimeManager.getIsUnlocked());
  }, []);

  const handleUnlockAudio = () => {
    const success = chimeManager.unlockAudio();
    setAudioUnlocked(success);
    if (success) {
      chimeManager.playIncomingOrderChime(1);
      showToast("Audio alert chimes enabled!", "success");
    }
  };

  useEffect(() => {
    if (!merchantId) {
      setLoading(false);
      return;
    }

    setSubscriptionError(null);
    const unsub = subscribeToActiveOrders(
      merchantId,
      (fetchedOrders, offlineState) => {
        setOrders(fetchedOrders);
        setIsOffline(offlineState);
        setSubscriptionError(null);
        setLoading(false);

        // Sound alert if new "paid" orders length increases
        const newPaidCount = fetchedOrders.filter((o) => o.status === "paid").length;
        if (newPaidCount > prevNewOrderCountRef.current) {
          chimeManager.playIncomingOrderChime(3);
        }
        prevNewOrderCountRef.current = newPaidCount;
      },
      (err) => {
        setSubscriptionError(err.message || "Unable to load kitchen orders.");
        setLoading(false);
      }
    );

    return () => unsub();
  }, [merchantId]);

  const handleTransition = useCallback(
    async (orderId: string, currentStatus: OrderStatus, newStatus: OrderStatus) => {
      if (!user) {
        showToast("You must be logged in.", "error");
        return;
      }
      if (inFlightStatusRef.current.has(orderId)) {
        return;
      }

      inFlightStatusRef.current.add(orderId);
      setTransitioningId(orderId);
      const keySlot = `${orderId}:${newStatus}`;
      statusIdemKeysRef.current[keySlot] ??= crypto.randomUUID();

      try {
        const idToken = await user.getIdToken();
        const result = await transitionOrderStatus({
          orderId,
          expectedCurrentStatus: currentStatus,
          newStatus,
          idToken,
          idempotencyKey: statusIdemKeysRef.current[keySlot],
        });
        delete statusIdemKeysRef.current[keySlot];
        showToast(
          result.status === "noop"
            ? `Order is already ${result.currentStatus}`
            : `Order marked as ${result.currentStatus}`,
          "success"
        );
      } catch (err: unknown) {
        if (err instanceof KitchenApiError && err.httpStatus < 500 && err.httpStatus !== 408) {
          delete statusIdemKeysRef.current[keySlot];
        }
        const message =
          err instanceof KitchenApiError && (err.httpStatus === 401 || err.httpStatus === 403)
            ? "Unauthorized: you do not have permission to update this order."
            : err instanceof Error
              ? err.message
              : "Failed to update order";
        showToast(message, "error");
      } finally {
        inFlightStatusRef.current.delete(orderId);
        setTransitioningId(null);
      }
    },
    [user]
  );

  const handleChefAction = useCallback(
    async (orderId: string, action: "CLAIM" | "RELEASE" | "TAKEOVER") => {
      if (!user) {
        showToast("You must be logged in.", "error");
        return;
      }
      if (inFlightChefRef.current.has(orderId)) {
        return;
      }

      inFlightChefRef.current.add(orderId);
      setChefBusyId(orderId);
      try {
        const idToken = await user.getIdToken();
        const result = await updateChefOwnership({
          orderId,
          action,
          idToken,
        });
        const label =
          action === "CLAIM"
            ? "Order claimed"
            : action === "RELEASE"
              ? "Claim released"
              : "Order taken over";
        showToast(result.status === "noop" ? "Ownership already up to date" : label, "success");
      } catch (err: unknown) {
        const message =
          err instanceof KitchenApiError && (err.httpStatus === 401 || err.httpStatus === 403)
            ? err.message || "Unauthorized chef ownership action"
            : err instanceof Error
              ? err.message
              : "Failed to update chef ownership";
        showToast(message, "error");
      } finally {
        inFlightChefRef.current.delete(orderId);
        setChefBusyId(null);
      }
    },
    [user]
  );

  const handleRevealContact = useCallback(
    async (orderId: string) => {
      if (!user || contactMap[orderId] || contactLoadingId === orderId) return;
      setContactLoadingId(orderId);
      try {
        const idToken = await user.getIdToken();
        const contact = await fetchOrderCustomerContact({ orderId, idToken });
        setContactMap((prev) => ({ ...prev, [orderId]: contact }));
      } catch (err: unknown) {
        showToast(
          err instanceof Error ? err.message : "Unable to load customer contact",
          "error"
        );
      } finally {
        setContactLoadingId(null);
      }
    },
    [user, contactMap, contactLoadingId]
  );

  // Derived chef workloads from active kitchen orders (₹0 extra reads/writes)
  const chefWorkloads = useMemo(() => computeChefWorkloads(orders), [orders]);

  // Filter orders based on Quick Status Pills
  const filteredOrders = orders.filter((order) => {
    if (statusFilter === "all") return true;
    if (statusFilter === "delayed") {
      if (order.status !== "preparing") return false;
      const startTimeMs = (order.acceptedAt as { toMillis?: () => number })?.toMillis
        ? (order.acceptedAt as { toMillis: () => number }).toMillis()
        : (order.createdAt as { toMillis?: () => number })?.toMillis
          ? (order.createdAt as { toMillis: () => number }).toMillis()
          : Date.now();
      return Math.floor((Date.now() - startTimeMs) / (1000 * 60)) >= 15;
    }
    return order.status === statusFilter;
  });

  if (loading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="rounded-xl p-4"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <Skeleton className="w-1/2 h-6 rounded mb-4" />
            <Skeleton className="w-full h-32 rounded-lg" />
          </div>
        ))}
      </div>
    );
  }

  if (subscriptionError) {
    return (
      <div className="rounded-xl p-6 border border-red-200 bg-red-50 text-red-700 text-sm font-medium">
        <div className="flex items-center gap-2 font-bold mb-1">
          <AlertCircle className="w-5 h-5" />
          <span>Failed to load kitchen queue</span>
        </div>
        <p>{subscriptionError}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Audio Unlock Banner */}
      {!audioUnlocked && (
        <div className="flex items-center justify-between p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-semibold">
          <div className="flex items-center gap-2">
            <VolumeX className="w-4 h-4 text-amber-400" />
            <span>Audio alert chimes are muted by browser policy. Tap to enable alert sound.</span>
          </div>
          <button
            onClick={handleUnlockAudio}
            className="px-3 py-1.5 rounded-lg bg-amber-500 text-black font-bold hover:bg-amber-400 transition-all"
          >
            <Volume2 className="w-3.5 h-3.5 inline mr-1" /> Enable Audio
          </button>
        </div>
      )}

      {/* Offline Alert Banner */}
      {isOffline && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-red-50 text-red-600 font-semibold border border-red-200">
          <WifiOff className="w-5 h-5" />
          <span>You are offline. Reconnecting...</span>
        </div>
      )}

      {/* Derived Chef Workload Summary (Zero recurring Firestore writes) */}
      {chefWorkloads.length > 0 && (
        <div
          className="flex items-center gap-2 flex-wrap px-3 py-2 rounded-xl border text-xs"
          style={{
            background: isHighContrast ? "#000000" : "var(--surface)",
            borderColor: isHighContrast ? "#facc15" : "var(--border)",
          }}
        >
          <span className="font-bold flex items-center gap-1" style={{ color: isHighContrast ? "#facc15" : "var(--text-secondary)" }}>
            <ChefHat className="w-3.5 h-3.5" /> Active Chef Workload:
          </span>
          {chefWorkloads.map((entry) => (
            <span
              key={entry.chefId}
              className="px-2.5 py-0.5 rounded-full font-semibold"
              style={{
                background: isHighContrast ? "#facc15" : "var(--bg)",
                color: isHighContrast ? "#000000" : "var(--text)",
                border: "1px solid var(--border)",
              }}
            >
              {entry.chefName}: {entry.activeCount}
            </span>
          ))}
        </div>
      )}

      {/* Quick Status Filter Pills (C1 Refinement) */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
        <span className="text-xs font-bold text-text-secondary flex items-center gap-1">
          <Filter className="w-3 h-3 text-accent" /> Filter:
        </span>

        {[
          { key: "all", label: `All (${orders.length})` },
          { key: "paid", label: `New (${orders.filter((o) => o.status === "paid").length})` },
          { key: "preparing", label: `Preparing (${orders.filter((o) => o.status === "preparing").length})` },
          { key: "ready", label: `Ready (${orders.filter((o) => o.status === "ready").length})` },
          {
            key: "delayed",
            label: `Delayed (${
              orders.filter((o) => {
                if (o.status !== "preparing") return false;
                const startMs = (o.acceptedAt as { toMillis?: () => number })?.toMillis
                  ? (o.acceptedAt as { toMillis: () => number }).toMillis()
                  : (o.createdAt as { toMillis?: () => number })?.toMillis
                    ? (o.createdAt as { toMillis: () => number }).toMillis()
                    : Date.now();
                return Math.floor((Date.now() - startMs) / (1000 * 60)) >= 15;
              }).length
            })`,
          },
        ].map((pill) => (
          <button
            key={pill.key}
            onClick={() => setStatusFilter(pill.key)}
            className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
              statusFilter === pill.key
                ? "bg-accent text-white shadow-md shadow-accent/20"
                : "bg-surface border border-surface-border text-text-secondary hover:text-text-primary"
            } ${pill.key === "delayed" && statusFilter === "delayed" ? "bg-amber-500 text-black" : ""}`}
          >
            {pill.key === "delayed" && <AlertTriangle className="w-3 h-3 inline mr-1" />}
            {pill.label}
          </button>
        ))}
      </div>

      {/* Kanban Columns */}
      <div className="flex md:grid md:grid-cols-3 gap-4 overflow-x-auto snap-x snap-mandatory pb-4 scrollbar-none">
        {COLUMNS.map((col) => {
          const colOrders = filteredOrders.filter((o) => o.status === col.key);

          return (
            <div
              key={col.key}
              className={`rounded-xl p-4 flex flex-col h-[calc(100vh-160px)] min-w-[85vw] md:min-w-0 snap-center flex-shrink-0 ${
                isHighContrast ? "bg-black border-2 border-yellow-400" : ""
              }`}
              style={{
                background: isHighContrast ? "#000000" : "var(--surface)",
                border: isHighContrast ? "2px solid #facc15" : "1px solid var(--border)",
              }}
            >
              {/* Column header */}
              <div
                className="flex items-center justify-between mb-4 pb-3 flex-shrink-0"
                style={{ borderBottom: isHighContrast ? "2px solid #facc15" : "1px solid var(--border)" }}
              >
                <div className="flex items-center gap-2">
                  <span style={{ color: col.key === "paid" ? "var(--error)" : "var(--primary)" }}>{col.icon}</span>
                  <h3 className={`font-bold ${isHighContrast ? "text-yellow-400 font-mono text-base" : ""}`}>
                    {col.label}
                  </h3>
                </div>
                <span
                  className="text-xs font-semibold px-2.5 py-1 rounded-full"
                  style={{
                    background: col.key === "paid" ? "rgba(244,67,54,0.15)" : "var(--bg)",
                    color: col.key === "paid" ? "var(--error)" : "var(--text-secondary)",
                  }}
                >
                  {colOrders.length}
                </span>
              </div>

              {/* Empty state */}
              {colOrders.length === 0 && (
                <div className="text-center py-8">
                  <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                    No orders
                  </p>
                </div>
              )}

              {/* Order cards */}
              <div className="space-y-3 overflow-y-auto pr-1 flex-1">
                {colOrders.map((order) => (
                  <KitchenOrderCard
                    key={order.id}
                    order={order}
                    statusColumn={col.key}
                    currentUserId={user?.uid ?? null}
                    isManager={isManager}
                    isTransitioning={transitioningId === order.id}
                    isChefBusy={chefBusyId === order.id}
                    isHighContrast={isHighContrast}
                    revealedContact={contactMap[order.id] ?? null}
                    isContactLoading={contactLoadingId === order.id}
                    onTransition={handleTransition}
                    onChefAction={handleChefAction}
                    onRevealContact={handleRevealContact}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
