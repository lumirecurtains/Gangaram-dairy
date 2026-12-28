"use client";

import { useEffect, useState, useRef, useMemo } from "react";
import type { User } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useRider, useAuth } from "@/lib/contexts";
import { JobCard } from "@/lib/components/driver/JobCard";
import { showToast } from "@/lib/components/common/Toast";
import { Modal } from "@/lib/components/common/Modal";
import { Skeleton } from "@/lib/components/common/Skeleton";
import {
  subscribeToAvailableJobs,
  subscribeToMyDeliveries,
  subscribeToInboundHandoffs,
  claimOrderViaApi,
  confirmPickupViaApi,
  confirmHandoffViaApi,
  cancelHandoffViaApi,
  ClaimOrderApiError,
  DispatchApiError,
  type InboundHandoffOrder,
} from "@/lib/api/driver";
import { fetchOrderCustomerContact, type OrderCustomerContact } from "@/lib/api/kitchen";
import type { DispatchPriorityWeights, Order } from "@/lib/firestoreSchema";
import { resolveOrderCustodyState } from "@/lib/dispatch/handoff";
import {
  DEFAULT_PRIORITY_WEIGHTS,
  compareDispatchPriority,
  compareRiderDeliverySequence,
  computeDispatchPriorityScore,
  resolvePriorityWeights,
} from "@/lib/dispatch/priority";
import { Loader2, Bike, PackageCheck, AlertCircle, WifiOff } from "lucide-react";
import { useRouter } from "next/navigation";

import { DeliveryProofCapture } from "@/lib/components/driver/DeliveryProofCapture";
import { RiderPresenceControl } from "@/lib/components/driver/RiderPresenceControl";

export default function DriverDashboardPage() {
  const { user, claims, loading: authLoading } = useAuth();
  const { riderId, isRider } = useRider();
  const router = useRouter();

  // Authentication Guard
  useEffect(() => {
    if (!authLoading && !user) {
      router.push("/login?redirect=/driver");
    }
  }, [user, authLoading, router]);

  if (authLoading || (user && claims?.sub && claims.sub !== user.uid)) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
      </div>
    );
  }

  if (!user) return null;

  if (!isRider || riderId !== user.uid) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center px-4">
        <AlertCircle className="w-12 h-12 mb-4 text-red-500" />
        <h2 className="text-xl font-bold mb-2">Access Denied</h2>
        <p style={{ color: "var(--text-secondary)" }}>
          Your account does not have rider privileges. Please contact support.
        </p>
      </div>
    );
  }

  const claim = claims?.merchantId;
  const merchantId = typeof claim === "string" && claim.trim() && claim === claim.trim() &&
    !claim.includes("/") && claim !== "." && claim !== ".." ? claim : null;

  // Changing accounts must also discard the old rider's jobs, proof and PIN.
  return <RiderDashboard key={user.uid} user={user} merchantId={merchantId} />;
}

