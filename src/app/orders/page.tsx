"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { getFirebaseFirestore } from "@/lib/firebase";
import { collection, query, where, orderBy, limit, startAfter, getDocs } from "firebase/firestore";
import { Order } from "@/lib/firestoreSchema";
import { CustomerOrderCard } from "@/lib/components/order/CustomerOrderCard";
import { SearchBar } from "@/lib/components/common/SearchBar";
import { FilterChips } from "@/lib/components/common/FilterChips";
import { Loader2, PackageX, Trash2, Clock, RotateCcw } from "lucide-react";
import Link from "next/link";
import { showToast } from "@/lib/components/common/Toast";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";
import {
  isOrderArchivable,
  readAutoHideOldOrders,
  readHiddenOrderIds,
  selectOrderIdsForArchive,
  writeAutoHideOldOrders,
  writeHiddenOrderIds,
} from "@/lib/order/orderCleanupHelpers";

type FilterStatus = "Active" | "Completed" | "Pending Payment" | "Cancelled";

const FILTER_OPTIONS: FilterStatus[] = ["Active", "Completed", "Pending Payment", "Cancelled"];

const STATUS_MAP: Record<FilterStatus, string[]> = {
  "Active": ["pending_payment", "paid", "preparing", "ready", "out_for_delivery"],
  "Completed": ["delivered"],
  "Pending Payment": ["pending_payment", "payment_failed"],
  "Cancelled": ["cancelled", "refunded"],
};

