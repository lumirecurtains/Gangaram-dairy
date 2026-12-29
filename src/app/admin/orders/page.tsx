"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { useAuth } from "@/lib/contexts";
import { Loader2, Bike, RefreshCw, SlidersHorizontal, ShieldAlert, Ban } from "lucide-react";
import { getFirebaseFirestore } from "@/lib/firebase";
import { collection, query, limit, getDocs, orderBy, startAfter } from "firebase/firestore";
import { showToast } from "@/lib/components/common/Toast";
import { ManualDispatchModal } from "@/lib/components/dispatch/ManualDispatchModal";
import {
  fetchDispatchGroupsViaApi,
  reconcileCapacityViaApi,
  updateDispatchGroupViaApi,
} from "@/lib/api/dispatchClient";
import { resolveOrderCustodyState } from "@/lib/dispatch/handoff";
import {
  DEFAULT_PRIORITY_WEIGHTS,
  compareDispatchPriority,
  computeDispatchPriorityScore,
} from "@/lib/dispatch/priority";
import { getAllowedAdminOverrideTargets } from "@/lib/orders/statusTransitions";

type InlineOrderAction =
  | { kind: "override"; orderId: string; currentStatus: string; targetStatus: string }
  | { kind: "force_cancel"; orderId: string; currentStatus: string; reason: string };