function RiderDashboard({ user, merchantId }: { user: User; merchantId: string | null }) {
  const riderId = user.uid;
  const [activeTab, setActiveTab] = useState<"available" | "my_deliveries" | "handoffs">("available");
  const [queue, setQueue] = useState<{
    merchantId: string;
    jobs: (Order & { id: string })[];
    offline: boolean;
  } | null>(null);
  const currentQueue = queue?.merchantId === merchantId ? queue : null;
  const availableJobs = currentQueue?.jobs ?? [];
  const [myDeliveries, setMyDeliveries] = useState<(Order & { id: string })[]>([]);
  const [loadingDeliveries, setLoadingDeliveries] = useState(true);
  const [deliveriesOffline, setDeliveriesOffline] = useState(false);
  const isOffline = activeTab === "available" ? currentQueue?.offline : deliveriesOffline;
  const hasActiveDeliveries = myDeliveries.some((order) => order.status === "out_for_delivery");
  const [transitioningId, setTransitioningId] = useState<string | null>(null);

  const [pinModalOrderId, setPinModalOrderId] = useState<string | null>(null);
  const [inboundHandoffs, setInboundHandoffs] = useState<InboundHandoffOrder[]>([]);
  const [handoffCodes, setHandoffCodes] = useState<Record<string, string>>({});
  const [deliverFirstOrderId, setDeliverFirstOrderId] = useState<string | null>(null);
  const [priorityWeights, setPriorityWeights] = useState<DispatchPriorityWeights>(
    DEFAULT_PRIORITY_WEIGHTS
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [deliveryPin, setDeliveryPin] = useState("");
  const [submittingPin, setSubmittingPin] = useState(false);
  const [proofImageUri, setProofImageUri] = useState<string | null>(null);
  const completionKey = useRef<string | null>(null);
  const claimKeys = useRef<Record<string, string>>({});
  const [presenceRefreshTick, setPresenceRefreshTick] = useState(0);
  const [contactMap, setContactMap] = useState<Record<string, OrderCustomerContact>>({});
  const [contactLoadingId, setContactLoadingId] = useState<string | null>(null);

  const handleLoadCustomerContact = async (orderId: string) => {
    if (contactMap[orderId] || contactLoadingId === orderId) return;
    setContactLoadingId(orderId);
    try {
      const token = await user.getIdToken();
      const contact = await fetchOrderCustomerContact({ orderId, idToken: token });
      setContactMap((prev) => ({ ...prev, [orderId]: contact }));
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Unable to load customer contact", "error");
    } finally {
      setContactLoadingId(null);
    }
  };

  useEffect(() => {
    setQueue(null);
    if (!merchantId) return;
    return subscribeToAvailableJobs(merchantId, (jobs, offline) => {
      setQueue({ merchantId, jobs, offline });
    });
  }, [merchantId]);

  // Already assigned work is scoped by UID, not by the available-jobs claim.
  useEffect(() => {
    return subscribeToMyDeliveries(riderId, (deliveries, offline) => {
      setMyDeliveries(deliveries);
      setDeliveriesOffline(offline);
      setLoadingDeliveries(false);
    });
  }, [riderId]);

  useEffect(() => {
    return subscribeToInboundHandoffs(riderId, (orders) => {
      setInboundHandoffs(orders);
    });
  }, [riderId]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const db = getFirebaseFirestore();
    return onSnapshot(doc(db, "riderStates", riderId), (snap) => {
      if (!snap.exists()) {
        setDeliverFirstOrderId(null);
        return;
      }
      const val = snap.data()?.deliverFirstOrderId;
      setDeliverFirstOrderId(typeof val === "string" && val.trim() ? val.trim() : null);
    });
  }, [riderId]);

  useEffect(() => {
    let active = true;
    user
      .getIdToken()
      .then((token) =>
        fetch("/api/v1/driver/presence", {
          headers: { Authorization: `Bearer ${token}` },
        })
      )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.priorityWeights) {
          setPriorityWeights(resolvePriorityWeights(data.priorityWeights));
        }
        if (typeof data.presence?.deliverFirstOrderId === "string") {
          setDeliverFirstOrderId(data.presence.deliverFirstOrderId);
        }
      })
      .catch(() => {
        // Fallback safely to DEFAULT_PRIORITY_WEIGHTS
      });
    return () => {
      active = false;
    };
  }, [user, presenceRefreshTick]);

  const sortedAvailableJobs = useMemo(
    () =>
      [...availableJobs].sort((a, b) =>
        compareDispatchPriority(a, b, priorityWeights, nowMs)
      ),
    [availableJobs, priorityWeights, nowMs]
  );

  const sortedMyDeliveries = useMemo(
    () =>
      [...myDeliveries].sort((a, b) =>
        compareRiderDeliverySequence(a, b, deliverFirstOrderId, priorityWeights, nowMs)
      ),
    [myDeliveries, deliverFirstOrderId, priorityWeights, nowMs]
  );

  const handleAcceptJob = async (orderId: string) => {
    if (!merchantId || !availableJobs.some(job => job.id === orderId && job.merchantId === merchantId)) {
      showToast("This job is not available for your assignment.", "error");
      return;
    }

    setTransitioningId(orderId);
    try {
      const token = await user.getIdToken();
      claimKeys.current[orderId] ??= crypto.randomUUID();
      const result = await claimOrderViaApi({
        orderId,
        idToken: token,
        idempotencyKey: claimKeys.current[orderId],
      });
      delete claimKeys.current[orderId];
      setPresenceRefreshTick((tick) => tick + 1);
      showToast(
        result.status === "noop" ? "Job already assigned to you!" : "Job accepted successfully!",
        "success"
      );
      setActiveTab("my_deliveries");
    } catch (err: unknown) {
      if (err instanceof ClaimOrderApiError && err.httpStatus < 500 && err.httpStatus !== 408) {
        delete claimKeys.current[orderId];
      }
      showToast(err instanceof Error ? err.message : "Failed to accept job", "error");
    } finally {
      setTransitioningId(null);
    }
  };

  const handleConfirmPickup = async (orderId: string) => {
    setTransitioningId(orderId);
    try {
      const res = await confirmPickupViaApi(orderId);
      setPresenceRefreshTick((tick) => tick + 1);
      showToast(
        res.status === "noop" ? "Pickup already confirmed." : "Pickup custody confirmed!",
        "success"
      );
    } catch (err: unknown) {
      showToast(
        err instanceof DispatchApiError || err instanceof Error
          ? err.message
          : "Failed to confirm pickup",
        "error"
      );
    } finally {
      setTransitioningId(null);
    }
  };

  const handleConfirmHandoff = async (orderId: string) => {
    const code = (handoffCodes[orderId] ?? "").trim();
    if (code.length !== 4) {
      showToast("Enter the 4-digit handoff code", "error");
      return;
    }
    setTransitioningId(orderId);
    try {
      await confirmHandoffViaApi({ orderId, handoffCode: code });
      setHandoffCodes((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
      setPresenceRefreshTick((tick) => tick + 1);
      showToast("Physical handoff confirmed! Order is now in your active deliveries.", "success");
      setActiveTab("my_deliveries");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to confirm handoff", "error");
    } finally {
      setTransitioningId(null);
    }
  };

  const handleCancelHandoff = async (orderId: string) => {
    setTransitioningId(orderId);
    try {
      await cancelHandoffViaApi({ orderId, reason: "Cancelled from driver app" });
      setPresenceRefreshTick((tick) => tick + 1);
      showToast("Handoff cancelled.", "success");
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to cancel handoff", "error");
    } finally {
      setTransitioningId(null);
    }
  };

  const resetPinModal = (orderId: string | null) => {
    completionKey.current = null;
    setDeliveryPin("");
    setProofImageUri(null);
    setPinModalOrderId(orderId);
  };

  const handleSubmitPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinModalOrderId || submittingPin) return;
    if (deliveryPin.length !== 4 && !proofImageUri) {
      showToast("Please enter a 4-digit PIN or capture delivery proof", "error");
      return;
    }

    setSubmittingPin(true);
    try {
      const token = await user.getIdToken();
      completionKey.current ??= crypto.randomUUID();
      const res = await fetch(`/api/v1/orders/${pinModalOrderId}/delivery/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": completionKey.current,
        },
        body: JSON.stringify({ deliveryPin, proofImageUri }),
      });
      const data = await res.json();
      if (!res.ok) {
        // A timeout or an in-flight replay does not establish whether delivery committed.
        if (res.status < 500 && res.status !== 408 && data.error !== "Request already processing") {
          completionKey.current = null;
        }
        throw new Error(data.error || "Failed to verify PIN");
      }
      if (data.success !== true || data.orderId !== pinModalOrderId || data.currentStatus !== "delivered") {
        throw new Error("Delivery could not be confirmed. Please retry.");
      }
      if (proofImageUri && !data.proofUploaded) {
        showToast("Delivery completed, but the proof upload failed. Please contact support.", "warning");
      } else {
        showToast("Delivery successfully completed!", "success");
      }
      setPresenceRefreshTick((tick) => tick + 1);
      resetPinModal(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to complete delivery", "error");
    } finally {
      setSubmittingPin(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto flex flex-col h-full">
      {/* Network Status */}
      {isOffline && (
        <div className="flex items-center gap-2 p-3 mb-4 rounded-lg bg-red-50 text-red-600 font-semibold border border-red-200">
          <WifiOff className="w-5 h-5" />
          <span>You are offline. Reconnecting...</span>
        </div>
      )}

      {/* Rider Availability Presence */}
      <RiderPresenceControl
        user={user}
        merchantId={merchantId}
        hasActiveDeliveries={hasActiveDeliveries}
        loadingDeliveries={loadingDeliveries}
        refreshTrigger={presenceRefreshTick}
      />

      {/* Tabs */}
      <div className="flex bg-[var(--surface)] p-1 rounded-xl border border-[var(--border)] mb-6 shadow-sm">
        <button
          onClick={() => setActiveTab("available")}
          className={`flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-lg text-sm font-semibold transition-all ${
            activeTab === "available" ? "shadow-md" : ""
          }`}
          style={{
            background: activeTab === "available" ? "var(--bg)" : "transparent",
            color: activeTab === "available" ? "var(--primary)" : "var(--text-secondary)",
          }}
        >
          <Bike className="w-4 h-4" />
          Available Jobs
          {availableJobs.length > 0 && (
            <span
              className="px-2 py-0.5 rounded-full text-xs"
              style={{ background: "var(--primary)", color: "white" }}
            >
              {availableJobs.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveTab("my_deliveries")}
          className={`flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-lg text-sm font-semibold transition-all ${
            activeTab === "my_deliveries" ? "shadow-md" : ""
          }`}
          style={{
            background: activeTab === "my_deliveries" ? "var(--bg)" : "transparent",
            color: activeTab === "my_deliveries" ? "var(--primary)" : "var(--text-secondary)",
          }}
        >
          <PackageCheck className="w-4 h-4" />
          My Deliveries
          {myDeliveries.length > 0 && (
            <span
              className="px-2 py-0.5 rounded-full text-xs"
              style={{ background: "var(--border)", color: "var(--text)" }}
            >
              {myDeliveries.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveTab("handoffs")}
          className={`flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-lg text-sm font-semibold transition-all ${
            activeTab === "handoffs" ? "shadow-md" : ""
          }`}
          style={{
            background: activeTab === "handoffs" ? "var(--bg)" : "transparent",
            color: activeTab === "handoffs" ? "var(--primary)" : "var(--text-secondary)",
          }}
        >
          <Bike className="w-4 h-4" />
          Handoffs
          {inboundHandoffs.length > 0 && (
            <span
              className="px-2 py-0.5 rounded-full text-xs bg-amber-600 text-white"
            >
              {inboundHandoffs.length}
            </span>
          )}
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto pb-6 space-y-4">
        {activeTab === "available" && (
          <>
            {!merchantId ? (
              <p className="text-center py-16" style={{ color: "var(--text-secondary)" }}>
                A restaurant assignment is required to see available jobs. Check My Deliveries for assigned orders.
              </p>
            ) : !currentQueue ? (
              <div className="space-y-4">
                <Skeleton className="w-full h-40 rounded-xl" />
                <Skeleton className="w-full h-40 rounded-xl" />
              </div>
            ) : availableJobs.length === 0 ? (
              <div className="text-center py-16">
                <Bike
                  className="w-12 h-12 mx-auto mb-3 opacity-30"
                  style={{ color: "var(--text-secondary)" }}
                />
                <p className="font-medium text-lg">No available jobs</p>
                <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
                  Waiting for kitchen to prepare orders...
                </p>
              </div>
            ) : (
              sortedAvailableJobs.map((order) => {
                const score = computeDispatchPriorityScore(order, nowMs, priorityWeights);
                return (
                <JobCard
                  key={order.id}
                  orderId={order.id}
                  status={order.status}
                  items={order.items}
                  grandTotal={order.grandTotal}
                  deliveryAddress={order.deliveryAddress}
                  deliveryFee={order.deliveryFee}
                  createdAt={order.createdAt as any}
                  updatedAt={(order as any).updatedAt}
                  riderId={order.riderId}
                  assignedChefName={order.assignedChefName ?? null}
                  currentUserId={riderId}
                  isMyJob={false}
                  priorityTier={score.tier}
                  readyWaitMin={score.metrics.readyWaitMin}
                  readyWaitSeverity={score.metrics.readyWaitSeverity}
                  prepDelayMin={score.metrics.prepDelayMin}
                  prepDelaySeverity={score.metrics.prepDelaySeverity}
                  onAccept={() => handleAcceptJob(order.id)}
                  isTransitioning={transitioningId === order.id}
                />
                );
              })
            )}
          </>
        )}

        {activeTab === "my_deliveries" && (
          <>
            {loadingDeliveries ? (
              <div className="space-y-4">
                <Skeleton className="w-full h-40 rounded-xl" />
                <Skeleton className="w-full h-40 rounded-xl" />
              </div>
            ) : myDeliveries.length === 0 ? (
              <div className="text-center py-16">
                <PackageCheck
                  className="w-12 h-12 mx-auto mb-3 opacity-30"
                  style={{ color: "var(--text-secondary)" }}
                />
                <p className="font-medium text-lg">No active deliveries</p>
                <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
                  {merchantId ? "Accept a job from the Available tab to start earning." : "Contact support for a restaurant assignment."}
                </p>
              </div>
            ) : (
              sortedMyDeliveries.map((order) => {
                const score = computeDispatchPriorityScore(order, nowMs, priorityWeights);
                return (
                <JobCard
                  key={order.id}
                  orderId={order.id}
                  status={order.status}
                  items={order.items}
                  grandTotal={order.grandTotal}
                  deliveryAddress={order.deliveryAddress}
                  deliveryFee={order.deliveryFee}
                  createdAt={order.createdAt as any}
                  updatedAt={(order as any).updatedAt}
                  customerPhone={contactMap[order.id]?.customerPhone ?? null}
                  contactLoaded={Boolean(contactMap[order.id])}
                  isContactLoading={contactLoadingId === order.id}
                  onLoadCustomerContact={() => handleLoadCustomerContact(order.id)}
                  riderId={order.riderId}
                  assignedChefName={order.assignedChefName ?? null}
                  currentUserId={riderId}
                  isMyJob={true}
                  custodyState={resolveOrderCustodyState(order as unknown as Record<string, unknown>)}
                  priorityTier={score.tier}
                  isDeliverFirst={
                    order.status === "out_for_delivery" && deliverFirstOrderId === order.id
                  }
                  readyWaitMin={score.metrics.readyWaitMin}
                  readyWaitSeverity={score.metrics.readyWaitSeverity}
                  prepDelayMin={score.metrics.prepDelayMin}
                  prepDelaySeverity={score.metrics.prepDelaySeverity}
                  onConfirmPickup={() => handleConfirmPickup(order.id)}
                  onMarkDelivered={() => resetPinModal(order.id)}
                  isTransitioning={transitioningId === order.id}
                />
                );
              })
            )}
          </>
        )}

        {activeTab === "handoffs" && (
          <>
            {inboundHandoffs.length === 0 ? (
              <div className="text-center py-16">
                <Bike
                  className="w-12 h-12 mx-auto mb-3 opacity-30"
                  style={{ color: "var(--text-secondary)" }}
                />
                <p className="font-medium text-lg">No inbound handoffs</p>
                <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
                  Physical delivery handoffs assigned to you by Dispatch will appear here.
                </p>
              </div>
            ) : (
              inboundHandoffs.map((order) => (
                <div
                  key={order.id}
                  className="rounded-2xl p-5 border shadow-sm space-y-4"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider bg-amber-100 text-amber-800">
                        Inbound Physical Handoff
                      </span>
                      <h3 className="font-bold text-lg mt-1 font-mono">
                        #{order.id.slice(-6).toUpperCase()}
                      </h3>
                      <p className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
                        {order.deliveryAddress?.flat}, {order.deliveryAddress?.street},{" "}
                        {order.deliveryAddress?.city}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold">₹{order.grandTotal}</p>
                      <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                        {(order.items ?? []).length} item(s)
                      </p>
                    </div>
                  </div>

                  {order.handoff?.reason && (
                    <p className="text-xs px-3 py-2 rounded-lg bg-amber-50 text-amber-900 border border-amber-200">
                      Reason: {order.handoff.reason}
                    </p>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      maxLength={4}
                      value={handoffCodes[order.id] ?? ""}
                      onChange={(e) =>
                        setHandoffCodes((prev) => ({
                          ...prev,
                          [order.id]: e.target.value.replace(/\D/g, ""),
                        }))
                      }
                      placeholder="4-digit handoff code"
                      className="flex-1 px-3 py-2.5 rounded-xl border text-sm font-mono outline-none"
                      style={{
                        background: "var(--bg)",
                        borderColor: "var(--border)",
                        color: "var(--text)",
                      }}
                    />
                    <button
                      onClick={() => handleConfirmHandoff(order.id)}
                      disabled={
                        transitioningId === order.id ||
                        (handoffCodes[order.id] ?? "").length !== 4
                      }
                      className="px-4 py-2.5 rounded-xl font-bold text-sm text-white disabled:opacity-50 flex items-center justify-center gap-2"
                      style={{ background: "var(--primary-fill)" }}
                    >
                      {transitioningId === order.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        "Confirm Handshake"
                      )}
                    </button>
                    <button
                      onClick={() => handleCancelHandoff(order.id)}
                      disabled={transitioningId === order.id}
                      className="px-3 py-2.5 rounded-xl font-semibold text-sm border hover:bg-red-50 text-red-700 disabled:opacity-50"
                      style={{ borderColor: "var(--border)" }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ))
            )}
          </>
        )}
      </div>

      {/* PIN Verification Modal */}
      {pinModalOrderId && (
        <Modal
          isOpen={true}
          onClose={() => { if (!submittingPin) resetPinModal(null); }}
          title="Verify Delivery PIN"
        >
          <form onSubmit={handleSubmitPin} className="space-y-6">
            <div className="text-center">
              <p style={{ color: "var(--text-secondary)" }}>
                Ask the customer for the 4-digit PIN to confirm delivery.
              </p>
            </div>
            
            <div className="flex justify-center">
              <input
                type="text"
                maxLength={4}
                value={deliveryPin}
                disabled={submittingPin}
                onChange={(e) => {
                  const pin = e.target.value.replace(/\D/g, "");
                  if (pin !== deliveryPin) completionKey.current = null;
                  setDeliveryPin(pin);
                }}
                className="text-center text-4xl tracking-widest font-mono font-bold w-48 py-4 rounded-xl outline-none transition-all"
                style={{
                  background: "var(--bg)",
                  border: "2px solid var(--border)",
                  color: "var(--text)",
                }}
                placeholder="••••"
                required={!proofImageUri}
                autoFocus
              />
            </div>

            <div className="border-t pt-4" style={{ borderColor: "var(--border)" }}>
              <p className="text-sm font-semibold mb-3 text-center" style={{ color: "var(--text-secondary)" }}>
                Or Capture Delivery Proof (Fallback)
              </p>
              <DeliveryProofCapture
                onCapture={(uri) => {
                  completionKey.current = null;
                  setProofImageUri(uri);
                }}
                disabled={submittingPin}
              />
            </div>

            <button
              type="submit"
              disabled={submittingPin || (deliveryPin.length !== 4 && !proofImageUri)}
              className="w-full py-4 rounded-xl font-bold text-white transition-all hover:scale-[1.02] active:scale-95 disabled:opacity-50 disabled:hover:scale-100 flex items-center justify-center gap-2"
              style={{ background: "var(--primary-fill)" }}
            >
              {submittingPin ? (
                <><Loader2 className="w-5 h-5 animate-spin" /> Verifying...</>
              ) : (
                "Complete Delivery"
              )}
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}
