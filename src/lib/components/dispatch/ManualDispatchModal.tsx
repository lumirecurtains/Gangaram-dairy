"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/lib/components/common/Modal";
import { showToast } from "@/lib/components/common/Toast";
import {
  assignDispatchViaApi,
  cancelHandoffViaApi,
  confirmHandoffViaApi,
  confirmPickupViaApi,
  fetchDispatchRidersViaApi,
  initiateHandoffViaApi,
  reassignDispatchViaApi,
  unassignDispatchViaApi,
  updateOrderPriorityViaApi,
  type SanitizedDispatchRiderDTO,
} from "@/lib/api/dispatchClient";
import { resolveOrderCustodyState } from "@/lib/dispatch/handoff";
import type { OrderCustodyState, OrderPriorityTier } from "@/lib/firestoreSchema";
import { Loader2, Bike, ShieldAlert, CheckCircle2, XCircle, PackageCheck } from "lucide-react";

export interface DispatchableOrderSummary {
  id: string;
  merchantId: string;
  status: string;
  riderId?: string | null;
  custodyState?: OrderCustodyState | null;
  priorityTier?: OrderPriorityTier;
  handoff?: {
    status: "PENDING" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
    fromRiderId: string;
    toRiderId: string;
    reason?: string;
  } | null;
}

