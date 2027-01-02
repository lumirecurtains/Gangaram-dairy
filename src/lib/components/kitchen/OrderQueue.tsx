import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { Order, OrderStatus } from "../../firestoreSchema";
import {
  subscribeToActiveOrders,
  transitionOrderStatus,
  updateChefOwnership,
  fetchOrderCustomerContact,
  fetchKitchenRiderLabels,
  fetchKitchenBranchIdentity,
  KitchenApiError,
  type OrderCustomerContact,
} from "../../api/kitchen";
import { confirmPickupViaApi } from "@/lib/api/dispatchClient";
import { resolveOrderCustodyState } from "@/lib/dispatch/handoff";
import {
  DEFAULT_PRIORITY_WEIGHTS,
  compareDispatchPriority,
  computeDispatchPriorityScore,
} from "@/lib/dispatch/priority";
import { downloadKotPdf } from "@/lib/kitchen/kotPdf";
import { useMerchant } from "../../contexts/MerchantContext";
import { useAuth } from "../../contexts/AuthContext";
import { showToast } from "../common/Toast";
import { Skeleton } from "../common/Skeleton";
import { KitchenOrderCard, type KitchenColumnKey } from "./KitchenOrderCard";
import {
  chimeManager,
  createIncomingOrderAlertTracker,
} from "@/lib/audio/chimeManager";
import { computeChefWorkloads } from "@/lib/kitchen/chefOwnership";
import {
  AlertCircle,
  CookingPot,
  Package,
  Bike,
  WifiOff,
  Volume2,
  VolumeX,
  Filter,
  AlertTriangle,
  ChefHat,
} from "lucide-react";

const COLUMNS: { key: KitchenColumnKey; label: string; icon: React.ReactNode }[] = [
  { key: "paid", label: "New Orders", icon: <AlertCircle className="w-4 h-4" /> },
  { key: "preparing", label: "Preparing", icon: <CookingPot className="w-4 h-4" /> },
  { key: "ready", label: "Ready", icon: <Package className="w-4 h-4" /> },
  { key: "awaiting_pickup", label: "Awaiting Pickup", icon: <Bike className="w-4 h-4" /> },
];

export function isAwaitingPickupAtShop(order: Pick<Order, "status" | "custodyState" | "pickupConfirmedAt" | "handoff">): boolean {
  return (
    order.status === "out_for_delivery" &&
    resolveOrderCustodyState(order as unknown as Record<string, unknown>) === "ASSIGNED_AT_SHOP"
  );
}

interface OrderQueueProps {
  isHighContrast?: boolean;
}

