"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { collection, query, where, orderBy, onSnapshot, limit } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useAuth } from "@/lib/contexts";

interface NotificationContextType {
  unreadCount: number;
  loading: boolean;
}

const NotificationContext = createContext<NotificationContextType>({
  unreadCount: 0,
  loading: true,
});

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const initializedUidRef = useRef<string | null>(null);
  const seenUnreadIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user) {
      initializedUidRef.current = null;
      seenUnreadIdsRef.current.clear();
      setUnreadCount(0);
      setLoading(false);
      return;
    }

    if (initializedUidRef.current !== user.uid) {
      initializedUidRef.current = null;
      seenUnreadIdsRef.current.clear();
    }

    setLoading(true);
    const db = getFirebaseFirestore();
    const q = query(
      collection(db, "notifications", user.uid, "items"),
      where("read", "==", false),
      orderBy("createdAt", "desc"),
      limit(100)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        // Skip local mutations to avoid double-counting during mark-read
        if (snap.metadata.hasPendingWrites) return;
        setUnreadCount(snap.docs.length);
        setLoading(false);

        const currentIds = new Set(snap.docs.map((d) => d.id));
        if (initializedUidRef.current !== user.uid) {
          initializedUidRef.current = user.uid;
          seenUnreadIdsRef.current = currentIds;
          return;
        }

        const newlyArrived = snap.docs.filter(
          (d) => !seenUnreadIdsRef.current.has(d.id)
        );
        seenUnreadIdsRef.current = currentIds;

        if (
          newlyArrived.length > 0 &&
          typeof window !== "undefined" &&
          "Notification" in window &&
          window.Notification?.permission === "granted"
        ) {
          for (const docSnap of newlyArrived.slice(0, 2)) {
            const data =
              typeof docSnap.data === "function"
                ? (docSnap.data() as { title?: string; body?: string })
                : {};
            const title =
              typeof data.title === "string" && data.title.trim()
                ? data.title.trim()
                : "Gangaram Update";
            const body =
              typeof data.body === "string" ? data.body.trim() : "";
            try {
              new window.Notification(title, {
                body,
                tag: `gangaram-notif-${docSnap.id}`,
              });
            } catch {
              // Ignore browser Notification constructor errors
            }
          }
        }
      },
      () => {
        setLoading(false);
      }
    );

    return unsub;
  }, [user]);

  return (
    <NotificationContext.Provider value={{ unreadCount, loading }}>
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotification() {
  return useContext(NotificationContext);
}