interface ManualDispatchModalProps {
  order: DispatchableOrderSummary;
  isSuperAdmin?: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

export function ManualDispatchModal({
  order,
  isSuperAdmin = false,
  onClose,
  onCompleted,
}: ManualDispatchModalProps) {
  const custody = resolveOrderCustodyState({
    status: order.status,
    riderId: order.riderId ?? null,
    custodyState: order.custodyState ?? null,
    handoff: (order.handoff as never) ?? null,
  });

  const [riders, setRiders] = useState<SanitizedDispatchRiderDTO[]>([]);
  const [loadingRiders, setLoadingRiders] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [includeAll, setIncludeAll] = useState(false);
  const [selectedRiderUid, setSelectedRiderUid] = useState("");
  const [reason, setReason] = useState("");
  const [crossZoneOverride, setCrossZoneOverride] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [issuedHandoffCode, setIssuedHandoffCode] = useState<string | null>(null);
  const [priorityTier, setPriorityTier] = useState<OrderPriorityTier>(
    order.priorityTier ?? "NORMAL"
  );

  useEffect(() => {
    let active = true;
    async function load() {
      setLoadingRiders(true);
      setLoadError(null);
      try {
        const res = await fetchDispatchRidersViaApi(order.merchantId, isSuperAdmin && includeAll);
        if (!active) return;
        setRiders(res.riders);
      } catch (err: unknown) {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : "Failed to load dispatch riders");
      } finally {
        if (active) setLoadingRiders(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [order.merchantId, isSuperAdmin, includeAll]);

  const selectedRider = riders.find((r) => r.riderUid === selectedRiderUid) ?? null;
  const selectableRiders = riders.filter((r) => r.riderUid !== order.riderId);

  const runAction = async (fn: () => Promise<void>) => {
    setSubmitting(true);
    try {
      await fn();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Dispatch action failed", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAssign = () =>
    runAction(async () => {
      if (!selectedRiderUid) throw new Error("Select a rider first");
      await assignDispatchViaApi({
        orderId: order.id,
        riderUid: selectedRiderUid,
        reason: reason.trim() || undefined,
        crossZoneOverride: isSuperAdmin && crossZoneOverride,
      });
      showToast("Rider assigned to order", "success");
      onCompleted();
      onClose();
    });

  const handleReassign = () =>
    runAction(async () => {
      if (!selectedRiderUid) throw new Error("Select a target rider");
      if (reason.trim().length < 5) throw new Error("Reason must be at least 5 characters");
      await reassignDispatchViaApi({
        orderId: order.id,
        toRiderUid: selectedRiderUid,
        reason: reason.trim(),
        crossZoneOverride: isSuperAdmin && crossZoneOverride,
      });
      showToast("Order reassigned before pickup", "success");
      onCompleted();
      onClose();
    });

  const handleUnassign = () =>
    runAction(async () => {
      if (reason.trim().length < 5) throw new Error("Reason must be at least 5 characters");
      await unassignDispatchViaApi({
        orderId: order.id,
        reason: reason.trim(),
      });
      showToast("Order unassigned back to ready", "success");
      onCompleted();
      onClose();
    });

  const handleConfirmPickup = () =>
    runAction(async () => {
      await confirmPickupViaApi(order.id);
      showToast("Order marked as picked up by rider", "success");
      onCompleted();
      onClose();
    });

  const handleInitiateHandoff = () =>
    runAction(async () => {
      if (!selectedRiderUid) throw new Error("Select receiving rider");
      if (reason.trim().length < 5) throw new Error("Handoff reason must be at least 5 characters");
      const res = await initiateHandoffViaApi({
        orderId: order.id,
        toRiderUid: selectedRiderUid,
        reason: reason.trim(),
        crossZoneOverride: isSuperAdmin && crossZoneOverride,
      });
      if (res.handoffCode) {
        setIssuedHandoffCode(res.handoffCode);
        showToast(`Handoff initiated. Share code ${res.handoffCode} with receiving rider.`, "success");
        onCompleted();
      } else {
        showToast("Handoff already pending.", "success");
        onCompleted();
        onClose();
      }
    });

  const handleAdminConfirmHandoff = () =>
    runAction(async () => {
      if (reason.trim().length < 5) {
        throw new Error("Provide custody verification reason (>= 5 chars)");
      }
      await confirmHandoffViaApi({
        orderId: order.id,
        custodyVerifiedReason: reason.trim(),
      });
      showToast("Handoff custody verified and completed", "success");
      onCompleted();
      onClose();
    });

  const handleCancelHandoff = () =>
    runAction(async () => {
      await cancelHandoffViaApi({
        orderId: order.id,
        reason: reason.trim() || "Cancelled by dispatcher",
      });
      showToast("Pending handoff cancelled", "success");
      onCompleted();
      onClose();
    });

  const handleUpdatePriority = (deliverFirst?: boolean) =>
    runAction(async () => {
      if (reason.trim().length < 5) {
        throw new Error("Audit reason must be at least 5 characters");
      }
      await updateOrderPriorityViaApi({
        orderId: order.id,
        priorityTier,
        ...(deliverFirst !== undefined ? { deliverFirst } : {}),
        reason: reason.trim(),
      });
      showToast(
        deliverFirst === true
          ? "Priority & Deliver First updated"
          : deliverFirst === false
            ? "Deliver First cleared"
            : "Order priority tier updated",
        "success"
      );
      onCompleted();
      onClose();
    });

  return (
    <Modal isOpen={true} onClose={() => { if (!submitting) onClose(); }} title={`Dispatch — #${order.id.slice(-6).toUpperCase()}`}>
      <div className="space-y-4">
        <div className="p-3 rounded-xl border bg-[var(--bg)] text-xs space-y-1" style={{ borderColor: "var(--border)" }}>
          <div className="flex justify-between">
            <span style={{ color: "var(--text-secondary)" }}>Order Status:</span>
            <span className="font-bold uppercase">{order.status}</span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: "var(--text-secondary)" }}>Custody State:</span>
            <span className="font-mono font-semibold">{custody ?? "NONE"}</span>
          </div>
          {order.riderId && (
            <div className="flex justify-between">
              <span style={{ color: "var(--text-secondary)" }}>Current Rider:</span>
              <span className="font-mono">{order.riderId}</span>
            </div>
          )}
        </div>

        {issuedHandoffCode && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider">One-Time Handoff Code Issued</p>
            <p className="text-3xl font-mono font-extrabold tracking-widest text-center py-1">
              {issuedHandoffCode}
            </p>
            <p className="text-xs">
              Share this 4-digit code with the receiving rider to confirm physical transfer. It will not be displayed again once you close this modal.
            </p>
            <button
              onClick={onClose}
              className="w-full py-2 rounded-lg font-semibold text-xs bg-amber-900 text-white"
            >
              Done
            </button>
          </div>
        )}

        {!issuedHandoffCode && (
          <>
            {order.status === "out_for_delivery" && custody === "HANDOFF_PENDING" && order.handoff && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
                <p className="font-bold flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" /> Pending Handoff Transfer
                </p>
                <p>From: <span className="font-mono">{order.handoff.fromRiderId}</span></p>
                <p>To: <span className="font-mono">{order.handoff.toRiderId}</span></p>
                {order.handoff.reason && <p>Reason: {order.handoff.reason}</p>}
              </div>
            )}

            {(order.status === "ready" || (order.status === "out_for_delivery" && custody !== "HANDOFF_PENDING")) && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase tracking-wider" style={{ color: "var(--text-secondary)" }}>
                    Select Eligible Rider
                  </label>
                  {isSuperAdmin && (
                    <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeAll}
                        onChange={(e) => {
                          setIncludeAll(e.target.checked);
                          if (!e.target.checked) setCrossZoneOverride(false);
                        }}
                      />
                      <span>Show all zones (Super Admin)</span>
                    </label>
                  )}
                </div>

                {loadingRiders ? (
                  <div className="py-4 flex justify-center">
                    <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--primary)" }} />
                  </div>
                ) : loadError ? (
                  <div className="p-3 rounded-lg bg-red-50 text-red-700 text-xs border border-red-200">
                    {loadError}
                  </div>
                ) : selectableRiders.length === 0 ? (
                  <div className="p-3 rounded-lg bg-[var(--bg)] text-xs border text-center" style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}>
                    No other riders available in this scope.
                  </div>
                ) : (
                  <select
                    value={selectedRiderUid}
                    onChange={(e) => setSelectedRiderUid(e.target.value)}
                    disabled={submitting}
                    className="w-full p-2.5 rounded-xl border text-sm outline-none"
                    style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
                  >
                    <option value="">-- Choose rider --</option>
                    {selectableRiders.map((r) => (
                      <option key={r.riderUid} value={r.riderUid}>
                        {r.label} ({r.presenceState}) — {r.activeOrderCount}/{r.effectiveMaxActiveOrders} active
                        {!r.eligibleForShop ? " [Outside Zone]" : ""}
                      </option>
                    ))}
                  </select>
                )}

                {isSuperAdmin && selectedRider && !selectedRider.eligibleForShop && (
                  <label className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={crossZoneOverride}
                      onChange={(e) => setCrossZoneOverride(e.target.checked)}
                    />
                    <span>Enable Cross-Zone Override for this Super Admin dispatch</span>
                  </label>
                )}
              </div>
            )}

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider mb-1" style={{ color: "var(--text-secondary)" }}>
                Audit Reason {order.status === "ready" ? "(Optional)" : "(Min 5 chars for reassign / unassign / handoff)"}
              </label>
              <input
                type="text"
                value={reason}
                disabled={submitting}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Peak queue balancing / rider breakdown..."
                className="w-full p-2.5 rounded-xl border text-sm outline-none"
                style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
              />
            </div>

            <div className="flex flex-col gap-2 pt-2">
              {order.status === "ready" && !order.riderId && (
                <button
                  onClick={handleAssign}
                  disabled={submitting || !selectedRiderUid}
                  className="w-full py-2.5 rounded-xl text-white font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2"
                  style={{ background: "var(--primary-fill)" }}
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bike className="w-4 h-4" />}
                  Assign Rider
                </button>
              )}

