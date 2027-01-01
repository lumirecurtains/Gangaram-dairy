"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { doc, onSnapshot } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { OrderStatusTimeline } from "@/lib/components/order/OrderStatusTimeline";
import { PaymentSummary } from "@/lib/components/order/PaymentSummary";
import {
  ThermalReceiptSlip,
  isPostPaymentReceiptStatus,
} from "@/lib/components/order/ThermalReceiptSlip";
import { Loader2, CheckCircle, AlertCircle, XCircle, CreditCard } from "lucide-react";
import Link from "next/link";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";
import { showToast } from "@/lib/components/common/Toast";
import { ReviewForm } from "@/lib/components/review/ReviewForm";
import { SuccessCelebration } from "@/lib/components/SuccessCelebration";
import { resolveRazorpayPrefillName } from "@/lib/profile/profileHelpers";
import { RazorpayScript } from "@/lib/components/payment/RazorpayScript";

interface OrderData {
  id: string;
  merchantId: string;
  status: string;
  subTotal: number;
  deliveryFee: number;
  grandTotal: number;
  discountPercent?: number;
  items: Array<{ name: string; qty: number; ourPrice: number }>;
  deliveryAddress: { flat: string; street: string; city: string };
  customerName?: string | null;
  createdAt: { toMillis: () => number } | { seconds: number };
  hasBeenReviewed?: boolean;
}

