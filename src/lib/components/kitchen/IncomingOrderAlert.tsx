"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { getFirebaseFirestore } from "@/lib/firebase";
import {
  collection,
  query,
  where,
  onSnapshot,
  Timestamp,
  orderBy,
} from "firebase/firestore";
import { useMerchant } from "@/lib/contexts/MerchantContext";
import { showToast } from "@/lib/components/common/Toast";
import {
  Bell,
  IndianRupee,
  MapPin,
  CheckCheck,
  Volume2,
  VolumeX,
} from "lucide-react";

import {
  chimeManager,
  createIncomingOrderAlertTracker,
} from "@/lib/audio/chimeManager";

interface OrderDoc {
  id: string;
  items: Array<{ name: string; qty: number; ourPrice: number }>;
  subTotal: number;
  deliveryFee: number;
  grandTotal: number;
  deliveryAddress: { flat: string; street: string; city: string };
  status: string;
  createdAt: Timestamp;
  userId: string;
}

/**
 * Optional incoming-order alert modal (KIT-014 / KIT-015 fix).
 * Eliminates the previously broken Client SDK `acknowledgedAt` write (denied by firestore.rules),
 * uses order-ID deduplication so unrelated snapshots never re-trigger chimes, and respects autoplay.
 */
export function IncomingOrderAlert() {
  const { merchantId } = useMerchant();
  const [paidOrders, setPaidOrders] = useState<OrderDoc[]>([]);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [soundEnabled, setSoundEnabled] = useState(true);
  const trackerRef = useRef(createIncomingOrderAlertTracker());

  useEffect(() => {
    trackerRef.current.reset();
    if (!merchantId) return;

    const db = getFirebaseFirestore();
    const ordersRef = collection(db, "orders");
    const q = query(
      ordersRef,
      where("merchantId", "==", merchantId),
      where("status", "==", "paid"),
      orderBy("createdAt", "desc")
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const orders = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<OrderDoc, "id">),
        })) as OrderDoc[];
        setPaidOrders(orders);

        const newlyArrived = trackerRef.current.collectNewPaidOrderIds(orders);
        if (newlyArrived.length > 0 && soundEnabled && !chimeManager.getIsMuted()) {
          chimeManager.playIncomingOrderChime(3);
        }
      },
      (err) => {
        console.error("IncomingOrderAlert subscription error:", err);
      }
    );

    return unsub;
  }, [merchantId, soundEnabled]);

  const visibleOrders = paidOrders.filter((order) => !dismissedIds.has(order.id));

  const toggleSound = useCallback(async () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    chimeManager.setMuted(!next);
    if (next) {
      await chimeManager.unlockAudioAsync();
    }
  }, [soundEnabled]);

  const acknowledgeOrder = useCallback((orderId: string) => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(orderId);
      return next;
    });
    showToast("Order alert dismissed", "success");
  }, []);

  const acknowledgeAll = useCallback(() => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      for (const order of visibleOrders) {
        next.add(order.id);
      }
      return next;
    });
    showToast("All order alerts dismissed", "success");
  }, [visibleOrders]);

  if (visibleOrders.length === 0) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-bounce-in"
      style={{ background: "rgba(0, 0, 0, 0.7)" }}
    >
      <div
        className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl p-6"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center animate-pulse"
              style={{ background: "rgba(255,87,34,0.2)", color: "var(--primary)" }}
            >
              <Bell className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold" style={{ color: "var(--primary)" }}>
                New Order{visibleOrders.length > 1 ? "s" : ""}!
              </h2>
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                {visibleOrders.length} order{visibleOrders.length > 1 ? "s" : ""} waiting
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Sound toggle */}
            <button
              type="button"
              onClick={() => void toggleSound()}
              className="p-2.5 rounded-xl transition-all hover:scale-105"
              style={{ background: "var(--bg)", color: "var(--text-secondary)" }}
              aria-label={soundEnabled ? "Mute sound" : "Enable sound"}
            >
              {soundEnabled ? (
                <Volume2 className="w-5 h-5" />
              ) : (
                <VolumeX className="w-5 h-5" />
              )}
            </button>
            {/* Dismiss all */}
            {visibleOrders.length > 1 && (
              <button
                type="button"
                onClick={acknowledgeAll}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-white font-semibold text-sm transition-all hover:scale-105"
                style={{ background: "var(--primary-fill)" }}
              >
                <CheckCheck className="w-4 h-4" />
                Dismiss All ({visibleOrders.length})
              </button>
            )}
          </div>
        </div>

        {/* Order Cards */}
        <div className="space-y-4">
          {visibleOrders.map((order) => (
            <div
              key={order.id}
              className="rounded-xl p-4"
              style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
            >
              <div className="flex items-start justify-between mb-3">
                <div>
                  <p className="font-bold text-lg">
                    #{order.id.slice(-8).toUpperCase()}
                  </p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {order.createdAt?.toDate?.().toLocaleTimeString("en-IN", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
                <span
                  className="text-lg font-bold flex items-center"
                  style={{ color: "var(--accent)" }}
                >
                  <IndianRupee className="w-4 h-4" />
                  {order.grandTotal}
                </span>
              </div>

              {/* Items list */}
              <div className="space-y-1 mb-3">
                {order.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex justify-between text-sm"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span>
                      {item.name} x{item.qty}
                    </span>
                    <span>&#x20B9;{item.ourPrice * item.qty}</span>
                  </div>
                ))}
              </div>

              {/* Delivery address */}
              {order.deliveryAddress && (
                <div
                  className="flex items-start gap-1.5 text-xs mb-4"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <MapPin className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span>
                    {order.deliveryAddress.flat}, {order.deliveryAddress.street},{" "}
                    {order.deliveryAddress.city}
                  </span>
                </div>
              )}

              {/* Dismiss button */}
              <button
                type="button"
                onClick={() => acknowledgeOrder(order.id)}
                className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-white font-bold text-base transition-all hover:scale-[1.02] active:scale-95"
                style={{ background: "var(--primary-fill)" }}
              >
                <CheckCheck className="w-5 h-5" /> Acknowledge Alert
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