export function OrderQueue({ isHighContrast = false }: OrderQueueProps) {
  const { merchantId } = useMerchant();
  const { user, claims, claimsReady } = useAuth();
  const isManager = Boolean(claimsReady && (claims?.hotel_admin || claims?.super_admin));

  const [orders, setOrders] = useState<(Order & { id: string })[]>([]);
  const [loading, setLoading] = useState(true);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [transitioningId, setTransitioningId] = useState<string | null>(null);
  const [chefBusyId, setChefBusyId] = useState<string | null>(null);
  const [handoverBusyId, setHandoverBusyId] = useState<string | null>(null);
  const [contactMap, setContactMap] = useState<Record<string, OrderCustomerContact>>({});
  const [contactLoadingId, setContactLoadingId] = useState<string | null>(null);
  const [riderLabels, setRiderLabels] = useState<Record<string, string>>({});
  const [branchName, setBranchName] = useState<string | null>(null);

  // Client-side live timer tick (30s interval, zero Firestore reads/writes)
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Guard against rapid duplicate clicks before state re-renders
  const inFlightStatusRef = useRef<Set<string>>(new Set());
  const inFlightChefRef = useRef<Set<string>>(new Set());
  const inFlightHandoverRef = useRef<Set<string>>(new Set());
  const statusIdemKeysRef = useRef<Record<string, string>>({});
  const riderRefreshAttemptedRef = useRef<Set<string>>(new Set());

  // Audio Chime & Filter State (KIT-014 / KIT-015)
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [audioMuted, setAudioMuted] = useState<boolean>(() => chimeManager.getIsMuted());
  const alertTrackerRef = useRef(createIncomingOrderAlertTracker());

  useEffect(() => {
    setAudioUnlocked(chimeManager.getIsUnlocked());
    setAudioMuted(chimeManager.getIsMuted());
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const handleUnlockAudio = async () => {
    const success = await chimeManager.unlockAudioAsync();
    setAudioUnlocked(success);
    if (success) {
      chimeManager.setMuted(false);
      setAudioMuted(false);
      chimeManager.playIncomingOrderChime(1);
      showToast("Audio alert chimes enabled!", "success");
    } else {
      showToast("Browser blocked audio autoplay. Tap again to enable.", "error");
    }
  };

  const handleToggleMute = async () => {
    if (!audioUnlocked) {
      await handleUnlockAudio();
      return;
    }
    const nextMuted = !audioMuted;
    chimeManager.setMuted(nextMuted);
    setAudioMuted(nextMuted);
    showToast(nextMuted ? "Order chime muted" : "Order chime enabled", "success");
  };

  // Load sanitized branch name (for KOT slips) and rider labels once per session/branch
  useEffect(() => {
    let active = true;
    if (!claimsReady || !user || !merchantId) return;

    const isSuperAdmin = Boolean(claims?.super_admin);
    user
      .getIdToken()
      .then(async (idToken) => {
        const [labels, branchInfo] = await Promise.all([
          fetchKitchenRiderLabels({ idToken, merchantId }),
          fetchKitchenBranchIdentity({
            idToken,
            merchantId: isSuperAdmin ? merchantId : undefined,
          }).catch(() => null),
        ]);
        if (!active) return;
        setRiderLabels(labels);
        if (branchInfo?.name) setBranchName(branchInfo.name);
      })
      .catch(() => {
        // Non-blocking fallback: cards fall back to sanitized Rider #ID label
      });

    return () => {
      active = false;
    };
  }, [user, claimsReady, claims?.super_admin, merchantId]);

  useEffect(() => {
    alertTrackerRef.current.reset();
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

        // Deduplicated order-ID alert: never chimes on initial load or unrelated snapshot updates
        const newlyPaidIds = alertTrackerRef.current.collectNewPaidOrderIds(fetchedOrders);
        if (newlyPaidIds.length > 0 && !chimeManager.getIsMuted()) {
          chimeManager.playIncomingOrderChime(3);
        }
      },
      (err) => {
        setSubscriptionError(err.message || "Unable to load kitchen orders.");
        setLoading(false);
      }
    );

    return () => unsub();
  }, [merchantId]);

  // If a newly assigned rider appears in Awaiting Pickup whose label isn't cached yet, refresh once
  useEffect(() => {
    if (!user || !merchantId) return;
    const unknownRiderIds = orders
      .filter((o) => isAwaitingPickupAtShop(o) && typeof o.riderId === "string" && o.riderId.trim())
      .map((o) => String(o.riderId).trim())
      .filter((rid) => !riderLabels[rid] && !riderRefreshAttemptedRef.current.has(rid));

    if (unknownRiderIds.length === 0) return;
    for (const rid of unknownRiderIds) riderRefreshAttemptedRef.current.add(rid);

    let active = true;
    user
      .getIdToken()
      .then((idToken) => fetchKitchenRiderLabels({ idToken, merchantId }))
      .then((labels) => {
        if (active && Object.keys(labels).length > 0) {
          setRiderLabels((prev) => ({ ...prev, ...labels }));
        }
      })
      .catch(() => {
        // Ignore non-fatal label lookup error
      });

    return () => {
      active = false;
    };
  }, [orders, riderLabels, user, merchantId]);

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

  const handleConfirmHandover = useCallback(
    async (orderId: string) => {
      if (!user) {
        showToast("You must be logged in.", "error");
        return;
      }
      if (inFlightHandoverRef.current.has(orderId)) {
        return;
      }

      inFlightHandoverRef.current.add(orderId);
      setHandoverBusyId(orderId);
      try {
        const res = await confirmPickupViaApi(orderId);
        showToast(
          res.status === "noop"
            ? "Handover already confirmed."
            : "Handed over to rider (pickup confirmed)!",
          "success"
        );
      } catch (err: unknown) {
        showToast(
          err instanceof Error ? err.message : "Failed to confirm handover",
          "error"
        );
      } finally {
        inFlightHandoverRef.current.delete(orderId);
        setHandoverBusyId(null);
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

  const handleDownloadKot = useCallback(
    (order: Order & { id: string }) => {
      try {
        const filename = downloadKotPdf(order, branchName);
        showToast(`Downloaded ${filename}`, "success");
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : "Failed to generate KOT PDF", "error");
      }
    },
    [branchName]
  );

  // Visible Kitchen board orders: paid, preparing, ready, and ASSIGNED_AT_SHOP out_for_delivery
  const boardOrders = useMemo(
    () =>
      orders.filter(
        (order) =>
          order.status === "paid" ||
          order.status === "preparing" ||
          order.status === "ready" ||
          isAwaitingPickupAtShop(order)
      ),
    [orders]
  );

  // Derived chef workloads from active kitchen orders (₹0 extra reads/writes)
  const chefWorkloads = useMemo(() => computeChefWorkloads(boardOrders), [boardOrders]);

  const delayedCount = useMemo(
    () =>
      boardOrders.filter((order) => {
        if (order.status !== "preparing") return false;
        const score = computeDispatchPriorityScore(order, nowMs, DEFAULT_PRIORITY_WEIGHTS);
        return score.metrics.prepDelaySeverity === "warn";
      }).length,
    [boardOrders, nowMs]
  );

  const awaitingPickupCount = useMemo(
    () => boardOrders.filter((order) => isAwaitingPickupAtShop(order)).length,
    [boardOrders]
  );

  // Filter orders based on Quick Status Pills
  const filteredOrders = useMemo(
    () =>
      boardOrders.filter((order) => {
        if (statusFilter === "all") return true;
        if (statusFilter === "awaiting_pickup") return isAwaitingPickupAtShop(order);
        if (statusFilter === "delayed") {
          if (order.status !== "preparing") return false;
          const score = computeDispatchPriorityScore(order, nowMs, DEFAULT_PRIORITY_WEIGHTS);
          return score.metrics.prepDelaySeverity === "warn";
        }
        return order.status === statusFilter;
      }),
    [boardOrders, statusFilter, nowMs]
  );

  if (loading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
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
      {/* Audio Unlock / Mute Control Bar */}
      {!audioUnlocked ? (
        <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-semibold">
          <div className="flex items-center gap-2">
            <VolumeX className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <span>Audio alert chimes require a tap to enable (optional).</span>
          </div>
          <button
            type="button"
            onClick={() => void handleUnlockAudio()}
            className="px-3 py-1.5 rounded-lg bg-amber-500 text-black font-bold hover:bg-amber-400 transition-all whitespace-nowrap"
          >
            <Volume2 className="w-3.5 h-3.5 inline mr-1" /> Enable Audio
          </button>
        </div>
      ) : (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void handleToggleMute()}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border transition-all"
            style={{
              background: isHighContrast ? "#000000" : "var(--surface)",
              borderColor: isHighContrast ? "#facc15" : "var(--border)",
              color: isHighContrast ? "#facc15" : "var(--text-secondary)",
            }}
            aria-label={audioMuted ? "Unmute order chimes" : "Mute order chimes"}
          >
            {audioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            {audioMuted ? "Chime Muted" : "Chime On"}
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
          <span
            className="font-bold flex items-center gap-1"
            style={{ color: isHighContrast ? "#facc15" : "var(--text-secondary)" }}
          >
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

      {/* Quick Status Filter Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
        <span className="text-xs font-bold text-text-secondary flex items-center gap-1">
          <Filter className="w-3 h-3 text-accent" /> Filter:
        </span>

        {[
          { key: "all", label: `All (${boardOrders.length})` },
          { key: "paid", label: `New (${boardOrders.filter((o) => o.status === "paid").length})` },
          {
            key: "preparing",
            label: `Preparing (${boardOrders.filter((o) => o.status === "preparing").length})`,
          },
          { key: "ready", label: `Ready (${boardOrders.filter((o) => o.status === "ready").length})` },
          { key: "awaiting_pickup", label: `Awaiting Pickup (${awaitingPickupCount})` },
          { key: "delayed", label: `Delayed (${delayedCount})` },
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

      {/* 4-Column Kanban (New Orders, Preparing, Ready, Awaiting Pickup) */}
      <div className="flex md:grid md:grid-cols-2 xl:grid-cols-4 gap-4 overflow-x-auto snap-x snap-mandatory pb-4 scrollbar-none">
        {COLUMNS.map((col) => {
          const colOrders = filteredOrders
            .filter((o) =>
              col.key === "awaiting_pickup" ? isAwaitingPickupAtShop(o) : o.status === col.key
            )
            .sort((a, b) => compareDispatchPriority(a, b, DEFAULT_PRIORITY_WEIGHTS, nowMs));

          return (
            <div
              key={col.key}
              className={`rounded-xl p-4 flex flex-col h-[calc(100vh-180px)] min-w-[85vw] md:min-w-0 snap-center flex-shrink-0 ${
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
                  <span style={{ color: col.key === "paid" ? "var(--error)" : "var(--primary)" }}>
                    {col.icon}
                  </span>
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
                    {col.key === "awaiting_pickup" ? "No orders awaiting pickup" : "No orders"}
                  </p>
                </div>
              )}

              {/* Order cards */}
              <div className="space-y-3 overflow-y-auto pr-1 flex-1">
                {colOrders.map((order) => {
                  const priorityScore = computeDispatchPriorityScore(
                    order,
                    nowMs,
                    DEFAULT_PRIORITY_WEIGHTS
                  );
                  const riderId =
                    typeof order.riderId === "string" && order.riderId.trim().length > 0
                      ? order.riderId.trim()
                      : null;
                  const riderLabel = riderId
                    ? (riderLabels[riderId] ?? `Rider #${riderId.slice(-6).toUpperCase()}`)
                    : null;
                  const custodyState =
                    col.key === "awaiting_pickup"
                      ? resolveOrderCustodyState(order as unknown as Record<string, unknown>)
                      : null;

                  return (
                    <KitchenOrderCard
                      key={order.id}
                      order={order}
                      columnKey={col.key}
                      currentUserId={user?.uid ?? null}
                      isManager={isManager}
                      isTransitioning={transitioningId === order.id}
                      isChefBusy={chefBusyId === order.id}
                      isHandoverBusy={handoverBusyId === order.id}
                      isHighContrast={isHighContrast}
                      priorityScore={priorityScore}
                      riderLabel={riderLabel}
                      custodyState={custodyState}
                      revealedContact={contactMap[order.id] ?? null}
                      isContactLoading={contactLoadingId === order.id}
                      onTransition={handleTransition}
                      onChefAction={handleChefAction}
                      onConfirmHandover={handleConfirmHandover}
                      onRevealContact={handleRevealContact}
                      onDownloadKot={handleDownloadKot}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
