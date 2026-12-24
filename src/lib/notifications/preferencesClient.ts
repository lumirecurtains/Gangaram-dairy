export interface NotificationPreferences {
  whatsappEnabled: boolean;
  smsEnabled: boolean;
  pushEnabled: boolean;
  marketingOptIn: boolean;
}

export type NotificationPreferenceKey = keyof NotificationPreferences;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  whatsappEnabled: true,
  smsEnabled: true,
  pushEnabled: true,
  marketingOptIn: false,
};

export const NOTIFICATION_PREFERENCE_ITEMS: ReadonlyArray<{
  key: NotificationPreferenceKey;
  label: string;
  description: string;
}> = [
  {
    key: "whatsappEnabled",
    label: "WhatsApp Updates",
    description: "Receive order status and delivery updates on WhatsApp",
  },
  {
    key: "smsEnabled",
    label: "SMS Alerts",
    description: "Receive order and payment alerts via SMS",
  },
  {
    key: "pushEnabled",
    label: "Push Notifications",
    description: "Receive real-time browser and app notifications",
  },
  {
    key: "marketingOptIn",
    label: "Offers & Promotions",
    description: "Receive discounts, coupons, and promotional announcements",
  },
];

export type NotificationPreferencesFetchResult =
  | { ok: true; preferences: NotificationPreferences }
  | { ok: false; error: string; httpStatus?: number };

function normalizePreferences(raw: unknown): NotificationPreferences {
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  return {
    whatsappEnabled:
      typeof record.whatsappEnabled === "boolean"
        ? record.whatsappEnabled
        : DEFAULT_NOTIFICATION_PREFERENCES.whatsappEnabled,
    smsEnabled:
      typeof record.smsEnabled === "boolean"
        ? record.smsEnabled
        : DEFAULT_NOTIFICATION_PREFERENCES.smsEnabled,
    pushEnabled:
      typeof record.pushEnabled === "boolean"
        ? record.pushEnabled
        : DEFAULT_NOTIFICATION_PREFERENCES.pushEnabled,
    marketingOptIn:
      typeof record.marketingOptIn === "boolean"
        ? record.marketingOptIn
        : DEFAULT_NOTIFICATION_PREFERENCES.marketingOptIn,
  };
}

export async function fetchNotificationPreferences(params: {
  getIdToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
}): Promise<NotificationPreferencesFetchResult> {
  const fetchFn = params.fetchImpl ?? fetch;

  try {
    const token = await params.getIdToken();
    const res = await fetchFn("/api/v1/notifications/preferences", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
    });

    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const serverMsg =
        typeof payload.error === "string" && payload.error.trim().length > 0
          ? payload.error.trim()
          : null;
      return {
        ok: false,
        error:
          serverMsg ||
          (res.status === 403
            ? "Access to notification preferences is restricted."
            : "Failed to load notification preferences."),
        httpStatus: res.status,
      };
    }

    return {
      ok: true,
      preferences: normalizePreferences(payload.preferences),
    };
  } catch {
    return {
      ok: false,
      error: "Network error while loading notification preferences.",
    };
  }
}

export async function updateNotificationPreference(params: {
  key: NotificationPreferenceKey;
  value: boolean;
  getIdToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
}): Promise<NotificationPreferencesFetchResult> {
  const fetchFn = params.fetchImpl ?? fetch;

  try {
    const token = await params.getIdToken();
    const res = await fetchFn("/api/v1/notifications/preferences", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ [params.key]: params.value }),
    });

    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const serverMsg =
        typeof payload.error === "string" && payload.error.trim().length > 0
          ? payload.error.trim()
          : null;
      return {
        ok: false,
        error: serverMsg || "Failed to update notification preference.",
        httpStatus: res.status,
      };
    }

    return {
      ok: true,
      preferences: normalizePreferences(payload.preferences),
    };
  } catch {
    return {
      ok: false,
      error: "Network error while saving preference.",
    };
  }
}

export type OptimisticToggleResult =
  | { ok: true; preferences: NotificationPreferences }
  | {
      ok: false;
      preferences: NotificationPreferences;
      error: string;
      httpStatus?: number;
    };

/**
 * Applies an optimistic preference toggle, persists via PUT API,
 * confirms with the server's authoritative response, or rolls back on failure.
 */
export async function applyOptimisticPreferenceToggle(params: {
  current: NotificationPreferences;
  key: NotificationPreferenceKey;
  getIdToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  onOptimistic?: (next: NotificationPreferences) => void;
}): Promise<OptimisticToggleResult> {
  const nextValue = !params.current[params.key];
  const optimistic: NotificationPreferences = {
    ...params.current,
    [params.key]: nextValue,
  };

  params.onOptimistic?.(optimistic);

  const result = await updateNotificationPreference({
    key: params.key,
    value: nextValue,
    getIdToken: params.getIdToken,
    fetchImpl: params.fetchImpl,
  });

  if (!result.ok) {
    return {
      ok: false,
      preferences: params.current,
      error: result.error,
      httpStatus: result.httpStatus,
    };
  }

  return {
    ok: true,
    preferences: result.preferences,
  };
}
