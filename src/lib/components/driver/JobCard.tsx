import { IndianRupee, MapPin, Clock, Bike, ChevronRight, Loader2, Phone, MessageSquare, AlertTriangle, PackageCheck, ChefHat } from "lucide-react";
import type { OrderCustodyState, OrderPriorityTier } from "@/lib/firestoreSchema";

interface JobCardOrderItem {
  name: string;
  qty: number;
}

interface JobCardProps {
  orderId: string;
  status: string;
  items: JobCardOrderItem[];
  grandTotal: number;
  deliveryAddress: { flat: string; street: string; city: string };
  deliveryFee: number;
  createdAt: { toDate?: () => Date; toMillis?: () => number };
  updatedAt?: { toDate?: () => Date; toMillis?: () => number };
  customerPhone?: string | null;
  contactLoaded?: boolean;
  isContactLoading?: boolean;
  onLoadCustomerContact?: () => void;
  riderId: string | null;
  assignedChefName?: string | null;
  currentUserId: string;
  isMyJob: boolean;
  custodyState?: OrderCustodyState | null;
  priorityTier?: OrderPriorityTier;
  isDeliverFirst?: boolean;
  readyWaitMin?: number;
  readyWaitSeverity?: "normal" | "warn" | "critical";
  prepDelayMin?: number;
  prepDelaySeverity?: "normal" | "warn";
  onAccept?: () => void;
  onConfirmPickup?: () => void;
  onMarkDelivered?: () => void;
  onViewInvoice?: () => void;
  isTransitioning: boolean;
}

