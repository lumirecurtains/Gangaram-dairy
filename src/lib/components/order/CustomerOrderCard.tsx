"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { collection, doc, getDoc, getDocs } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import {
  IndianRupee,
  Clock,
  Package,
  MapPin,
  AlertCircle,
  RotateCcw,
  ChevronRight,
  CheckCircle,
  CreditCard,
  Loader2,
} from "lucide-react";
import type { Order } from "@/lib/firestoreSchema";
import { useCart } from "@/lib/contexts/CartContext";
import { useLocation } from "@/lib/contexts";
import type { TogetherMenuItem } from "@/lib/together/togetherHelpers";
import {
  checkReorderBranchCompatibility,
  formatReorderFeedback,
  revalidateOrderItemsForReorder,
  type LegacyAwarePastOrderItem,
  type ReorderValidationResult,
} from "@/lib/order/reorderHelpers";
import { showToast } from "../common/Toast";

export {
  checkReorderBranchCompatibility,
  formatReorderFeedback,
  revalidateOrderItemsForReorder,
  type LegacyAwarePastOrderItem,
  type ReorderValidationResult,
};

interface CustomerOrderCardProps {
  order: Order & { id: string };
}

export function CustomerOrderCard({ order }: CustomerOrderCardProps) {
  const { addItems } = useCart();
  const { status: locationStatus, resolvedBranch } = useLocation();
  const router = useRouter();
  const [reordering, setReordering] = useState(false);

  const orderCode = order.id.slice(-8).toUpperCase();
  const isPending = order.status === "pending_payment";
  const isPaymentFailed = order.status === "payment_failed";
  const isCancelled = order.status === "cancelled" || order.status === "refunded";
  const isDelivered = order.status === "delivered";
  const showPayNow = isPending || isPaymentFailed;
  const showReorder = isDelivered || isCancelled;

  const handleReorder = async () => {
    if (reordering) return;
    const branchCompatibility = checkReorderBranchCompatibility({
      orderMerchantId: order.merchantId,
      locationStatus,
      resolvedBranch,
    });
    if (!branchCompatibility.compatible) {
      showToast(branchCompatibility.message, "error");
      return;
    }
    setReordering(true);
    try {
      const db = getFirebaseFirestore();
      const [menuSnap, storefrontSnap] = await Promise.all([
        getDocs(collection(db, `merchants/${order.merchantId}/menus`)),
        getDoc(doc(db, "storefronts", order.merchantId)),
      ]);

      const liveMenu: TogetherMenuItem[] = menuSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<TogetherMenuItem, "id">),
      }));

      const rawMerchantName = storefrontSnap.exists()
        ? storefrontSnap.data()?.name
        : null;
      const merchantName =
        typeof rawMerchantName === "string" && rawMerchantName.trim().length > 0
          ? rawMerchantName.trim()
          : "Gangaram Restaurant";

      const result = revalidateOrderItemsForReorder(order.items, liveMenu);
      const feedback = formatReorderFeedback(result);

      if (result.validItems.length === 0) {
        showToast(feedback.message, "error");
        return;
      }

      const outcome = addItems(
        result.validItems,
        order.merchantId,
        merchantName,
        "reorder"
      );

      if (outcome === "pending_switch") {
        if (result.removedItems.length > 0 || result.priceChanges.length > 0) {
          showToast(
            `${result.validItems.length} available item(s) ready — confirm replacing your current cart.`,
            "success"
          );
        }
        return;
      }

      if (outcome === "added") {
        showToast(feedback.message, "success");
        router.push("/cart");
      }
    } catch (err) {
      console.error("Failed to revalidate reorder:", err);
      showToast("This restaurant is currently unavailable for reorder.", "error");
    } finally {
      setReordering(false);
    }
  };

  const getStatusBadge = () => {
    if (isPaymentFailed) {
      return (
        <span
          className="px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1"
          style={{ background: "var(--error-light)", color: "var(--error)" }}
        >
          <AlertCircle className="w-3 h-3" aria-hidden="true" /> Payment Failed
        </span>
      );
    }
    if (isPending) {
      return (
        <span
          className="px-2.5 py-1 rounded-full text-xs font-bold"
          style={{ background: "var(--warning-light)", color: "var(--warning)" }}
        >
          Payment Pending
        </span>
      );
    }
    if (isCancelled) {
      return (
        <span
          className="px-2.5 py-1 rounded-full text-xs font-bold"
          style={{ background: "var(--surface-muted)", color: "var(--text-secondary)" }}
        >
          Cancelled
        </span>
      );
    }
    if (isDelivered) {
      return (
        <span
          className="px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1"
          style={{ background: "var(--accent-light)", color: "var(--accent)" }}
        >
          <CheckCircle className="w-3 h-3" aria-hidden="true" /> Delivered
        </span>
      );
    }
    return (
      <span
        className="px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1"
        style={{ background: "var(--primary-light)", color: "var(--primary)" }}
      >
        <Package className="w-3 h-3" aria-hidden="true" /> In Progress
      </span>
    );
  };

  const formatDate = (ts: unknown) => {
    if (!ts || typeof ts !== "object") return "";
    const record = ts as { toDate?: () => Date; seconds?: number };
    const date = record.toDate
      ? record.toDate()
      : new Date((record.seconds || 0) * 1000);
    return date.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  };

  return (
    <article
      className="rounded-xl overflow-hidden transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-md flex flex-col justify-between"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      aria-label={`Order #${orderCode}`}
    >
      {/* Clickable Summary Link (zero nested interactive buttons inside) */}
      <Link
        href={`/order/${order.id}`}
        className="block p-4 pb-3 hover:opacity-95 transition-opacity"
      >
        <div className="flex items-start justify-between gap-2 mb-2">
          <div>
            <p className="font-bold text-sm">#{orderCode}</p>
            <div className="flex items-center gap-2 mt-1">
              <Clock
                className="w-3 h-3"
                style={{ color: "var(--text-secondary)" }}
                aria-hidden="true"
              />
              <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                {formatDate(order.createdAt)}
              </span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-2">
            {getStatusBadge()}
            <span
              className="font-bold text-lg flex items-center tabular-nums"
              style={{ color: "var(--accent)" }}
            >
              <IndianRupee className="w-4 h-4" aria-hidden="true" />
              {order.grandTotal}
            </span>
          </div>
        </div>

        {/* Items */}
        <div className="mt-2">
          <p
            className="text-sm line-clamp-2"
            style={{ color: "var(--text-secondary)" }}
          >
            {order.items.map((item, i) => (
              <span key={i}>
                {i > 0 && <span className="mx-1">·</span>}
                {item.qty}x {item.name}
              </span>
            ))}
          </p>
        </div>

        {/* Delivery address */}
        {order.deliveryAddress && (
          <div
            className="flex items-center gap-1.5 mt-2 text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            <MapPin className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
            <span className="truncate">
              {order.deliveryAddress.flat}, {order.deliveryAddress.street},{" "}
              {order.deliveryAddress.city}
            </span>
          </div>
        )}
      </Link>

      {/* Standalone Action Bar (siblings of the summary Link, never nested) */}
      <div className="px-4 pb-4 pt-1">
        {showPayNow && (
          <Link
            href={`/order/${order.id}`}
            className="inline-flex items-center justify-center gap-1.5 w-full min-h-[44px] py-2.5 px-4 rounded-xl text-white font-semibold text-sm transition-all hover:opacity-95"
            style={{ background: "var(--primary-fill)" }}
          >
            <CreditCard className="w-4 h-4" aria-hidden="true" />
            {isPaymentFailed ? "Retry Payment" : "Pay Now"}
          </Link>
        )}

        {showReorder && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleReorder}
              disabled={reordering}
              className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] py-2.5 px-4 rounded-xl font-semibold text-sm transition-all hover:opacity-90 disabled:opacity-50"
              style={{
                background: "var(--bg)",
                color: "var(--text)",
                border: "1px solid var(--border)",
              }}
            >
              {reordering ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Checking menu...
                </>
              ) : (
                <>
                  <RotateCcw className="w-4 h-4" aria-hidden="true" />
                  Reorder
                </>
              )}
            </button>
            <Link
              href={`/order/${order.id}`}
              aria-label={`View details for order ${orderCode}`}
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] px-3 rounded-xl text-sm font-medium hover:opacity-85 transition-opacity"
              style={{
                background: "var(--bg)",
                color: "var(--text-secondary)",
                border: "1px solid var(--border)",
              }}
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </Link>
          </div>
        )}

        {!showPayNow && !showReorder && (
          <Link
            href={`/order/${order.id}`}
            className="inline-flex items-center justify-center gap-1.5 w-full min-h-[44px] py-2.5 px-4 rounded-xl font-semibold text-sm transition-all hover:opacity-90"
            style={{
              background: "var(--bg)",
              color: "var(--text)",
              border: "1px solid var(--border)",
            }}
          >
            View Details
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </Link>
        )}
      </div>
    </article>
  );
}