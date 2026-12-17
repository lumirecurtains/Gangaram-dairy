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
} from "lucide-react";
import { Order, OrderStatus } from "../../firestoreSchema";
import type { OrderCustomerContact } from "../../api/kitchen";

interface KitchenOrderCardProps {
  order: Order & { id: string };
  statusColumn: OrderStatus;
  currentUserId: string | null;
  isManager: boolean;
  isTransitioning: boolean;
  isChefBusy?: boolean;
  isHighContrast?: boolean;
  revealedContact?: OrderCustomerContact | null;
  isContactLoading?: boolean;
  onTransition: (orderId: string, currentStatus: OrderStatus, nextStatus: OrderStatus) => void;
  onChefAction?: (orderId: string, action: "CLAIM" | "RELEASE" | "TAKEOVER") => void;
  onRevealContact?: (orderId: string) => void;
}

export function KitchenOrderCard({
  order,
  statusColumn,
  currentUserId,
  isManager,
  isTransitioning,
  isChefBusy = false,
  isHighContrast = false,
  revealedContact = null,
  isContactLoading = false,
  onTransition,
  onChefAction,
  onRevealContact,
}: KitchenOrderCardProps) {
  const showAccept = statusColumn === "paid";
  const showMarkReady = statusColumn === "preparing";
  const nextStatus: OrderStatus | null = showAccept ? "preparing" : showMarkReady ? "ready" : null;
  const isChefEligible = statusColumn === "paid" || statusColumn === "preparing";

  const assignedChefId =
    typeof order.assignedChefId === "string" && order.assignedChefId.trim().length > 0
      ? order.assignedChefId.trim()
      : null;
  const assignedChefName =
    typeof order.assignedChefName === "string" && order.assignedChefName.trim().length > 0
      ? order.assignedChefName.trim()
      : "Kitchen Staff";
  const isClaimedByMe = Boolean(assignedChefId && currentUserId && assignedChefId === currentUserId);
  const isClaimedByOther = Boolean(assignedChefId && (!currentUserId || assignedChefId !== currentUserId));

  // Calculate prep delay in minutes
  const startTimeMs = (order.acceptedAt as { toMillis?: () => number })?.toMillis
    ? (order.acceptedAt as { toMillis: () => number }).toMillis()
    : (order.createdAt as { toMillis?: () => number })?.toMillis
      ? (order.createdAt as { toMillis: () => number }).toMillis()
      : Date.now();
  const elapsedMinutes = Math.floor((Date.now() - startTimeMs) / (1000 * 60));

  const isCriticalDelay = statusColumn === "preparing" && elapsedMinutes >= 25;
  const isAmberDelay = statusColumn === "preparing" && elapsedMinutes >= 15 && elapsedMinutes < 25;

  const cardBorderColor = isHighContrast
    ? "var(--accent)"
    : isCriticalDelay
      ? "rgba(244, 67, 54, 0.9)"
      : isAmberDelay
        ? "rgba(255, 152, 0, 0.9)"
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
        opacity: isTransitioning ? 0.6 : 1,
      }}
    >
      {/* Order header */}
      <div className="flex items-start justify-between mb-1.5">
        <div>
          <p className={`font-bold text-sm ${isHighContrast ? "text-yellow-400 font-mono text-base" : ""}`}>
            #{order.id.slice(-8).toUpperCase()}
          </p>
          {customerLabel && (
            <p
              className="text-xs flex items-center gap-1 mt-0.5 font-medium"
              style={{ color: isHighContrast ? "#e2e8f0" : "var(--text-secondary)" }}
            >
              <User className="w-3 h-3" />
              <span>{customerLabel}</span>
            </p>
          )}
        </div>
        <span
          className={`font-bold flex items-center text-sm ${isHighContrast ? "text-white text-base" : ""}`}
          style={{ color: isHighContrast ? "#ffffff" : "var(--accent)" }}
        >
          <IndianRupee className="w-3 h-3" />
          {order.grandTotal}
        </span>
      </div>

      {/* Authorized On-Demand Customer Contact */}
      {onRevealContact && (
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
            {assignedChefId ? assignedChefName : "Unassigned"}
          </span>

          {onChefAction && (
            <div className="flex items-center gap-1 flex-shrink-0">
              {!assignedChefId && (
                <button
                  type="button"
                  onClick={() => onChefAction(order.id, "CLAIM")}
                  disabled={isChefBusy || isTransitioning}
                  className="px-2 py-0.5 rounded font-bold text-[10px] text-white disabled:opacity-50"
                  style={{ background: "var(--primary)" }}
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

      {/* Timestamp & Delay Badges */}
      <div className="flex items-center justify-between gap-1 text-xs mb-3">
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

        {/* Preparation Delay Badges */}
        {isCriticalDelay && (
          <span className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-extrabold bg-rose-500 text-white uppercase tracking-wider">
            <AlertTriangle className="w-3 h-3" /> 25m+ CRITICAL DELAY
          </span>
        )}

        {isAmberDelay && (
          <span className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/40 uppercase">
            <Clock className="w-3 h-3" /> 15m+ Delayed
          </span>
        )}
      </div>

      {/* Action button */}
      {nextStatus && (
        <button
          onClick={() => onTransition(order.id, statusColumn, nextStatus)}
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
    </div>
  );
}