export function JobCard({
  orderId,
  status,
  items,
  grandTotal,
  deliveryAddress,
  deliveryFee,
  createdAt,
  updatedAt,
  customerPhone,
  contactLoaded = false,
  isContactLoading = false,
  onLoadCustomerContact,
  riderId,
  assignedChefName = null,
  currentUserId,
  isMyJob,
  custodyState,
  priorityTier,
  isDeliverFirst,
  readyWaitMin = 0,
  readyWaitSeverity = "normal",
  prepDelayMin = 0,
  prepDelaySeverity = "normal",
  onAccept,
  onConfirmPickup,
  onMarkDelivered,
  onViewInvoice,
  isTransitioning,
}: JobCardProps) {
  const isAvailable = status === "ready" && !riderId;
  const isMyDelivery = status === "out_for_delivery" && riderId === currentUserId;
  const isCompleted = status === "delivered" && riderId === currentUserId;

  // Calculate Transit SLA Elapsed Time for active deliveries
  const transitStartMs = updatedAt?.toMillis
    ? updatedAt.toMillis()
    : createdAt?.toMillis
    ? createdAt.toMillis()
    : Date.now();
  const elapsedTransitMinutes = Math.floor((Date.now() - transitStartMs) / (1000 * 60));
  const isTransitDelayed = isMyDelivery && elapsedTransitMinutes >= 20;

  return (
    <div
      className={`rounded-xl p-4 transition-all duration-200 ${
        isMyDelivery ? "border-2" : ""
      } ${isAvailable ? "hover:-translate-y-0.5 hover:shadow-md" : ""}`}
      style={{
        background: "var(--surface)",
        borderColor: isTransitDelayed
          ? "rgba(255, 152, 0, 0.9)"
          : isMyDelivery
          ? "var(--primary)"
          : "var(--border)",
        opacity: isCompleted ? 0.7 : 1,
      }}
    >
      {/* Order header */}
      <div className="flex items-start justify-between mb-3">
        <div className="flex items-center gap-2">
          <Bike className="w-5 h-5" style={{ color: "var(--primary)" }} />
          <div>
            <p className="font-bold text-base">
              #{orderId.slice(-8).toUpperCase()}
            </p>
            {createdAt?.toDate && (
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                <Clock className="w-3 h-3 inline mr-0.5" />
                {createdAt.toDate().toLocaleTimeString("en-IN", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
            )}
          </div>
        </div>
        <span className="font-bold text-lg flex items-center" style={{ color: "var(--accent)" }}>
          <IndianRupee className="w-4 h-4" />
          {grandTotal}
        </span>
      </div>

      {/* Items summary */}
      <div className="space-y-0.5 mb-3">
        {items.slice(0, 3).map((item, idx) => (
          <p key={idx} className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {item.name} &times; {item.qty}
          </p>
        ))}
        {items.length > 3 && (
          <p className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            +{items.length - 3} more items
          </p>
        )}
      </div>

      {/* Responsible Chef Visibility (KIT-012 — Zero Customer PII) */}
      {assignedChefName && (
        <div
          className="flex items-center gap-1.5 text-xs font-medium mb-3 px-2.5 py-1.5 rounded-lg border"
          style={{
            background: "var(--bg)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          <ChefHat className="w-3.5 h-3.5 flex-shrink-0" style={{ color: "var(--primary)" }} />
          <span>Prepared by: {assignedChefName}</span>
        </div>
      )}

      {/* Delivery address */}
      {deliveryAddress && (
        <div className="flex items-start gap-1.5 text-sm mb-3" style={{ color: "var(--text-secondary)" }}>
          <MapPin className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <a
            href={`https://maps.google.com/?q=${encodeURIComponent(`${deliveryAddress.flat}, ${deliveryAddress.street}, ${deliveryAddress.city}`)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:underline transition-colors"
            style={{ color: "var(--primary)" }}
          >
            {deliveryAddress.flat}, {deliveryAddress.street}, {deliveryAddress.city}
          </a>
        </div>
      )}

      {/* Quick Customer Contact Actions — Strictly Assigned Deliveries Only, Zero Dummy Fallback */}
      {isMyDelivery && (
        <div className="mb-3">
          {customerPhone ? (
            <div className="flex items-center gap-2">
              <a
                href={`tel:${customerPhone}`}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 hover:bg-emerald-500/20 transition-all"
              >
                <Phone className="w-3.5 h-3.5" /> Call Customer
              </a>
              <a
                href={`sms:${customerPhone}`}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold text-sky-400 bg-sky-500/10 border border-sky-500/30 hover:bg-sky-500/20 transition-all"
              >
                <MessageSquare className="w-3.5 h-3.5" /> SMS Customer
              </a>
            </div>
          ) : contactLoaded ? (
            <div
              className="px-3 py-2 rounded-lg text-xs font-medium text-center border"
              style={{
                background: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              Customer phone unavailable
            </div>
          ) : onLoadCustomerContact ? (
            <button
              type="button"
              onClick={onLoadCustomerContact}
              disabled={isContactLoading}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold border transition-all disabled:opacity-60"
              style={{
                background: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
            >
              {isContactLoading ? (
                <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading customer contact...</>
              ) : (
                <><Phone className="w-3.5 h-3.5" /> Contact Customer</>
              )}
            </button>
          ) : null}
        </div>
      )}

      {/* Delivery fee display */}
      {deliveryFee > 0 && (
        <div className="flex items-center justify-between text-sm mb-3 px-3 py-2 rounded-lg" style={{ background: "var(--bg)" }}>
          <span style={{ color: "var(--text-secondary)" }}>Delivery Fee</span>
          <span className="font-semibold flex items-center">
            <IndianRupee className="w-3 h-3" />
            {deliveryFee}
          </span>
        </div>
      )}

      {/* Status badge & Transit SLA Timer (Module C2 Refinement) */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 flex-wrap">
          {isDeliverFirst && (
            <span className="text-xs px-2.5 py-0.5 rounded-full font-extrabold uppercase tracking-wider bg-rose-600 text-white">
              Deliver First
            </span>
          )}
          {priorityTier && priorityTier !== "NORMAL" && (
            <span
              className={`text-xs px-2 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                priorityTier === "URGENT"
                  ? "bg-red-100 text-red-800 border border-red-300"
                  : "bg-amber-100 text-amber-800 border border-amber-300"
              }`}
            >
              {priorityTier}
            </span>
          )}
          <span
            className="text-xs font-semibold px-2.5 py-1 rounded-full"
            style={{
              background: isCompleted
                ? "rgba(0,200,83,0.15)"
                : isMyDelivery
                ? "rgba(255,87,34,0.15)"
                : isAvailable
                ? "rgba(255,179,0,0.15)"
                : "var(--bg)",
              color: isCompleted
                ? "var(--accent)"
                : isMyDelivery
                ? "var(--primary)"
                : isAvailable
                ? "var(--warning)"
                : "var(--text-secondary)",
            }}
          >
            {isCompleted ? "Delivered" : isMyDelivery ? "In Transit" : isAvailable ? "Available" : "Assigned"}
          </span>
          {isMyJob && (
            <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "var(--primary-light)", color: "var(--primary)" }}>
              My Job
            </span>
          )}
          {isMyDelivery && custodyState && (
            <span
              className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                custodyState === "HANDOFF_PENDING"
                  ? "bg-amber-100 text-amber-800"
                  : custodyState === "PICKED_UP_IN_TRANSIT"
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-blue-100 text-blue-800"
              }`}
            >
              {custodyState === "HANDOFF_PENDING"
                ? "Handoff Pending"
                : custodyState === "PICKED_UP_IN_TRANSIT"
                ? "Picked Up"
                : "At Shop"}
            </span>
          )}
          {!isCompleted && readyWaitMin > 0 && (
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                readyWaitSeverity === "critical"
                  ? "bg-red-100 text-red-700"
                  : readyWaitSeverity === "warn"
                  ? "bg-amber-100 text-amber-800"
                  : "bg-gray-100 text-gray-700"
              }`}
            >
              Ready {readyWaitMin}m
            </span>
          )}
          {!isCompleted && prepDelayMin > 0 && prepDelaySeverity === "warn" && (
            <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-orange-100 text-orange-800">
              Prep +{prepDelayMin}m
            </span>
          )}
        </div>

        {/* Transit SLA Timer / Delay Warning */}
        {isMyDelivery && (
          <div className="flex items-center gap-1">
            {isTransitDelayed ? (
              <span className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/40 uppercase">
                <AlertTriangle className="w-3 h-3 text-amber-400" /> {elapsedTransitMinutes}m (SLA Delayed)
              </span>
            ) : (
              <span className="text-xs font-semibold text-text-secondary flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-accent" /> {elapsedTransitMinutes}m in transit
              </span>
            )}
          </div>
        )}
      </div>

      {/* Action buttons */}
      {isAvailable && onAccept && (
        <button
          onClick={onAccept}
          disabled={isTransitioning}
          className="w-full flex items-center justify-center gap-1.5 py-3 rounded-lg text-white font-semibold text-sm transition-all hover:scale-[1.02] active:scale-95 disabled:opacity-60"
          style={{ background: "var(--accent-fill)" }}
        >
          {isTransitioning ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> Accepting...</>
          ) : (
            <><Bike className="w-4 h-4" /> Accept Delivery <ChevronRight className="w-4 h-4" /></>
          )}
        </button>
      )}

      {isMyDelivery && custodyState === "ASSIGNED_AT_SHOP" && onConfirmPickup && (
        <button
          onClick={onConfirmPickup}
          disabled={isTransitioning}
          className="w-full mb-2 flex items-center justify-center gap-1.5 py-2.5 rounded-lg font-semibold text-sm bg-blue-600 text-white transition-all hover:opacity-90 disabled:opacity-60"
        >
          {isTransitioning ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> Confirming Pickup...</>
          ) : (
            <><PackageCheck className="w-4 h-4" /> Confirm Pickup</>
          )}
        </button>
      )}

      {isMyDelivery && custodyState === "HANDOFF_PENDING" && (
        <div className="mb-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs font-medium text-amber-900">
          Physical handoff pending confirmation. Delivery completion is locked until handoff completes or is cancelled.
        </div>
      )}

      {isMyDelivery && onMarkDelivered && custodyState !== "HANDOFF_PENDING" && (
        <button
          onClick={onMarkDelivered}
          disabled={isTransitioning}
          className="w-full flex items-center justify-center gap-1.5 py-3 rounded-lg text-white font-semibold text-sm transition-all hover:scale-[1.02] active:scale-95 disabled:opacity-60"
          style={{ background: "var(--primary-fill)" }}
        >
          {isTransitioning ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> Processing...</>
          ) : (
            <><ChevronRight className="w-4 h-4" /> Mark Delivered</>
          )}
        </button>
      )}

      {isCompleted && onViewInvoice && (
        <button
          onClick={onViewInvoice}
          className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-lg font-semibold text-sm transition-all hover:scale-[1.02]"
          style={{ background: "var(--bg)", color: "var(--text-secondary)", border: "1px solid var(--border)" }}
        >
          View Invoice
        </button>
      )}
    </div>
  );
}