              {order.status === "out_for_delivery" && custody === "ASSIGNED_AT_SHOP" && (
                <>
                  <button
                    onClick={handleConfirmPickup}
                    disabled={submitting}
                    className="w-full py-2.5 rounded-xl bg-blue-600 text-white font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <PackageCheck className="w-4 h-4" />}
                    Mark Handed to Rider (Pickup Confirmed)
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={handleReassign}
                      disabled={submitting || !selectedRiderUid || reason.trim().length < 5}
                      className="py-2.5 rounded-xl text-white font-semibold text-xs disabled:opacity-50"
                      style={{ background: "var(--primary-fill)" }}
                    >
                      Pre-Pickup Reassign
                    </button>
                    <button
                      onClick={handleUnassign}
                      disabled={submitting || reason.trim().length < 5}
                      className="py-2.5 rounded-xl font-semibold text-xs border text-red-600 hover:bg-red-50 disabled:opacity-50"
                      style={{ borderColor: "var(--border)" }}
                    >
                      Unassign to Ready
                    </button>
                  </div>
                </>
              )}

              {order.status === "out_for_delivery" && custody === "PICKED_UP_IN_TRANSIT" && (
                <button
                  onClick={handleInitiateHandoff}
                  disabled={submitting || !selectedRiderUid || reason.trim().length < 5}
                  className="w-full py-2.5 rounded-xl bg-amber-600 text-white font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldAlert className="w-4 h-4" />}
                  Initiate Two-Step Physical Handoff
                </button>
              )}