export default function AdminOrdersPage() {
  const { user } = useAuth();
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastDoc, setLastDoc] = useState<any>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [merchantFilter, setMerchantFilter] = useState<string>("");
  const [dispatchOrder, setDispatchOrder] = useState<any | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [showGroupPanel, setShowGroupPanel] = useState(false);
  const [groupMerchants, setGroupMerchants] = useState<
    Array<{ merchantId: string; dispatchGroupId: string | null; onboardingStatus: string | null }>
  >([]);
  const [targetMerchantId, setTargetMerchantId] = useState("");
  const [targetGroupId, setTargetGroupId] = useState("");
  const [savingGroup, setSavingGroup] = useState(false);
  const [inlineAction, setInlineAction] = useState<InlineOrderAction | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);

  const loadOrders = useCallback(async (cursor: any = null) => {
    try {
      const db = getFirebaseFirestore();
      let q = query(
        collection(db, "orders"),
        orderBy("createdAt", "desc"),
        limit(50)
      );
      if (cursor) {
        q = query(collection(db, "orders"), orderBy("createdAt", "desc"), startAfter(cursor), limit(50));
      }
      
      const snap = await getDocs(q);
      const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      
      if (cursor) {
        setOrders(prev => [...prev, ...docs]);
      } else {
        setOrders(docs);
      }
      
      setLastDoc(snap.docs[snap.docs.length - 1]);
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDispatchGroups = useCallback(async () => {
    try {
      const res = await fetchDispatchGroupsViaApi();
      setGroupMerchants(res.merchants ?? []);
    } catch {
      // Ignore if token isn't ready yet
    }
  }, []);

  useEffect(() => {
    loadOrders();
    loadDispatchGroups();
  }, [loadOrders, loadDispatchGroups]);

  const handleReconcileCapacity = async () => {
    setReconciling(true);
    try {
      const res = await reconcileCapacityViaApi();
      showToast(
        `Capacity reconciled (${res.scannedCount} scanned, ${res.repairedCount} repaired).`,
        "success"
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to reconcile capacity", "error");
    } finally {
      setReconciling(false);
    }
  };

  const handleSaveDispatchGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetMerchantId.trim()) return;
    setSavingGroup(true);
    try {
      const res = await updateDispatchGroupViaApi({
        merchantId: targetMerchantId.trim(),
        dispatchGroupId: targetGroupId.trim() ? targetGroupId.trim() : null,
      });
      showToast(
        `Updated group for ${res.merchantId} (refreshed ${res.refreshedReadyOrders} ready orders).`,
        "success"
      );
      await Promise.all([loadDispatchGroups(), loadOrders()]);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to update dispatch group", "error");
    } finally {
      setSavingGroup(false);
    }
  };

  const handleConfirmInlineAction = async () => {
    if (!inlineAction || submittingAction) return;
    if (!user) {
      showToast("Admin session required", "error");
      return;
    }

    setSubmittingAction(true);
    try {
      const token = await user.getIdToken();
      if (inlineAction.kind === "override") {
        if (inlineAction.targetStatus === inlineAction.currentStatus) {
          showToast("Choose a different target status", "info");
          setSubmittingAction(false);
          return;
        }
        const res = await fetch("/api/v1/admin/orders/override-status", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            orderId: inlineAction.orderId,
            newStatus: inlineAction.targetStatus,
          }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || "Failed to override status");
        showToast(
          `Order #${inlineAction.orderId.slice(-8)} overridden to ${inlineAction.targetStatus}`,
          "success"
        );
      } else {
        const res = await fetch("/api/v1/admin/orders/force-cancel", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            orderId: inlineAction.orderId,
            reason: inlineAction.reason.trim() || undefined,
          }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || "Failed to force-cancel order");
        showToast(`Order #${inlineAction.orderId.slice(-8)} force-cancelled`, "success");
      }

      setInlineAction(null);
      await loadOrders();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Order action failed", "error");
    } finally {
      setSubmittingAction(false);
    }
  };

  const visibleOrders = orders.filter((o) => {
    if (statusFilter !== "all" && o.status !== statusFilter) return false;
    if (
      merchantFilter.trim() &&
      !String(o.merchantId ?? "").toLowerCase().includes(merchantFilter.trim().toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  return (
    <>
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-6xl mx-auto w-full focus:outline-none scroll-mt-20"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Bike className="w-6 h-6" style={{ color: "var(--primary)" }} aria-hidden="true" />
            Global Order Oversight
          </h1>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowGroupPanel((prev) => !prev)}
              className="min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold border flex items-center gap-1.5"
              style={{ borderColor: "var(--border)", background: "var(--surface)" }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" /> Dispatch Zones
            </button>
            <button
              type="button"
              onClick={handleReconcileCapacity}
              disabled={reconciling}
              className="min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-50"
              style={{ background: "var(--primary-fill)" }}
            >
              {reconciling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              Reconcile Rider Capacity
            </button>
          </div>
        </div>

        {showGroupPanel && (
          <form
            onSubmit={handleSaveDispatchGroup}
            className="p-4 rounded-xl border grid grid-cols-1 md:grid-cols-4 gap-3 items-end mb-4"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div>
              <label className="block text-xs font-semibold mb-1">Merchant</label>
              <input
                type="text"
                list="admin-dispatch-merchants"
                value={targetMerchantId}
                onChange={(e) => setTargetMerchantId(e.target.value)}
                placeholder="e.g. demo-merchant-1"
                className="w-full px-3 py-2 rounded-lg border text-xs font-mono"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              />
              <datalist id="admin-dispatch-merchants">
                {groupMerchants.map((m) => (
                  <option key={m.merchantId} value={m.merchantId}>
                    {m.merchantId} ({m.dispatchGroupId ?? "solo"})
                  </option>
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Dispatch Group ID (blank = solo)</label>
              <input
                type="text"
                value={targetGroupId}
                onChange={(e) => setTargetGroupId(e.target.value)}
                placeholder="e.g. zone-patna-west"
                className="w-full px-3 py-2 rounded-lg border text-xs font-mono"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              />
            </div>
            <button
              type="submit"
              disabled={savingGroup || !targetMerchantId.trim()}
              className="min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold text-white disabled:opacity-50"
              style={{ background: "var(--primary-fill)" }}
            >
              {savingGroup ? "Saving..." : "Update Zone & Refresh Ready Orders"}
            </button>
          </form>
        )}

        <div className="flex flex-wrap gap-3 mb-4">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border text-xs font-semibold"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <option value="all">All Statuses</option>
            <option value="ready">ready</option>
            <option value="out_for_delivery">out_for_delivery</option>
            <option value="preparing">preparing</option>
            <option value="delivered">delivered</option>
            <option value="cancelled">cancelled</option>
          </select>
          <input
            type="text"
            value={merchantFilter}
            onChange={(e) => setMerchantFilter(e.target.value)}
            placeholder="Filter by merchantId..."
            className="px-3 py-2 rounded-lg border text-xs"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          />
        </div>

        {loading ? (
          <div className="flex justify-center p-12"><Loader2 className="w-8 h-8 animate-spin" /></div>
        ) : (
          <>
            <div className="overflow-x-auto rounded-xl border mb-4" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b" style={{ borderColor: "var(--border)", background: "var(--bg)" }}>
                    <th className="p-4 font-semibold text-sm">Order ID</th>
                    <th className="p-4 font-semibold text-sm">Merchant</th>
                    <th className="p-4 font-semibold text-sm">Status</th>
                    <th className="p-4 font-semibold text-sm">Rider / Custody</th>
                    <th className="p-4 font-semibold text-sm">Grand Total</th>
                    <th className="p-4 font-semibold text-sm">Date</th>
                    <th className="p-4 font-semibold text-sm text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(statusFilter === "ready"
                    ? [...visibleOrders].sort((a, b) =>
                        compareDispatchPriority(a, b, DEFAULT_PRIORITY_WEIGHTS)
                      )
                    : visibleOrders
                  ).map((o) => {
                    const custody = resolveOrderCustodyState(o);
                    const canDispatch = o.status === "ready" || o.status === "out_for_delivery";
                    const canForceCancel = o.status !== "cancelled" && o.status !== "delivered" && o.status !== "refunded";
                    const allowedOverrideTargets = getAllowedAdminOverrideTargets(o);
                    const refundAttempt =
                      o.refundAttempt && typeof o.refundAttempt === "object"
                        ? (o.refundAttempt as { providerStatus?: string; providerCoverage?: string })
                        : null;
                    const isPartialRefund = refundAttempt?.providerCoverage === "partial";
                    const isRefundReconcileRequired =
                      !isPartialRefund && refundAttempt?.providerStatus === "reconciliation_required";
                    const isLateCaptureRequired = o.lateCaptureReconciliationRequired === true;
                    const score = computeDispatchPriorityScore(o, Date.now(), DEFAULT_PRIORITY_WEIGHTS);
                    const isInlineOpen = inlineAction?.orderId === o.id;
                    return (
                    <Fragment key={o.id}>
                    <tr className="border-b last:border-0" style={{ borderColor: "var(--border)" }}>
                      <td className="p-4 font-mono text-sm">{o.id.slice(-8)}</td>
                      <td className="p-4 font-mono text-xs">{o.merchantId ?? "—"}</td>
                      <td className="p-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="px-2.5 py-1 rounded-full text-xs font-bold"
                            style={{
                              background: "var(--bg)",
                              color: "var(--text-secondary)",
                              border: "1px solid var(--border)",
                            }}
                          >
                            {o.status}
                          </span>
                          {score.tier !== "NORMAL" && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-bold uppercase ${
                                score.tier === "URGENT"
                                  ? "bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-200"
                                  : "bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200"
                              }`}
                            >
                              {score.tier}
                            </span>
                          )}
                          {(o.status === "ready" || o.status === "out_for_delivery") &&
                            score.metrics.readyWaitMin > 0 && (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                  score.metrics.readyWaitSeverity === "critical"
                                    ? "bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-200"
                                    : score.metrics.readyWaitSeverity === "warn"
                                      ? "bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200"
                                      : "bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
                                }`}
                              >
                                Ready {score.metrics.readyWaitMin}m
                              </span>
                            )}
                          {isPartialRefund && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200">
                              Partial refund — manual accounting required
                            </span>
                          )}
                          {isRefundReconcileRequired && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-200">
                              Refund reconciliation required
                            </span>
                          )}
                          {isLateCaptureRequired && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-200">
                              Late capture — reconciliation required
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-4 text-xs">
                        {o.riderId ? (
                          <div className="space-y-0.5">
                            <div className="font-mono">{o.riderId}</div>
                            {custody && (
                              <span className="inline-block px-2 py-0.5 rounded bg-blue-50 text-blue-800 dark:bg-blue-950/70 dark:text-blue-200 font-semibold text-[11px]">
                                {custody}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span style={{ color: "var(--text-secondary)" }}>Unassigned</span>
                        )}
                      </td>
                      <td className="p-4 font-semibold text-sm">₹{o.grandTotal}</td>
                      <td className="p-4 text-xs" style={{ color: "var(--text-secondary)" }}>
                        {o.createdAt?.toDate?.()?.toLocaleString()}
                      </td>
                      <td className="p-4 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {canDispatch && o.merchantId && (
                            <button
                              type="button"
                              onClick={() => setDispatchOrder(o)}
                              className="min-h-[44px] px-3 py-2 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1"
                              style={{ background: "var(--primary-fill)" }}
                            >
                              <Bike className="w-3.5 h-3.5" aria-hidden="true" /> Dispatch
                            </button>
                          )}
                          {allowedOverrideTargets.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setInlineAction({
                                  kind: "override",
                                  orderId: o.id,
                                  currentStatus: String(o.status || ""),
                                  targetStatus: allowedOverrideTargets[0],
                                })
                              }
                              aria-label={`Override status for order ${o.id.slice(-8)}`}
                              className="min-h-[44px] px-3 py-2 rounded-lg text-xs font-semibold border inline-flex items-center gap-1 hover:opacity-85"
                              style={{
                                background: "var(--bg)",
                                borderColor: "var(--border)",
                                color: "var(--text)",
                              }}
                            >
                              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" /> Override
                            </button>
                          )}
                          {canForceCancel && (
                            <button
                              type="button"
                              onClick={() =>
                                setInlineAction({
                                  kind: "force_cancel",
                                  orderId: o.id,
                                  currentStatus: String(o.status || ""),
                                  reason: "",
                                })
                              }
                              aria-label={`Force cancel order ${o.id.slice(-8)}`}
                              className="min-h-[44px] px-3 py-2 rounded-lg text-xs font-semibold border inline-flex items-center gap-1 hover:opacity-85"
                              style={{
                                background: "var(--error-light)",
                                borderColor: "var(--error)",
                                color: "var(--error)",
                              }}
                            >
                              <Ban className="w-3.5 h-3.5" aria-hidden="true" /> Force Cancel
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isInlineOpen && inlineAction && (
                      <tr className="border-b" style={{ borderColor: "var(--border)", background: "var(--bg)" }}>
                        <td colSpan={7} className="p-4">
                          {inlineAction.kind === "override" ? (
                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                              <div className="space-y-1">
                                <p className="text-xs font-bold">
                                  Confirm Status Override — Order #{o.id.slice(-8)}
                                </p>
                                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                                  Current status: <strong>{inlineAction.currentStatus}</strong>. Overriding from active delivery releases rider capacity atomically.
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <label className="sr-only" htmlFor={`override-status-${o.id}`}>
                                  New order status
                                </label>
                                <select
                                  id={`override-status-${o.id}`}
                                  value={inlineAction.targetStatus}
                                  disabled={submittingAction}
                                  onChange={(e) =>
                                    setInlineAction({
                                      ...inlineAction,
                                      targetStatus: e.target.value,
                                    })
                                  }
                                  className="min-h-[44px] px-3 py-2 rounded-lg border text-xs font-semibold"
                                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                                >
                                  {allowedOverrideTargets.map((st) => (
                                    <option key={st} value={st}>
                                      {st}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={submittingAction}
                                  onClick={() => setInlineAction(null)}
                                  className="min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold border"
                                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    submittingAction ||
                                    inlineAction.targetStatus === inlineAction.currentStatus
                                  }
                                  onClick={() => void handleConfirmInlineAction()}
                                  className="min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 disabled:opacity-50"
                                  style={{ background: "var(--primary-fill)" }}
                                >
                                  {submittingAction && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                                  Confirm Override
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                              <div className="space-y-1 flex-1">
                                <p className="text-xs font-bold" style={{ color: "var(--error)" }}>
                                  Confirm Force Cancellation — Order #{o.id.slice(-8)}
                                </p>
                                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                                  Cancels the order immediately, releases any assigned rider capacity, rolls back coupon usage, and notifies the customer.
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <input
                                  type="text"
                                  value={inlineAction.reason}
                                  disabled={submittingAction}
                                  onChange={(e) =>
                                    setInlineAction({
                                      ...inlineAction,
                                      reason: e.target.value,
                                    })
                                  }
                                  placeholder="Cancellation reason (optional)"
                                  aria-label="Cancellation reason"
                                  className="min-h-[44px] px-3 py-2 rounded-lg border text-xs w-56"
                                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                                />
                                <button
                                  type="button"
                                  disabled={submittingAction}
                                  onClick={() => setInlineAction(null)}
                                  className="min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold border"
                                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={submittingAction}
                                  onClick={() => void handleConfirmInlineAction()}
                                  className="min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 disabled:opacity-50"
                                  style={{ background: "var(--error-fill)" }}
                                >
                                  {submittingAction && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                                  Confirm Force Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                  })}
                </tbody>
              </table>
            </div>
            
            {orders.length >= 50 && (
              <button 
                type="button"
                onClick={() => loadOrders(lastDoc)}
                className="w-full min-h-[44px] py-3 rounded-lg font-bold transition-all border bg-[var(--surface)] border-[var(--border)] text-[var(--text)] hover:opacity-90"
              >
                Load More Orders
              </button>
            )}
          </>
        )}
      </main>
      {dispatchOrder && (
        <ManualDispatchModal
          order={dispatchOrder}
          isSuperAdmin={true}
          onClose={() => setDispatchOrder(null)}
          onCompleted={() => loadOrders()}
        />
      )}
    </>
  );
}
