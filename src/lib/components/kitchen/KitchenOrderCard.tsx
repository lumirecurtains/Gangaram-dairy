import {
  IndianRupee,
  Clock,
  Loader2,
  ChevronRight,
  AlertTriangle,
  User,
  Phone,
  ChefHat,
  StickyNote,
  Printer,
  Bike,
  PackageCheck,
} from "lucide-react";
import type { Order, OrderCustodyState, OrderStatus } from "../../firestoreSchema";
import type { OrderCustomerContact } from "../../api/kitchen";
import type { DispatchPriorityScore } from "@/lib/dispatch/priority";

export type KitchenColumnKey = "paid" | "preparing" | "ready" | "awaiting_pickup";

interface KitchenOrderCardProps {
  order: Order & { id: string };
  columnKey: KitchenColumnKey;
  currentUserId: string | null;
  isManager: boolean;
  isTransitioning: boolean;
  isChefBusy?: boolean;
  isHandoverBusy?: boolean;
  isHighContrast?: boolean;
  priorityScore?: DispatchPriorityScore;
  riderLabel?: string | null;
  custodyState?: OrderCustodyState | null;
  revealedContact?: OrderCustomerContact | null;
  isContactLoading?: boolean;
  onTransition: (orderId: string, currentStatus: OrderStatus, nextStatus: OrderStatus) => void;
  onChefAction?: (orderId: string, action: "CLAIM" | "RELEASE" | "TAKEOVER") => void;
  onConfirmHandover?: (orderId: string) => void;
  onRevealContact?: (orderId: string) => void;
  onDownloadKot?: (order: Order & { id: string }) => void;
}