              {order.status === "out_for_delivery" && custody === "HANDOFF_PENDING" && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={handleAdminConfirmHandoff}
                    disabled={submitting || reason.trim().length < 5}
                    className="py-2.5 rounded-xl bg-emerald-600 text-white font-semibold text-xs disabled:opacity-50 flex items-center justify-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Admin Verify Handoff
                  </button>
                  <button
                    onClick={handleCancelHandoff}
                    disabled={submitting}
                    className="py-2.5 rounded-xl font-semibold text-xs border text-red-600 hover:bg-red-50 disabled:opacity-50 flex items-center justify-center gap-1"
                    style={{ borderColor: "var(--border)" }}
                  >
                    <XCircle className="w-3.5 h-3.5" /> Cancel Handoff
                  </button>
                </div>
              )}

              <div className="mt-2 pt-3 border-t space-y-2" style={{ borderColor: "var(--border)" }}>
                <label className="block text-xs font-bold uppercase tracking-wider" style={{ color: "var(--text-secondary)" }}>
                  Smart Priority &amp; Deliver First (Audit Reason Required)
                </label>
                <div className="flex gap-2">
                  <select
                    value={priorityTier}
                    disabled={submitting}
                    onChange={(e) => setPriorityTier(e.target.value as OrderPriorityTier)}
                    className="px-3 py-2 rounded-xl border text-xs font-semibold outline-none"
                    style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
                  >
                    <option value="NORMAL">NORMAL</option>
                    <option value="HIGH">HIGH</option>
                    <option value="URGENT">URGENT</option>
                  </select>
                  <button
                    onClick={() => handleUpdatePriority(undefined)}
                    disabled={submitting || reason.trim().length < 5}
                    className="flex-1 py-2 px-3 rounded-xl font-semibold text-xs border hover:bg-gray-50 disabled:opacity-50"
                    style={{ borderColor: "var(--border)" }}
                  >
                    Save Priority Tier
                  </button>
                </div>
                {order.status === "out_for_delivery" && order.riderId && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => handleUpdatePriority(true)}
                      disabled={submitting || reason.trim().length < 5}
                      className="py-2 rounded-xl bg-rose-600 text-white font-semibold text-xs disabled:opacity-50"
                    >
                      Mark Deliver First
                    </button>
                    <button
                      onClick={() => handleUpdatePriority(false)}
                      disabled={submitting || reason.trim().length < 5}
                      className="py-2 rounded-xl font-semibold text-xs border hover:bg-gray-50 disabled:opacity-50"
                      style={{ borderColor: "var(--border)" }}
                    >
                      Clear Deliver First
                    </button>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
