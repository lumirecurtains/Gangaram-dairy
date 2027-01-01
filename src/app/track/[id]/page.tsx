"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { doc, getDocFromServer, onSnapshot } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { OrderStatusTimeline } from "@/lib/components/order/OrderStatusTimeline";
import { DriverCard } from "@/lib/components/order/DriverCard";
import { Loader2, Bike, CookingPot, Package, Home, Clock, KeyRound, XCircle, CheckCircle } from "lucide-react";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";

interface OrderData {
  status: string;
  riderId: string | null;
  deliveryAddress: { flat: string; street: string; city: string };
  merchantId: string;
  items: Array<{ name: string; qty: number }>;
  userId: string;
}

function getStatusMessage(status: string): { icon: any; title: string; subtitle: string } {
  switch (status) {
    case "pending_payment":
    case "payment_failed":
      return { icon: Clock, title: "Awaiting Payment", subtitle: "Complete your payment to proceed." };
    case "paid":
    case "preparing":
      return { icon: CookingPot, title: "Preparing Your Order", subtitle: "The restaurant is working on your food." };
    case "ready":
      return { icon: Package, title: "Ready for Pickup", subtitle: "Your order is ready!" };
    case "out_for_delivery":
      return { icon: Bike, title: "On the Way!", subtitle: "Your delivery partner is heading your way." };
    case "cancelled":
      return { icon: XCircle, title: "Order Cancelled", subtitle: "This order has been cancelled." };
    case "refunded":
      return { icon: CheckCircle, title: "Refunded", subtitle: "A refund has been issued for this order." };
    case "delivered":
      return { icon: Home, title: "Delivered!", subtitle: "Enjoy your meal!" };
    default:
      return { icon: Clock, title: "Preparing", subtitle: "Your order is being processed." };
  }
}

// Only mounted for the current order owner while the order is in transit.
function DeliveryPinCard({ orderId }: { orderId: string }) {
  const [pin, setPin] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    const ref = doc(getFirebaseFirestore(), "orders", orderId, "private", "secrets");
    getDocFromServer(ref).then((snap) => {
      if (!active) return;
      const value = snap.data()?.deliveryPin;
      if (typeof value === "string" && /^\d{4}$/.test(value)) setPin(value);
      else setUnavailable(true);
    }).catch(() => {
      if (active) setUnavailable(true);
    });
    return () => { active = false; };
  }, [orderId]);

  if (!pin) {
    return <p role="status" className="mb-6 text-center">{unavailable ? "Delivery PIN unavailable." : "Loading delivery PIN…"}</p>;
  }
  return (
    <div className="rounded-2xl p-6 mb-6 text-center bg-emerald-500/10 border-2 border-emerald-500 text-text-primary shadow-lg shadow-emerald-500/10 animate-pulse">
      <div className="flex items-center justify-center gap-2 mb-2 text-emerald-400 font-bold text-sm">
        <KeyRound className="w-5 h-5 text-emerald-400" /> Share Delivery PIN with Rider
      </div>
      <div className="text-4xl font-extrabold font-mono tracking-widest text-emerald-400 mb-2">
        {pin}
      </div>
      <p className="text-xs text-text-secondary">
        Provide this 4-digit PIN to your delivery partner upon arrival to complete handover.
      </p>
    </div>
  );
}

export default function TrackOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!authLoading && !user) {
      const fullPath = id ? `/track/${id}` : "/orders";
      router.replace("/login?redirect=" + encodeURIComponent(fullPath));
    }
  }, [authLoading, user, id, router]);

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

  // Remount on account or order changes, including while a secret read is in flight.
  return <TrackedOrder key={`${user.uid}:${id}`} id={id} uid={user.uid} />;
}

function TrackedOrder({ id, uid }: { id: string; uid: string }) {
  const [order, setOrder] = useState<OrderData | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    const db = getFirebaseFirestore();
    return onSnapshot(doc(db, "orders", id), { includeMetadataChanges: true }, (snap) => {
      setOrder(snap.exists() ? snap.data() as OrderData : null);
      setConfirmed(!snap.metadata.fromCache && !snap.metadata.hasPendingWrites);
      setLoading(false);
    }, () => {
      setOrder(null);
      setLoading(false);
    });
  }, [id]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main id="main-content" tabIndex={-1} className="flex-1 flex items-center justify-center focus:outline-none">
          <p>Order not found</p>
        </main>
      </div>
    );
  }

  const statusInfo = getStatusMessage(order.status);
  const stopped = order.status === "cancelled" || order.status === "refunded";

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-6 max-w-2xl mx-auto w-full pb-24 focus:outline-none">
        <SmartBackButton
          fallbackHref={id ? `/order/${id}` : "/orders"}
          ariaLabel="Back to Order"
          label="Back to Order"
          className="inline-flex items-center gap-1.5 min-w-[44px] min-h-[44px] pr-2 text-sm mb-4 rounded-lg hover:opacity-80 active:scale-[0.98]"
        />

        <h1 className="text-2xl font-bold mb-6 heading-tight">Track Order</h1>

        {confirmed && order.userId === uid && order.status === "out_for_delivery" && (
          <DeliveryPinCard orderId={id} />
        )}

        {/* Status card */}
        <div
          className="rounded-2xl p-8 mb-6 flex flex-col items-center justify-center text-center"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          <statusInfo.icon
            className="w-16 h-16 mb-4"
            style={{
              color:
                order.status === "cancelled"
                  ? "var(--error)"
                  : order.status === "delivered" || order.status === "refunded"
                    ? "var(--accent)"
                    : "var(--primary)",
            }}
          />
          <p className="text-xl font-bold mb-1">{statusInfo.title}</p>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>{statusInfo.subtitle}</p>
        </div>

        {/* Status Timeline */}
        <div className="rounded-xl p-4 mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <OrderStatusTimeline status={order.status} />
        </div>

        {/* Driver Info */}
        {!stopped && order.riderId && (
          <div className="mb-4">
            <DriverCard name="Delivery Partner" />
          </div>
        )}

        {/* Delivery Address */}
        <div className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <h3 className="font-bold mb-2">{stopped ? "Delivery address" : "Delivering to"}</h3>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {order.deliveryAddress.flat}, {order.deliveryAddress.street}, {order.deliveryAddress.city}
          </p>
        </div>
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}