export function KitchenOrderCard({
  order,
  columnKey,
  currentUserId,
  isManager,
  isTransitioning,
  isChefBusy = false,
  isHandoverBusy = false,
  isHighContrast = false,
  priorityScore,
  riderLabel = null,
  custodyState = null,
  revealedContact = null,
  isContactLoading = false,
  onTransition,
  onChefAction,
  onConfirmHandover,
  onRevealContact,
  onDownloadKot,
}: KitchenOrderCardProps) {
  const showAccept = columnKey === "paid";
  const showMarkReady = columnKey === "preparing";
  const isAwaitingPickup = columnKey === "awaiting_pickup";
  const nextStatus: OrderStatus | null = showAccept ? "preparing" : showMarkReady ? "ready" : null;
  const isChefEligible = columnKey === "paid" || columnKey === "preparing";

  const assignedChefId =
    typeof order.assignedChefId === "string" && order.assignedChefId.trim().length > 0
      ? order.assignedChefId.trim()
      : null;
  const assignedChefName =
    typeof order.assignedChefName === "string" && order.assignedChefName.trim().length > 0
      ? order.assignedChefName.trim()
      : null;
  const isClaimedByMe = Boolean(assignedChefId && currentUserId && assignedChefId === currentUserId);
  const isClaimedByOther = Boolean(assignedChefId && (!currentUserId || assignedChefId !== currentUserId));

  // Authoritative client-side live elapsed timers (acceptedAt -> paidAt, never createdAt)
  const prepElapsedMin = priorityScore?.metrics.prepElapsedMin ?? 0;
  const readyWaitMin = priorityScore?.metrics.readyWaitMin ?? 0;
  const readyWaitSeverity = priorityScore?.metrics.readyWaitSeverity ?? "normal";
  const priorityTier = priorityScore?.tier ?? "NORMAL";

  const isCriticalDelay = columnKey === "preparing" && prepElapsedMin >= 25;
  const isAmberDelay = columnKey === "preparing" && prepElapsedMin >= 15 && prepElapsedMin < 25;

  const cardBorderColor = isHighContrast
    ? "var(--accent)"
    : isCriticalDelay
      ? "rgba(244, 67, 54, 0.9)"
      : isAmberDelay
        ? "rgba(255, 152, 0, 0.9)"
        : isAwaitingPickup
          ? "rgba(37, 99, 235, 0.85)"
          : showAccept
            ? "var(--error)"
            : "var(--border)";

  const cardBg = isHighContrast
    ? "#000000"
    : isCriticalDelay
      ? "rgba(244, 67, 54, 0.08)"
      : isAmberDelay
        ? "rgba(255, 152, 0, 0.08)"
        : "var(--bg)";

  const customerLabel =
    revealedContact?.customerName ||
    (typeof order.customerName === "string" && order.customerName.trim().length > 0
      ? order.customerName.trim()
      : null);

  return (
    <div
      className={`rounded-xl p-3 transition-all duration-200 border-2 ${
        isCriticalDelay ? "animate-pulse" : ""
      }`}
      style={{
        background: cardBg,
        borderColor: cardBorderColor,
        borderStyle: "solid",
        opacity: isTransitioning || isHandoverBusy ? 0.6 : 1,
      }}
    >
      {/* Order header */}
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <p className={`font-bold text-sm ${isHighContrast ? "text-yellow-400 font-mono text-base" : ""}`}>
              #{order.id.slice(-8).toUpperCase()}
            </p>
            {priorityTier !== "NORMAL" && (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider ${
                  priorityTier === "URGENT"
                    ? "bg-red-600 text-white"
                    : "bg-amber-500 text-black"
                }`}
              >
                {priorityTier}
              </span>
            )}
          </div>
          {customerLabel && (
            <p
              className="text-xs flex items-center gap-1 mt-0.5 font-medium truncate"
              style={{ color: isHighContrast ? "#e2e8f0" : "var(--text-secondary)" }}
            >
              <User className="w-3 h-3 flex-shrink-0" />
              <span className="truncate">{customerLabel}</span>
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {onDownloadKot && (
            <button
              type="button"
              onClick={() => onDownloadKot(order)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold border hover:opacity-80 transition-opacity"
              style={{
                background: isHighContrast ? "#111827" : "var(--surface)",
                borderColor: isHighContrast ? "#facc15" : "var(--border)",
                color: isHighContrast ? "#facc15" : "var(--text-secondary)",
              }}
              title="Download Printable KOT PDF"
              aria-label={`Download KOT PDF for order ${order.id.slice(-8).toUpperCase()}`}
            >
              <Printer className="w-3 h-3" /> KOT
            </button>
          )}
          <span
            className={`font-bold flex items-center text-sm ${isHighContrast ? "text-white text-base" : ""}`}
            style={{ color: isHighContrast ? "#ffffff" : "var(--accent)" }}
          >
            <IndianRupee className="w-3 h-3" />
            {order.grandTotal}
          </span>
        </div>
      </div>

      {/* Authorized On-Demand Customer Contact (Hidden on Awaiting Pickup to minimize PII) */}
      {onRevealContact && !isAwaitingPickup && (
        <div className="mb-2 flex items-center justify-between text-[11px]">
          {revealedContact ? (
            revealedContact.customerPhone ? (
              <a
                href={`tel:${revealedContact.customerPhone}`}
                className="inline-flex items-center gap-1 font-semibold underline"
                style={{ color: isHighContrast ? "#facc15" : "var(--primary)" }}
              >
                <Phone className="w-3 h-3" />
                {revealedContact.customerPhone}
              </a>
            ) : (
              <span style={{ color: isHighContrast ? "#cbd5e1" : "var(--text-secondary)" }}>
                Phone unavailable
              </span>
            )
          ) : (
            <button
              type="button"
              onClick={() => onRevealContact(order.id)}
              disabled={isContactLoading}
              className="inline-flex items-center gap-1 font-semibold hover:underline disabled:opacity-60"
              style={{ color: isHighContrast ? "#facc15" : "var(--text-secondary)" }}
            >
              {isContactLoading ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Phone className="w-3 h-3" />
              )}
              {isContactLoading ? "Loading contact..." : "View customer phone"}
            </button>
          )}
        </div>
      )}

      {/* Items + per-item cooking notes */}
      <div className="space-y-1 mb-2">
        {order.items.map((item, idx) => (
          <div key={idx}>
            <p
              className={`text-xs font-semibold ${isHighContrast ? "text-white text-sm" : ""}`}
              style={{ color: isHighContrast ? "#ffffff" : "var(--text)" }}
            >
              {item.qty}x {item.name}
            </p>
            {item.cookingNotes && (
              <p
                className="text-[11px] pl-3 italic"
                style={{ color: isHighContrast ? "#facc15" : "var(--primary)" }}
              >
                Note: {item.cookingNotes}
              </p>
            )}
          </div>
        ))}
      </div>

      {/* Overall order cooking notes */}
      {order.orderNotes && (
        <div
          className="mb-2 px-2.5 py-1.5 rounded-lg text-[11px] flex items-start gap-1.5 border"
          style={{
            background: isHighContrast ? "#111827" : "rgba(255, 152, 0, 0.08)",
            borderColor: isHighContrast ? "#facc15" : "rgba(255, 152, 0, 0.35)",
            color: isHighContrast ? "#fef08a" : "var(--text)",
          }}
        >
          <StickyNote className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          <span>{order.orderNotes}</span>
        </div>
      )}

      {/* Awaiting Pickup Handover Details (KIT-009 / KIT-012) */}
      {isAwaitingPickup && (
        <div
          className="mb-2 p-2 rounded-lg text-[11px] space-y-1 border"
          style={{
            background: isHighContrast ? "#111827" : "rgba(37, 99, 235, 0.06)",
            borderColor: isHighContrast ? "#facc15" : "rgba(37, 99, 235, 0.3)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 font-bold truncate" style={{ color: isHighContrast ? "#ffffff" : "var(--text)" }}>
              <Bike className="w-3.5 h-3.5 flex-shrink-0 text-blue-600" />
              {riderLabel ?? "Assigned Rider"}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold uppercase whitespace-nowrap">
              {custodyState === "ASSIGNED_AT_SHOP" ? "At Shop" : custodyState ?? "At Shop"}
            </span>
          </div>
          {assignedChefName && (
            <div className="flex items-center gap-1" style={{ color: isHighContrast ? "#cbd5e1" : "var(--text-secondary)" }}>
              <ChefHat className="w-3 h-3 flex-shrink-0" />
              <span>Prepared by: {assignedChefName}</span>
            </div>
          )}
        </div>
      )}

      {/* Chef Ownership Strip (Active Kitchen Orders Only) */}
      {isChefEligible && (
        <div
          className="flex items-center justify-between gap-2 mb-2 px-2 py-1.5 rounded-lg text-[11px] border"
          style={{
            background: isHighContrast ? "#111827" : "var(--surface)",
            borderColor: isHighContrast ? "#facc15" : "var(--border)",
          }}
        >
          <span
            className="flex items-center gap-1 font-semibold truncate"
            style={{ color: isHighContrast ? "#ffffff" : "var(--text-secondary)" }}
          >
            <ChefHat className="w-3.5 h-3.5 flex-shrink-0" />
            {assignedChefId ? (assignedChefName ?? "Kitchen Staff") : "Unassigned"}
          </span>

          {onChefAction && (
            <div className="flex items-center gap-1 flex-shrink-0">
              {!assignedChefId && (
                <button
                  type="button"
                  onClick={() => onChefAction(order.id, "CLAIM")}
                  disabled={isChefBusy || isTransitioning}
                  className="px-2 py-0.5 rounded font-bold text-[10px] text-white disabled:opacity-50"
                  style={{ background: "var(--primary-fill)" }}
                >
                  {isChefBusy ? "..." : "Claim"}
                </button>
              )}
              {isClaimedByMe && (
                <button
                  type="button"
                  onClick={() => onChefAction(order.id, "RELEASE")}
                  disabled={isChefBusy || isTransitioning}
                  className="px-2 py-0.5 rounded font-bold text-[10px] border disabled:opacity-50"
                  style={{
                    borderColor: "var(--border)",
                    color: isHighContrast ? "#ffffff" : "var(--text)",
                  }}
                >
                  {isChefBusy ? "..." : "Release"}
                </button>
              )}
              {isClaimedByOther && isManager && (
                <button
                  type="button"
                  onClick={() => onChefAction(order.id, "TAKEOVER")}
                  disabled={isChefBusy || isTransitioning}
                  className="px-2 py-0.5 rounded font-bold text-[10px] bg-amber-500 text-black disabled:opacity-50"
                >
                  {isChefBusy ? "..." : "Take Over"}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Timestamp & Live Prep/Ready Timers */}
      <div className="flex items-center justify-between gap-1 flex-wrap text-xs mb-3">
        <div
          className="flex items-center gap-1"
          style={{ color: isHighContrast ? "#cbd5e1" : "var(--text-secondary)" }}
        >
          <Clock className="w-3 h-3" />
          <span>
            {(order.createdAt as { toDate?: () => Date })?.toDate?.()?.toLocaleTimeString("en-IN", {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {columnKey === "preparing" && prepElapsedMin > 0 && !isCriticalDelay && !isAmberDelay && (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/15 text-emerald-500">
              Prep {prepElapsedMin}m
            </span>
          )}

          {isCriticalDelay && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-extrabold bg-rose-500 text-white uppercase tracking-wider">
              <AlertTriangle className="w-3 h-3" /> {prepElapsedMin}m CRITICAL
            </span>
          )}

          {isAmberDelay && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/40 uppercase">
              <Clock className="w-3 h-3" /> {prepElapsedMin}m Delayed
            </span>
          )}

          {(columnKey === "ready" || isAwaitingPickup) && readyWaitMin > 0 && (
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                readyWaitSeverity === "critical"
                  ? "bg-red-600 text-white"
                  : readyWaitSeverity === "warn"
                    ? "bg-amber-500/20 text-amber-500 border border-amber-500/40"
                    : "bg-gray-500/15 text-gray-500"
              }`}
            >
              Ready {readyWaitMin}m
            </span>
          )}
        </div>
      </div>

      {/* Primary Action Button: Accept / Mark Ready */}
      {nextStatus && (
        <button
          onClick={() => onTransition(order.id, columnKey as OrderStatus, nextStatus)}
          disabled={isTransitioning}
          className={`w-full flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-white font-semibold text-sm transition-all hover:scale-[1.02] active:scale-95 disabled:opacity-60 ${
            isHighContrast ? "bg-yellow-400 text-black font-extrabold" : ""
          }`}
          style={{
            background: isHighContrast
              ? "#facc15"
              : showAccept
                ? "var(--primary)"
                : "var(--accent)",
            color: isHighContrast ? "#000000" : "#ffffff",
          }}
        >
          {isTransitioning ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              {showAccept ? "Accepting..." : "Marking..."}
            </>
          ) : (
            <>
              {showAccept ? "Accept Order" : "Mark Ready"}
              <ChevronRight className="w-4 h-4" />
            </>
          )}
        </button>
      )}

      {/* Authorized Handover Action for ASSIGNED_AT_SHOP orders */}
      {isAwaitingPickup && onConfirmHandover && custodyState === "ASSIGNED_AT_SHOP" && (
        <button
          type="button"
          onClick={() => onConfirmHandover(order.id)}
          disabled={isHandoverBusy}
          className={`w-full flex items-center justify-center gap-1.5 py-2.5 rounded-lg font-semibold text-sm transition-all hover:opacity-90 disabled:opacity-60 ${
            isHighContrast ? "bg-yellow-400 text-black font-extrabold" : "bg-blue-600 text-white"
          }`}
        >
          {isHandoverBusy ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" /> Confirming Handover...
            </>
          ) : (
            <>
              <PackageCheck className="w-4 h-4" /> Confirm Handover
            </>
          )}
        </button>
      )}
    </div>
  );
}
