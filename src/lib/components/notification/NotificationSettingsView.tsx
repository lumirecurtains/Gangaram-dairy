"use client";

import { AlertCircle, RefreshCw } from "lucide-react";
import { Skeleton } from "@/lib/components/common/Skeleton";
import {
  NOTIFICATION_PREFERENCE_ITEMS,
  type NotificationPreferenceKey,
  type NotificationPreferences,
} from "@/lib/notifications/preferencesClient";

export type NotificationSettingsViewState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      preferences: NotificationPreferences;
      savingKey: NotificationPreferenceKey | null;
    };

interface NotificationSettingsViewProps {
  state: NotificationSettingsViewState;
  onRetry?: () => void;
  onToggle?: (key: NotificationPreferenceKey) => void;
}

export function NotificationSettingsView({
  state,
  onRetry,
  onToggle,
}: NotificationSettingsViewProps) {
  if (state.status === "loading") {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading notification preferences">
        {NOTIFICATION_PREFERENCE_ITEMS.map((item) => (
          <div
            key={item.key}
            className="flex items-center justify-between p-4 rounded-xl"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <div className="space-y-2 flex-1 pr-4">
              <Skeleton className="w-36 h-4 rounded" />
              <Skeleton className="w-56 h-3 rounded" />
            </div>
            <Skeleton className="w-12 h-6 rounded-full" />
          </div>
        ))}
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div
        className="rounded-xl p-5"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-start gap-3 mb-4">
          <AlertCircle
            className="w-5 h-5 mt-0.5 flex-shrink-0"
            style={{ color: "var(--error)" }}
            aria-hidden="true"
          />
          <div>
            <p className="font-semibold text-sm">Could not load preferences</p>
            <p role="alert" className="text-xs mt-1" style={{ color: "var(--error)" }}>
              {state.message}
            </p>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold transition-all hover:opacity-90"
            style={{ background: "var(--primary-light)", color: "var(--primary)" }}
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Retry
          </button>
        )}
      </div>
    );
  }

  const { preferences, savingKey } = state;

  return (
    <div className="space-y-3">
      {NOTIFICATION_PREFERENCE_ITEMS.map((item) => {
        const enabled = preferences[item.key];
        const labelId = `notif-pref-label-${item.key}`;
        const descId = `notif-pref-desc-${item.key}`;

        return (
          <div
            key={item.key}
            className="flex items-center justify-between gap-4 p-4 rounded-xl"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <div className="min-w-0">
              <p id={labelId} className="font-semibold text-sm">
                {item.label}
              </p>
              <p id={descId} className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                {item.description}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onToggle?.(item.key)}
              disabled={savingKey !== null}
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-xl flex-shrink-0 disabled:opacity-60"
              role="switch"
              aria-checked={enabled}
              aria-labelledby={labelId}
              aria-describedby={descId}
            >
              <span
                aria-hidden="true"
                className="relative inline-block w-12 h-6 rounded-full transition-all"
                style={{
                  background: enabled ? "var(--accent)" : "var(--border)",
                }}
              >
                <span
                  className="absolute top-0.5 left-0 w-5 h-5 rounded-full bg-white shadow transition-transform"
                  style={{
                    transform: enabled ? "translateX(26px)" : "translateX(2px)",
                  }}
                />
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