export default function OrderConfirmationPage() {
  const { id } = useParams<{ id: string }>();
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [order, setOrder] = useState<OrderData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [reviewSubmitted, setReviewSubmitted] = useState(false);
  const celebrationPlayedRef = useRef(false);
  const [showCelebration, setShowCelebration] = useState(false);

  useEffect(() => {
    if (!authLoading && !user) {
      const fullPath = id ? `/order/${id}` : "/orders";
      router.replace("/login?redirect=" + encodeURIComponent(fullPath));
    }
  }, [authLoading, user, id, router]);

  useEffect(() => {
    if (authLoading || !id || !user) return;
    const db = getFirebaseFirestore();
    const unsub = onSnapshot(
      doc(db, "orders", id),
      (snap) => {
        if (!snap.exists()) {
          setError("Order not found");
          setLoading(false);
          return;
        }
        const data = snap.data();
        setOrder({ id: snap.id, ...data } as OrderData);
        setLoading(false);
        const postPaymentStatuses = ['paid', 'preparing', 'ready', 'out_for_delivery', 'delivered'];
        if (postPaymentStatuses.includes(data?.status) && !celebrationPlayedRef.current) {
          setShowCelebration(true);
          celebrationPlayedRef.current = true;
        }
      },
      () => {
        setError("Failed to load order");
        setLoading(false);
      }
    );
    return unsub;
  }, [authLoading, id, user]);

  const handlePayNow = async () => {
    if (!order || !user) return;
    if (typeof (window as unknown as { Razorpay?: unknown }).Razorpay !== "function") {
      showToast("Payment gateway is still loading. Please try again in a moment.", "error");
      return;
    }
    setPaying(true);

    try {
      const paymentIdempotencyKey = crypto.randomUUID();
      const token = await user.getIdToken();
      const rpRes = await fetch("/api/v1/payments/create-order", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
          "Idempotency-Key": paymentIdempotencyKey,
        },
        body: JSON.stringify({ orderId: order.id }),
      });

      const rpData = await rpRes.json();
      if (!rpRes.ok) throw new Error(rpData.error);

      const options = {
        key: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
        amount: Math.round(order.grandTotal * 100),
        currency: "INR",
        name: "Gangaram Dairy",
        description: "Food Delivery Order",
        order_id: rpData.razorpayOrderId,
        handler: function () {
          showToast("Payment successful! Waiting for confirmation...", "success");
        },
        prefill: {
          name: resolveRazorpayPrefillName({
            orderCustomerName: order.customerName,
            authDisplayName: user.displayName,
          }),
          contact: user.phoneNumber || "",
        },
        theme: {
          color: "#FF5722",
        },
        modal: {
          ondismiss: function () {
            setPaying(false);
          },
        },
      };

      const RazorpayCtor = (window as unknown as { Razorpay?: new (opts: Record<string, unknown>) => { open: () => void } }).Razorpay;
      if (typeof RazorpayCtor !== "function") {
        throw new Error("Payment gateway is still loading. Please try again in a moment.");
      }
      const rzp = new RazorpayCtor(options);
      rzp.open();
    } catch (err: any) {
      showToast(err.message || "Failed to initialize payment", "error");
      setPaying(false);
    }
  };

  if (authLoading || !user) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 flex items-center justify-center px-4 focus:outline-none"
        >
          <div className="flex flex-col items-center gap-3" role="status">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} aria-hidden="true" />
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {authLoading ? "Checking your session..." : "Redirecting to login..."}
            </p>
          </div>
        </main>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 flex items-center justify-center px-4 focus:outline-none"
        >
          <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
        </main>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 flex items-center justify-center px-4 focus:outline-none"
        >
          <div className="text-center">
            <AlertCircle className="w-16 h-16 mx-auto mb-4 opacity-30" style={{ color: "var(--text-secondary)" }} />
            <h2 className="text-xl font-bold mb-2 heading-tight">{error || "Order not found"}</h2>
            <Link href="/" className="text-sm font-medium" style={{ color: "var(--primary)" }}>
              Go home
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const isPending = order.status === "pending_payment";
  const isPaymentFailed = order.status === "payment_failed";
  const isCancelled = order.status === "cancelled";
  const isRefunded = order.status === "refunded";
  const isDelivered = order.status === "delivered";
  const isLiveTrackable = !isCancelled && !isRefunded && !isDelivered && !isPending && !isPaymentFailed;
  const showThermalReceipt = isPostPaymentReceiptStatus(order.status);
  const createdAtMs =
    order.createdAt && "toMillis" in order.createdAt && typeof order.createdAt.toMillis === "function"
      ? order.createdAt.toMillis()
      : order.createdAt && "seconds" in order.createdAt && typeof order.createdAt.seconds === "number"
        ? order.createdAt.seconds * 1000
        : null;
  const deliverySummary = `${order.deliveryAddress.flat}, ${order.deliveryAddress.street}, ${order.deliveryAddress.city}`;
  const canReview = isDelivered && !order.hasBeenReviewed && !reviewSubmitted;
  const alreadyReviewed = isDelivered && (order.hasBeenReviewed || reviewSubmitted);
  const discountPercent =
    typeof order.discountPercent === "number" &&
    Number.isFinite(order.discountPercent) &&
    order.discountPercent > 0
      ? order.discountPercent
      : 0;
  const discount =
    discountPercent > 0 ? Math.floor(order.subTotal * (discountPercent / 100)) : 0;

  const headerTitle = isCancelled
    ? "Order Cancelled"
    : isRefunded
      ? "Order Refunded"
      : isPaymentFailed
        ? "Payment Failed"
        : isPending
          ? "Awaiting Payment"
          : isDelivered
            ? "Order Delivered!"
            : "Order Placed!";

  return (
    <div className="min-h-screen flex flex-col">
      <RazorpayScript strategy="afterInteractive" />
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-2xl mx-auto w-full pb-24 focus:outline-none"
      >
        <SmartBackButton
          fallbackHref="/orders"
          ariaLabel="Back"
          label="Back"
          className="inline-flex items-center gap-1.5 min-w-[44px] min-h-[44px] pr-2 text-sm mb-4 rounded-lg hover:opacity-80 active:scale-[0.98]"
        />

        {/* Status-Aware Header */}
        <div className="text-center mb-6">
          {isPending ? (
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-3" style={{ background: "var(--warning-light)", color: "var(--warning)" }}>
              <Loader2 className="w-8 h-8 animate-spin" aria-hidden="true" />
            </div>
          ) : isPaymentFailed || isCancelled ? (
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-3" style={{ background: "var(--error-light)", color: "var(--error)" }}>
              <XCircle className="w-8 h-8" aria-hidden="true" />
            </div>
          ) : (
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-3" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>
              <CheckCircle className="w-8 h-8" aria-hidden="true" />
            </div>
          )}
          <h1 className="text-2xl font-bold heading-tight">{headerTitle}</h1>
          <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
            Order #{order.id.slice(-8).toUpperCase()}
          </p>
          {isPending && (
            <p className="text-sm mt-2" style={{ color: "var(--warning)" }}>
              Waiting for payment confirmation...
            </p>
          )}
          {isPaymentFailed && (
            <p className="text-sm mt-2" style={{ color: "var(--error)" }}>
              Payment could not be completed. Tap below to retry.
            </p>
          )}
          {isCancelled && (
            <p className="text-sm mt-2" style={{ color: "var(--text-secondary)" }}>
              This order was cancelled.
            </p>
          )}
          {isRefunded && (
            <p className="text-sm mt-2" style={{ color: "var(--accent)" }}>
              Refund processed to your original payment method.
            </p>
          )}
        </div>

        {showCelebration && <SuccessCelebration />}

        {(isPending || isPaymentFailed) && (
          <div className="mb-6">
            <button
              type="button"
              onClick={handlePayNow}
              disabled={paying}
              className="w-full flex items-center justify-center gap-2 py-4 rounded-xl text-white font-bold text-lg transition-all hover:scale-[1.02] disabled:opacity-50 disabled:hover:scale-100 shadow-glow"
              style={{ background: "var(--primary-fill)" }}
            >
              {paying ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" /> Processing...
                </>
              ) : (
                <>
                  <CreditCard className="w-5 h-5" /> {isPaymentFailed ? "Retry Payment" : "Pay Now"}
                </>
              )}
            </button>
          </div>
        )}

        {/* Status Timeline */}
        <div className="rounded-xl p-4 mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }} aria-live="polite" aria-atomic="true">
          <OrderStatusTimeline status={order.status} />
        </div>

        {/* Thermal Receipt Slip for Confirmed / Paid Orders vs Standard Summary for Unpaid / Cancelled */}
        {showThermalReceipt ? (
          <div className="mb-4">
            <ThermalReceiptSlip
              orderId={order.id}
              status={order.status}
              items={order.items}
              subTotal={order.subTotal}
              deliveryFee={order.deliveryFee}
              discount={discount}
              grandTotal={order.grandTotal}
              deliverySummary={deliverySummary}
              createdAtMs={createdAtMs}
            />
          </div>
        ) : (
          <>
            {/* Items */}
            <div className="rounded-xl p-4 mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
              <h3 className="font-bold mb-3">Items Ordered</h3>
              {order.items.map((item, i) => (
                <div key={i} className="flex justify-between text-sm py-1">
                  <span style={{ color: "var(--text-secondary)" }}>
                    {item.name} x{item.qty}
                  </span>
                  <span className="font-medium tabular-nums">₹{item.ourPrice * item.qty}</span>
                </div>
              ))}
            </div>

            {/* Payment Summary */}
            <PaymentSummary
              subTotal={order.subTotal}
              deliveryFee={order.deliveryFee}
              discount={discount}
              grandTotal={order.grandTotal}
            />

            {/* Delivery Address */}
            <div className="rounded-xl p-4 mt-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
              <h3 className="font-bold mb-2">Delivery To</h3>
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                {deliverySummary}
              </p>
            </div>
          </>
        )}

        {/* Review Section — only for delivered orders */}
        {canReview && (
          <div className="mt-6">
            <ReviewForm
              orderId={order.id}
              merchantId={order.merchantId}
              onSuccess={() => setReviewSubmitted(true)}
            />
          </div>
        )}

        {alreadyReviewed && (
          <div className="mt-6 rounded-xl p-4 text-center" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
            <p className="font-semibold" style={{ color: "var(--accent)" }}>
              ✓ You reviewed this order
            </p>
            <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
              Thank you for your feedback!
            </p>
          </div>
        )}

        {/* Primary Bottom Navigation CTA */}
        {isLiveTrackable ? (
          <Link
            href={`/track/${order.id}`}
            className="block w-full text-center py-4 rounded-xl text-white font-bold text-lg mt-6 transition-all hover:scale-[1.02] active:scale-[0.98]"
            style={{ background: "var(--primary-fill)" }}
          >
            Track Live Order
          </Link>
        ) : (
          <Link
            href="/orders"
            className="block w-full text-center py-3.5 rounded-xl font-semibold text-sm mt-6 border transition-opacity hover:opacity-85"
            style={{ background: "var(--surface)", color: "var(--text)", borderColor: "var(--border)" }}
          >
            Back to My Orders
          </Link>
        )}
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}