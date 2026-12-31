"use client";

import { useEffect, useState, useCallback } from "react";
import { useAuth } from "@/lib/contexts";
import { useRouter } from "next/navigation";
import { getFirebaseFirestore } from "@/lib/firebase";
import {
  collection, query, where, orderBy, limit, getDocs, startAfter,
  doc, writeBatch, deleteDoc, onSnapshot, updateDoc,
} from "firebase/firestore";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { NotificationCard } from "@/lib/components/notification/NotificationCard";
import { Loader2, Bell, BellOff, CheckCheck, Trash2, Clock } from "lucide-react";
import Link from "next/link";
import { showToast } from "@/lib/components/common/Toast";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";
import {
  chunkItems,
  partitionNotificationsByAge,
  readAutoCleanupEnabled,
  writeAutoCleanupEnabled,
} from "@/lib/notifications/notificationCleanupHelpers";

interface NotificationDoc {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string;
  read: boolean;
  createdAt: any;
}

const PAGE_SIZE = 20;

export default function NotificationCenterPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [notifications, setNotifications] = useState<NotificationDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [lastDoc, setLastDoc] = useState<any>(null);
  const [hasMore, setHasMore] = useState(true);
  const [markingAll, setMarkingAll] = useState(false);
  const [clearingMode, setClearingMode] = useState<string | null>(null);
  const [showClearMenu, setShowClearMenu] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [autoCleanWeekly, setAutoCleanWeekly] = useState(() => readAutoCleanupEnabled());
  const [weeklyCleanupNotice, setWeeklyCleanupNotice] = useState<string | null>(null);
  const [browserAlertPerm, setBrowserAlertPerm] = useState<NotificationPermission | "unsupported">("unsupported");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setBrowserAlertPerm(window.Notification.permission);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login?redirect=" + encodeURIComponent("/notifications"));
    }
  }, [user, authLoading, router]);

  const fetchNotifications = useCallback(async (isLoadMore = false) => {
    if (!user) return;
    try {
      const db = getFirebaseFirestore();
      let q = query(
        collection(db, "notifications", user.uid, "items"),
        orderBy("createdAt", "desc"),
        limit(PAGE_SIZE)
      );
      if (isLoadMore && lastDoc) {
        q = query(
          collection(db, "notifications", user.uid, "items"),
          orderBy("createdAt", "desc"),
          startAfter(lastDoc),
          limit(PAGE_SIZE)
        );
      }
      const snap = await getDocs(q);
      const fetched = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as NotificationDoc);
      if (isLoadMore) {
        setNotifications((prev) => [...prev, ...fetched]);
      } else {
        setNotifications(fetched);
      }
      setLastDoc(snap.docs[snap.docs.length - 1] || null);
      setHasMore(snap.docs.length === PAGE_SIZE);
    } catch (err: any) {
      showToast("Failed to load notifications", "error");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [user, lastDoc]);

  // Real-time listener for new notifications (re-fetches on any change)
  useEffect(() => {
    if (authLoading || !user) return;
    const db = getFirebaseFirestore();
    const q = query(
      collection(db, "notifications", user.uid, "items"),
      orderBy("createdAt", "desc"),
      limit(1)
    );
    const unsub = onSnapshot(q, () => {
      setRefreshKey((k) => k + 1);
    });
    return unsub;
  }, [authLoading, user]);

  useEffect(() => {
    if (!authLoading && user) {
      setLoading(true);
      setNotifications([]);
      setLastDoc(null);
      setHasMore(true);
      fetchNotifications();
    }
  }, [authLoading, user, refreshKey]);

  const handleMarkRead = useCallback(async (id: string) => {
    if (!user) return;
    try {
      const db = getFirebaseFirestore();
      const ref = doc(db, "notifications", user.uid, "items", id);
      await updateDoc(ref, { read: true });
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, read: true } : n))
      );
    } catch (err) {
      // Silently fail
    }
  }, [user]);

  const handleMarkAllRead = useCallback(async () => {
    if (!user) return;
    setMarkingAll(true);
    try {
      const db = getFirebaseFirestore();
      const q = query(
        collection(db, "notifications", user.uid, "items"),
        where("read", "==", false),
        limit(100)
      );
      const snap = await getDocs(q);
      if (snap.empty) { setMarkingAll(false); return; }
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.update(d.ref, { read: true }));
      await batch.commit();
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      showToast("All notifications marked as read", "success");
    } catch (err: any) {
      showToast("Failed to mark all as read", "error");
    } finally {
      setMarkingAll(false);
    }
  }, [user]);

  const handleDelete = useCallback(async (id: string) => {
    if (!user) return;
    try {
      const db = getFirebaseFirestore();
      await deleteDoc(doc(db, "notifications", user.uid, "items", id));
      setNotifications((prev) => prev.filter((n) => n.id !== id));
    } catch (err) {
      showToast("Failed to delete notification", "error");
    }
  }, [user]);

  const runAgeOrAllCleanup = useCallback(
    async (maxAgeDays: number | null, options?: { silentIfNone?: boolean; isAutoWeekly?: boolean }) => {
      if (!user) return;
      const modeKey = maxAgeDays === null ? "all" : `${maxAgeDays}d`;
      setClearingMode(modeKey);
      try {
        const db = getFirebaseFirestore();
        const colRef = collection(db, "notifications", user.uid, "items");
        let totalDeleted = 0;
        const deletedIds = new Set<string>();
        let cursor: any = null;
        let hitPageCap = false;

        for (let page = 0; page < 10; page++) {
          const snap = await getDocs(
            cursor
              ? query(colRef, orderBy("createdAt", "desc"), startAfter(cursor), limit(400))
              : query(colRef, orderBy("createdAt", "desc"), limit(400))
          );
          if (snap.empty) break;

          const docsWithMeta = snap.docs.map((d) => ({
            id: d.id,
            ref: d.ref,
            createdAt: (d.data() as { createdAt?: unknown })?.createdAt,
          }));
          const { toDelete } = partitionNotificationsByAge(docsWithMeta, maxAgeDays);
          for (const chunk of chunkItems(toDelete, 400)) {
            const batch = writeBatch(db);
            chunk.forEach((entry) => {
              batch.delete(entry.ref);
              deletedIds.add(entry.id);
            });
            await batch.commit();
            totalDeleted += chunk.length;
          }

          if (snap.docs.length < 400) break;
          cursor = snap.docs[snap.docs.length - 1];
          if (page === 9) hitPageCap = true;
        }

        if (totalDeleted === 0) {
          if (!options?.silentIfNone) {
            showToast(
              maxAgeDays === null
                ? "No notifications to clear"
                : `No notifications older than ${maxAgeDays} days`,
              "success"
            );
          }
          setShowClearMenu(false);
          setConfirmClearAll(false);
          return;
        }

        setNotifications((prev) => prev.filter((n) => !deletedIds.has(n.id)));
        if (maxAgeDays === null && !hitPageCap) {
          setHasMore(false);
        }
        setShowClearMenu(false);
        setConfirmClearAll(false);

        if (options?.isAutoWeekly) {
          setWeeklyCleanupNotice(
            `All notifications older than 7 days (${totalDeleted}) were cleared automatically. New updates will appear here.`
          );
        } else {
          showToast(
            maxAgeDays === null
              ? `Cleared ${totalDeleted} notification${totalDeleted === 1 ? "" : "s"}`
              : `Cleared ${totalDeleted} older than ${maxAgeDays} days`,
            "success"
          );
        }
      } catch {
        if (!options?.isAutoWeekly) {
          showToast("Failed to clean notifications", "error");
        }
      } finally {
        setClearingMode(null);
      }
    },
    [user]
  );

  useEffect(() => {
    if (!authLoading && user && autoCleanWeekly) {
      void runAgeOrAllCleanup(7, { silentIfNone: true, isAutoWeekly: true });
    }
  }, [authLoading, user, autoCleanWeekly, runAgeOrAllCleanup]);

  const handleToggleAutoWeekly = () => {
    const next = !autoCleanWeekly;
    setAutoCleanWeekly(next);
    writeAutoCleanupEnabled(next);
    if (next) {
      showToast("Weekly 7-day auto-cleanup turned on", "success");
    } else {
      setWeeklyCleanupNotice(null);
      showToast("Weekly auto-cleanup turned off", "success");
    }
  };

  const handleEnableBrowserAlerts = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    try {
      const perm = await window.Notification.requestPermission();
      setBrowserAlertPerm(perm);
      if (perm === "granted") {
        showToast("Live browser order alerts enabled", "success");
      }
    } catch {
      // Ignore permission prompt errors
    }
  };

  // Group by date
  const groupedNotifications = (() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today.getTime() - 86400000);

    const groups: { label: string; items: NotificationDoc[] }[] = [];

    const todayItems = notifications.filter((n) => {
      const d = n.createdAt?.toDate ? n.createdAt.toDate() : new Date((n.createdAt?.seconds || 0) * 1000);
      return d >= today;
    });
    if (todayItems.length > 0) groups.push({ label: "Today", items: todayItems });

    const yesterdayItems = notifications.filter((n) => {
      const d = n.createdAt?.toDate ? n.createdAt.toDate() : new Date((n.createdAt?.seconds || 0) * 1000);
      return d >= yesterday && d < today;
    });
    if (yesterdayItems.length > 0) groups.push({ label: "Yesterday", items: yesterdayItems });

    const olderItems = notifications.filter((n) => {
      const d = n.createdAt?.toDate ? n.createdAt.toDate() : new Date((n.createdAt?.seconds || 0) * 1000);
      return d < yesterday;
    });
    if (olderItems.length > 0) groups.push({ label: "Older", items: olderItems });

    return groups;
  })();

  const unreadCount = notifications.filter((n) => !n.read).length;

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
        className="flex-1 px-4 py-6 max-w-3xl mx-auto w-full pb-24 focus:outline-none"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <SmartBackButton fallbackHref="/" aria-label="Back to home" />
            <h1 className="text-2xl font-bold heading-tight">Notifications</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                disabled={markingAll}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] text-sm font-medium px-3.5 py-2 rounded-lg transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
                style={{ background: "var(--accent-light)", color: "var(--accent)" }}
              >
                {markingAll ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCheck className="w-4 h-4" aria-hidden="true" />
                )}
                Mark all read
              </button>
            )}
            {notifications.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowClearMenu((v) => !v);
                  setConfirmClearAll(false);
                }}
                aria-expanded={showClearMenu}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] text-sm font-medium px-3.5 py-2 rounded-lg border transition-all active:scale-[0.98]"
                style={{
                  background: "var(--surface)",
                  color: "var(--text)",
                  borderColor: "var(--border)",
                }}
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Retention & Live Alert Bar */}
        <div
          className="rounded-xl p-3 mb-5 flex flex-wrap items-center justify-between gap-2.5 text-xs"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          <button
            type="button"
            role="switch"
            aria-checked={autoCleanWeekly}
            onClick={handleToggleAutoWeekly}
            className="inline-flex items-center gap-2 min-h-[44px] px-2 rounded-lg font-medium"
            style={{ color: "var(--text)" }}
          >
            <Clock className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
            <span>Auto-clear older than 7 days</span>
            <span
              className="px-2 py-0.5 rounded-full text-[11px] font-bold"
              style={{
                background: autoCleanWeekly ? "var(--accent-fill)" : "var(--bg)",
                color: autoCleanWeekly ? "#FFFFFF" : "var(--text-secondary)",
                border: autoCleanWeekly ? "none" : "1px solid var(--border)",
              }}
            >
              {autoCleanWeekly ? "ON" : "OFF"}
            </span>
          </button>

          {browserAlertPerm === "default" && (
            <button
              type="button"
              onClick={handleEnableBrowserAlerts}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg font-semibold"
              style={{ background: "var(--primary-light)", color: "var(--primary)" }}
            >
              <Bell className="w-4 h-4" aria-hidden="true" />
              Enable live browser alerts
            </button>
          )}
          {browserAlertPerm === "granted" && (
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium"
              style={{ background: "var(--accent-light)", color: "var(--accent)" }}
            >
              <Bell className="w-3.5 h-3.5" aria-hidden="true" />
              Live browser alerts active
            </span>
          )}
        </div>

        {/* Clear Menu Panel */}
        {showClearMenu && (
          <div
            className="rounded-xl p-3.5 mb-5 flex flex-wrap items-center justify-between gap-2"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
              Remove notifications:
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={clearingMode !== null}
                onClick={() => void runAgeOrAllCleanup(7)}
                className="min-h-[44px] px-3 rounded-lg text-xs font-semibold border disabled:opacity-50"
                style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
              >
                {clearingMode === "7d" ? "Clearing..." : "Older than 7 days"}
              </button>
              <button
                type="button"
                disabled={clearingMode !== null}
                onClick={() => void runAgeOrAllCleanup(30)}
                className="min-h-[44px] px-3 rounded-lg text-xs font-semibold border disabled:opacity-50"
                style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
              >
                {clearingMode === "30d" ? "Clearing..." : "Older than 30 days"}
              </button>
              {!confirmClearAll ? (
                <button
                  type="button"
                  disabled={clearingMode !== null}
                  onClick={() => setConfirmClearAll(true)}
                  className="min-h-[44px] px-3 rounded-lg text-xs font-semibold disabled:opacity-50"
                  style={{ background: "var(--error-light)", color: "var(--error)" }}
                >
                  Clear all
                </button>
              ) : (
                <button
                  type="button"
                  disabled={clearingMode !== null}
                  onClick={() => void runAgeOrAllCleanup(null)}
                  className="min-h-[44px] px-3 rounded-lg text-xs font-bold text-white disabled:opacity-50"
                  style={{ background: "var(--error-fill)" }}
                >
                  {clearingMode === "all" ? "Clearing all..." : "Confirm clear all"}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Weekly Auto-Cleanup Notice */}
        {weeklyCleanupNotice && (
          <div
            role="status"
            className="rounded-xl p-3.5 mb-5 flex items-center justify-between gap-3 text-xs font-medium"
            style={{ background: "var(--accent-light)", color: "var(--accent)" }}
          >
            <span>{weeklyCleanupNotice}</span>
            <button
              type="button"
              onClick={() => setWeeklyCleanupNotice(null)}
              className="min-h-[44px] px-2 font-bold underline flex-shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Loading state */}
        {loading && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
          </div>
        )}

        {/* Empty state */}
        {!loading && notifications.length === 0 && (
          <div className="text-center py-20">
            <BellOff className="w-20 h-20 mx-auto mb-4 opacity-20" style={{ color: "var(--text-secondary)" }} />
            <h2 className="text-xl font-bold mb-2 heading-tight">No notifications yet</h2>
            <p className="mb-6" style={{ color: "var(--text-secondary)" }}>
              You&apos;ll see updates about your orders here.
            </p>
            <Link
              href="/"
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white font-bold transition-all hover:scale-105 active:scale-[0.98]"
              style={{ background: "var(--primary-fill)" }}
            >
              Browse Restaurants
            </Link>
          </div>
        )}

        {/* Notifications list */}
        {!loading && notifications.length > 0 && (
          <div className="space-y-6">
            {groupedNotifications.map((group) => (
              <div key={group.label}>
                <h3 className="text-sm font-bold mb-3 px-1" style={{ color: "var(--text-secondary)" }}>
                  {group.label}
                </h3>
                <div className="space-y-2">
                  {group.items.map((n) => (
                    <NotificationCard
                      key={n.id}
                      id={n.id}
                      type={n.type}
                      title={n.title}
                      body={n.body}
                      link={n.link}
                      read={n.read}
                      createdAt={n.createdAt}
                      onMarkRead={handleMarkRead}
                      onDelete={handleDelete}
                    />
                  ))}
                </div>
              </div>
            ))}

            {/* Load More */}
            {hasMore && (
              <div className="text-center pt-4">
                <button
                  onClick={() => {
                    setLoadingMore(true);
                    fetchNotifications(true);
                  }}
                  disabled={loadingMore}
                  className="px-8 py-3 rounded-xl font-semibold transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:hover:scale-100"
                  style={{ background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }}
                >
                  {loadingMore ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" /> Loading...
                    </span>
                  ) : (
                    "Load More"
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}