export default function MyOrdersPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();

  const [orders, setOrders] = useState<(Order & { id: string })[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [lastDoc, setLastDoc] = useState<any>(null);
  const [hasMore, setHasMore] = useState(true);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<FilterStatus | null>(null);
  const [hiddenOrderIds, setHiddenOrderIds] = useState<string[]>([]);
  const [autoHideOld, setAutoHideOld] = useState(false);
  const [showClearMenu, setShowClearMenu] = useState(false);
  const [confirmClearFinished, setConfirmClearFinished] = useState(false);

  useEffect(() => {
    if (!user?.uid) {
      setHiddenOrderIds([]);
      setAutoHideOld(false);
      return;
    }
    setHiddenOrderIds(readHiddenOrderIds(user.uid));
    setAutoHideOld(readAutoHideOldOrders(user.uid));
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid || !autoHideOld || orders.length === 0) return;
    const oldIds = selectOrderIdsForArchive(orders, 30);
    if (oldIds.length === 0) return;
    setHiddenOrderIds((prev) => {
      const merged = writeHiddenOrderIds(user.uid, [...prev, ...oldIds]);
      return merged;
    });
  }, [user?.uid, autoHideOld, orders]);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login?redirect=" + encodeURIComponent("/orders"));
    }
  }, [user, authLoading, router]);

  const fetchOrders = async (isLoadMore = false) => {
    if (!user) return;
    try {
      const db = getFirebaseFirestore();
      let q = query(
        collection(db, "orders"),
        where("userId", "==", user.uid),
        orderBy("createdAt", "desc"),
        limit(20)
      );

      if (isLoadMore && lastDoc) {
        q = query(
          collection(db, "orders"),
          where("userId", "==", user.uid),
          orderBy("createdAt", "desc"),
          startAfter(lastDoc),
          limit(20)
        );
      }

      const snap = await getDocs(q);
      const fetched = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Order & { id: string }));

      if (isLoadMore) {
        setOrders((prev) => [...prev, ...fetched]);
      } else {
        setOrders(fetched);
      }

      setLastDoc(snap.docs[snap.docs.length - 1] || null);
      setHasMore(snap.docs.length === 20);
    } catch (err: any) {
      showToast(err.message || "Failed to load orders", "error");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (user) {
      setLoading(true);
      setOrders([]);
      setLastDoc(null);
      setHasMore(true);
      fetchOrders();
    }
  }, [user]);

  const hiddenSet = useMemo(() => new Set(hiddenOrderIds), [hiddenOrderIds]);

  const visibleOrders = useMemo(
    () => orders.filter((o) => !hiddenSet.has(o.id)),
    [orders, hiddenSet]
  );

  const archivableCount = useMemo(
    () => visibleOrders.filter((o) => isOrderArchivable(o.status)).length,
    [visibleOrders]
  );

  const hiddenOrdersCount = useMemo(
    () => orders.filter((o) => hiddenSet.has(o.id)).length,
    [orders, hiddenSet]
  );

  const handleHideOrder = (orderId: string) => {
    if (!user?.uid) return;
    const next = writeHiddenOrderIds(user.uid, [...hiddenOrderIds, orderId]);
    setHiddenOrderIds(next);
    showToast("Order removed from list", "success");
  };

  const handleArchiveByAge = (maxAgeDays: number | null) => {
    if (!user?.uid) return;
    const toArchive = selectOrderIdsForArchive(visibleOrders, maxAgeDays);
    if (toArchive.length === 0) {
      showToast(
        maxAgeDays === null
          ? "No completed or cancelled orders to clear"
          : `No finished orders older than ${maxAgeDays} days`,
        "success"
      );
      setShowClearMenu(false);
      setConfirmClearFinished(false);
      return;
    }
    const next = writeHiddenOrderIds(user.uid, [...hiddenOrderIds, ...toArchive]);
    setHiddenOrderIds(next);
    setShowClearMenu(false);
    setConfirmClearFinished(false);
    showToast(
      `Cleared ${toArchive.length} past order${toArchive.length === 1 ? "" : "s"}`,
      "success"
    );
  };

  const handleRestoreHidden = () => {
    if (!user?.uid) return;
    writeHiddenOrderIds(user.uid, []);
    setHiddenOrderIds([]);
    if (autoHideOld) {
      writeAutoHideOldOrders(user.uid, false);
      setAutoHideOld(false);
    }
    showToast("Restored archived orders", "success");
  };

  const handleToggleAutoHide = () => {
    if (!user?.uid) return;
    const next = !autoHideOld;
    setAutoHideOld(next);
    writeAutoHideOldOrders(user.uid, next);
    showToast(
      next ? "Auto-hide 30+ day old orders enabled" : "Auto-hide turned off",
      "success"
    );
  };

  // Client-side filtering by status + search
  const filteredOrders = useMemo(() => {
    let result = visibleOrders;

    // Status filter (null = All)
    if (statusFilter !== null) {
      const allowedStatuses = STATUS_MAP[statusFilter];
      if (allowedStatuses && allowedStatuses.length > 0) {
        result = result.filter((o) => allowedStatuses.includes(o.status));
      }
    }

    // Search filter — matches order ID (last 8 chars or full) and item names
    if (search.trim()) {
      const term = search.toLowerCase();
      result = result.filter(
        (o) =>
          o.id.toLowerCase().includes(term) ||
          o.items.some((item) => item.name.toLowerCase().includes(term))
      );
    }

    return result;
  }, [visibleOrders, statusFilter, search]);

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

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-3xl mx-auto w-full pb-28 focus:outline-none"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 mb-5">
          <div className="flex items-center gap-3">
            <SmartBackButton fallbackHref="/" ariaLabel="Back" />
            <h1 className="text-2xl font-bold heading-tight">My Orders</h1>
          </div>
          {archivableCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setShowClearMenu((v) => !v);
                setConfirmClearFinished(false);
              }}
              aria-expanded={showClearMenu}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border transition-all active:scale-95"
              style={{
                background: "var(--surface)",
                color: "var(--text)",
                borderColor: "var(--border)",
              }}
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              Clear old
            </button>
          )}
        </div>

        {showClearMenu && (
          <div
            className="rounded-2xl p-3.5 mb-4 space-y-3"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Hide delivered or cancelled orders (active orders stay visible):
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleArchiveByAge(30)}
                  className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border"
                  style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
                >
                  Older than 30 days
                </button>
                {!confirmClearFinished ? (
                  <button
                    type="button"
                    onClick={() => setConfirmClearFinished(true)}
                    className="min-h-[44px] px-3 rounded-xl text-xs font-semibold"
                    style={{ background: "var(--error-light)", color: "var(--error)" }}
                  >
                    Clear past orders
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleArchiveByAge(null)}
                    className="min-h-[44px] px-3 rounded-xl text-xs font-bold text-white"
                    style={{ background: "var(--error-fill)" }}
                  >
                    Confirm clear
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoHideOld}
              onClick={handleToggleAutoHide}
              className="inline-flex items-center gap-2 min-h-[44px] text-xs font-medium"
              style={{ color: "var(--text)" }}
            >
              <Clock className="w-3.5 h-3.5" style={{ color: "var(--primary)" }} aria-hidden="true" />
              <span>Auto-hide finished orders older than 30 days</span>
              <span
                className="px-2 py-0.5 rounded-full text-[11px] font-bold"
                style={{
                  background: autoHideOld ? "var(--accent-fill)" : "var(--bg)",
                  color: autoHideOld ? "#FFFFFF" : "var(--text-secondary)",
                  border: autoHideOld ? "none" : "1px solid var(--border)",
                }}
              >
                {autoHideOld ? "ON" : "OFF"}
              </span>
            </button>
          </div>
        )}

        {/* Search */}
        <div className="mb-4">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="Search by order ID or item name..."
          />
        </div>

        {/* Filter chips (FilterChips renders the single built-in "All" chip for null) */}
        <div className="mb-6">
          <FilterChips
            options={FILTER_OPTIONS}
            selected={statusFilter}
            onSelect={(val) => setStatusFilter(val as FilterStatus | null)}
          />
        </div>

        {/* Loading state */}
        {loading && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
          </div>
        )}

        {/* Orders list */}
        {!loading && (
          <>
            {filteredOrders.length === 0 ? (
              <div className="text-center py-20">
                <PackageX className="w-20 h-20 mx-auto mb-4 opacity-20" style={{ color: "var(--text-secondary)" }} />
                <h2 className="text-xl font-bold mb-2 heading-tight">
                  {orders.length === 0 ? "No orders yet" : "No matching orders"}
                </h2>
                <p className="mb-6" style={{ color: "var(--text-secondary)" }}>
                  {orders.length === 0
                    ? "Your order history will appear here."
                    : "Try changing the filter or search term."}
                </p>
                {orders.length === 0 ? (
                  <Link
                    href="/"
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white font-bold transition-all hover:scale-105 active:scale-[0.98]"
                    style={{ background: "var(--primary-fill)" }}
                  >
                    Browse Menu
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setStatusFilter(null);
                      setSearch("");
                    }}
                    className="inline-flex items-center justify-center min-h-[44px] gap-2 px-6 py-3 rounded-xl text-white font-bold transition-all hover:scale-105 active:scale-[0.98]"
                    style={{ background: "var(--primary-fill)" }}
                  >
                    Clear Filters
                  </button>
                )}
              </div>
            ) : (
              <div>
                <div className="grid grid-cols-1 gap-3">
                  {filteredOrders.map((order, idx) => (
                    <CustomerOrderCard
                      key={order.id}
                      order={order}
                      index={idx}
                      onHide={handleHideOrder}
                    />
                  ))}
                </div>

                {hiddenOrdersCount > 0 && (
                  <div className="pt-4 text-center">
                    <button
                      type="button"
                      onClick={handleRestoreHidden}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl text-xs font-semibold hover:opacity-85"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      Show {hiddenOrdersCount} cleared order{hiddenOrdersCount === 1 ? "" : "s"}
                    </button>
                  </div>
                )}

                {/* Load More */}
                {hasMore && (
                  <div className="text-center pt-6">
                    <button
                      type="button"
                      onClick={() => {
                        setLoadingMore(true);
                        fetchOrders(true);
                      }}
                      disabled={loadingMore}
                      className="inline-flex items-center justify-center min-h-[44px] px-8 py-3 rounded-xl font-semibold transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:hover:scale-100"
                      style={{ background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }}
                    >
                      {loadingMore ? (
                        <span className="flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading...
                        </span>
                      ) : (
                        "Load More"
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}