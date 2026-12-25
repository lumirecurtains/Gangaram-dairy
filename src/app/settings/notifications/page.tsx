"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/contexts";
import { useRouter } from "next/navigation";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { showToast } from "@/lib/components/common/Toast";
import {
  NotificationSettingsView,
  type NotificationSettingsViewState,
} from "@/lib/components/notification/NotificationSettingsView";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  applyOptimisticPreferenceToggle,
  fetchNotificationPreferences,
  type NotificationPreferenceKey,
  type NotificationPreferences,
} from "@/lib/notifications/preferencesClient";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";

export default function NotificationSettingsPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [prefs, setPrefs] = useState<NotificationPreferences>({
    ...DEFAULT_NOTIFICATION_PREFERENCES,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<NotificationPreferenceKey | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!authLoading && !user) {
      router.push("/login?redirect=/settings/notifications");
    }
  }, [user, authLoading, router]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    setLoading(true);
    setLoadError(null);

    fetchNotificationPreferences({
      getIdToken: () => user.getIdToken(),
    }).then((result) => {
      if (!active) return;
      if (result.ok) {
        setPrefs(result.preferences);
        setLoadError(null);
      } else {
        setLoadError(result.error);
      }
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [user, reloadNonce]);

  const handleRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const handleToggle = useCallback(
    async (key: NotificationPreferenceKey) => {
      if (!user || inFlightRef.current) return;
      inFlightRef.current = true;
      setSavingKey(key);

      try {
        const result = await applyOptimisticPreferenceToggle({
          current: prefs,
          key,
          getIdToken: () => user.getIdToken(),
          onOptimistic: (nextPrefs) => setPrefs(nextPrefs),
        });

        setPrefs(result.preferences);

        if (!result.ok) {
          showToast(result.error || "Failed to update preference", "error");
        }
      } finally {
        inFlightRef.current = false;
        setSavingKey(null);
      }
    },
    [user, prefs]
  );

  const viewState: NotificationSettingsViewState = loading
    ? { status: "loading" }
    : loadError
      ? { status: "error", message: loadError }
      : { status: "ready", preferences: prefs, savingKey };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-2xl mx-auto w-full pb-24 focus:outline-none"
      >
        <div className="flex items-center gap-3 mb-6">
          <Link
            href="/profile"
            aria-label="Back to profile"
            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 active:scale-[0.98]"
            style={{ color: "var(--text-secondary)" }}
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </Link>
          <h1 className="text-2xl font-bold heading-tight">Notification Settings</h1>
        </div>

        <NotificationSettingsView
          state={viewState}
          onRetry={handleRetry}
          onToggle={handleToggle}
        />
      </main>
      <Footer />
      <BottomNav />
    </div>
  );
}