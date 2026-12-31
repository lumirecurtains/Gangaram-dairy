"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { doc, onSnapshot } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { OrderStatusTimeline } from "@/lib/components/order/OrderStatusTimeline";
import { PaymentSummary } from "@/lib/components/order/PaymentSummary";
import { Loader2, CheckCircle, AlertCircle } from "lucide-react";
import Link from "next/link";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";
import { showToast } from "@/lib/components/common/Toast";
import { CreditCard, Share2, Heart, Copy, Check, ShieldOff } from "lucide-react";
import { ReviewForm } from "@/lib/components/review/ReviewForm";
import { SuccessCelebration } from "@/lib/components/SuccessCelebration";
import { buildSplitWhatsAppShare } from "@/lib/together/togetherHelpers";
import {
  MAX_SURPRISE_NOTE_LENGTH,
  SURPRISE_NOTE_PRESETS,
} from "@/lib/together/trackingMagic";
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
  const [celebrationPlayed, setCelebrationPlayed] = useState(false);
  const [showCelebration, setShowCelebration] = useState(false);

  // Batch 3 Safe Partner Tracking Link state
  const [partnerShareActive, setPartnerShareActive] = useState(false);
  const [partnerShareToken, setPartnerShareToken] = useState<string | null>(null);
  const [partnerNoteInput, setPartnerNoteInput] = useState("");
  const [partnerShareBusy, setPartnerShareBusy] = useState(false);
  const [partnerLinkCopied, setPartnerLinkCopied] = useState(false);

  useEffect(() => {
    if (!authLoading && !user) {
      const fullPath = id ? `/order/${id}` : "/orders";
      router.replace("/login?redirect=" + encodeURIComponent(fullPath));
    }
  }, [authLoading, user, id, router]);

  useEffect(() => {
    if (authLoading || !id || !user) return;
    let active = true;
    user
      .getIdToken()
      .then((token) =>
        fetch(`/api/v1/orders/${encodeURIComponent(id)}/partner-share`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        })
      )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setPartnerShareActive(Boolean(data.active));
        if (typeof data.surpriseNote === "string") {
          setPartnerNoteInput(data.surpriseNote);
        }
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
    };
  }, [id, user]);

  const handleGeneratePartnerLink = async () => {
    if (!user || !id) return;
    setPartnerShareBusy(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/v1/orders/${encodeURIComponent(id)}/partner-share`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ surpriseNote: partnerNoteInput.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Could not create partner tracking link", "error");
        return;
      }
      setPartnerShareToken(data.shareToken);
      setPartnerShareActive(true);
      showToast("Safe partner tracking link ready!", "success");
    } catch {
      showToast("Network error while creating partner link", "error");
    } finally {
      setPartnerShareBusy(false);
    }
  };

  const handleRevokePartnerLink = async () => {
    if (!user || !id) return;
    setPartnerShareBusy(true);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/v1/orders/${encodeURIComponent(id)}/partner-share`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) {
        showToast("Could not revoke partner link", "error");
        return;
      }
      setPartnerShareToken(null);
      setPartnerShareActive(false);
      showToast("Partner tracking link revoked.", "success");
    } catch {
      showToast("Network error while revoking link", "error");
    } finally {
      setPartnerShareBusy(false);
    }
  };

  const partnerTrackUrl =
    typeof window !== "undefined" && partnerShareToken
      ? `${window.location.origin}/track/partner#t=${encodeURIComponent(partnerShareToken)}`
      : null;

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
        // Trigger celebration exactly once per order lifetime (Section 12 item 94 / M4)
        const postPaymentStatuses = ['paid', 'preparing', 'ready', 'out_for_delivery', 'delivered'];
        if (postPaymentStatuses.includes(data?.status) && !celebrationPlayed) {
          setShowCelebration(true);
          setCelebrationPlayed(true);
        }
      },
      () => {
        setError("Failed to load order");
        setLoading(false);
      }
    );
    return unsub;
  }, [authLoading, id, user, celebrationPlayed]);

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
  const isDelivered = order.status === "delivered";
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

        {/* Success Header */}
        <div className="text-center mb-8">
          {isPending || isPaymentFailed ? (
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4" style={{ background: "var(--warning-light)", color: "var(--warning)" }}>
              <Loader2 className="w-8 h-8 animate-spin" />
            </div>
          ) : (
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4" style={{ background: "var(--accent-light)", color: "var(--accent)" }}>
              <CheckCircle className="w-8 h-8" />
            </div>
          )}
          <h1 className="text-2xl font-bold heading-tight">Order Placed!</h1>
          <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
            Order #{order.id.slice(-8).toUpperCase()}
          </p>
          {isPending && (
            <p className="text-sm mt-2" style={{ color: "var(--warning)" }}>
              ⏳ Waiting for payment confirmation...
            </p>
          )}
          {isPaymentFailed && (
            <p className="text-sm mt-2" style={{ color: "var(--error)" }}>
              ✗ Payment failed. Please try again.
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

        {/* Instant 50/50 Split WhatsApp Share (Zero second payment / zero escrow) */}
        {(() => {
          const share = buildSplitWhatsAppShare({
            totalAmount: order.grandTotal,
            peopleCount: 2,
            orderCode: order.id.slice(-8).toUpperCase(),
          });
          return (
            <div
              className="rounded-xl p-4 mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <div>
                <p className="font-bold text-sm">Split this bill 50/50?</p>
                <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                  Host: ₹{share.split.primaryShare} · Partner: ₹{share.split.partnerShare} (Total ₹
                  {share.split.total})
                </p>
              </div>
              <a
                href={share.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 transition-all whitespace-nowrap"
              >
                <Share2 className="w-3.5 h-3.5" /> Share on WhatsApp
              </a>
            </div>
          );
        })()}

        {/* Safe Partner Tracking Link + Digital Surprise Note (Batch 3) */}
        <div
          className="rounded-xl p-4 mt-4 border space-y-3"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-bold text-sm flex items-center gap-1.5">
                <Heart className="w-4 h-4 text-pink-500" /> Safe Partner Tracking Link
              </p>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                Share live order status, a Digital Surprise Note, and couple trivia — without
                exposing your delivery PIN, phone number, or address.
              </p>
            </div>
            {partnerShareActive && (
              <button
                type="button"
                disabled={partnerShareBusy}
                onClick={handleRevokePartnerLink}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold text-red-600 border border-red-500/30 hover:bg-red-500/10 shrink-0"
              >
                <ShieldOff className="w-3.5 h-3.5" /> Revoke
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {SURPRISE_NOTE_PRESETS.slice(0, 2).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setPartnerNoteInput(preset)}
                className="px-2.5 py-1 rounded-full text-[11px] font-medium border hover:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              >
                {preset.slice(0, 32)}…
              </button>
            ))}
          </div>

          <input
            type="text"
            maxLength={MAX_SURPRISE_NOTE_LENGTH}
            value={partnerNoteInput}
            onChange={(e) => setPartnerNoteInput(e.target.value)}
            placeholder="Optional Digital Surprise Note (max 200 chars)"
            className="w-full px-3 py-2 rounded-lg border text-xs outline-none focus:border-[var(--primary)]"
            style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
          />

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={partnerShareBusy}
              onClick={handleGeneratePartnerLink}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white disabled:opacity-50"
              style={{ background: "var(--primary-fill)" }}
            >
              {partnerShareBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Heart className="w-3.5 h-3.5" />
              )}
              {partnerShareActive ? "Update Note / Rotate Link" : "Create Safe Partner Link"}
            </button>

            {partnerTrackUrl && (
              <>
                <a
                  href={`https://wa.me/?text=${encodeURIComponent(
                    `🍽️ Track our Gangaram order safely (plus a surprise note inside!): ${partnerTrackUrl}`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800"
                >
                  <Share2 className="w-3.5 h-3.5" /> WhatsApp Partner
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(partnerTrackUrl);
                      setPartnerLinkCopied(true);
                      showToast("Partner tracking link copied!", "success");
                      setTimeout(() => setPartnerLinkCopied(false), 2000);
                    } catch {
                      showToast("Copy failed — use WhatsApp share.", "error");
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                >
                  {partnerLinkCopied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {partnerLinkCopied ? "Copied" : "Copy Link"}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Delivery Address */}
        <div className="rounded-xl p-4 mt-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <h3 className="font-bold mb-2">Delivery To</h3>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {order.deliveryAddress.flat}, {order.deliveryAddress.street}, {order.deliveryAddress.city}
          </p>
        </div>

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

        {/* Track Button */}
        <Link
          href={`/track/${order.id}`}
          className="block w-full text-center py-4 rounded-xl text-white font-bold text-lg mt-6 transition-all hover:scale-[1.02] active:scale-[0.98]"
          style={{ background: "var(--primary-fill)" }}
        >
          Track Order
        </Link>
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}