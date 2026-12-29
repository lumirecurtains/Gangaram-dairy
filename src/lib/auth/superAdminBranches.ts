// ============================================================
// SUPER ADMIN BRANCH LOADER — Shared Client Helper
// Uses GET /api/v1/admin/delivery-zones (Admin SDK, requireSuperAdmin)
// so /hotel and /kitchen selectors include LIVE, Offline & SUSPENDED
// branches without weakening Firestore storefronts security rules.
// ============================================================

export interface SuperAdminBranchOption {
  merchantId: string;
  name: string;
  city: string;
  onboardingStatus: string;
  isOnline: boolean;
}

export type FetchSuperAdminBranchesResult =
  | { ok: true; branches: SuperAdminBranchOption[] }
  | { ok: false; message: string; httpStatus?: number };

export const SUPER_ADMIN_BRANCHES_TIMEOUT_MS = 12_000;

export function formatSuperAdminBranchLabel(branch: SuperAdminBranchOption): string {
  const base = `${branch.name}${branch.city ? ` • ${branch.city}` : ""}`;
  if (branch.onboardingStatus !== "LIVE") {
    return `${base} (${branch.onboardingStatus})`;
  }
  if (!branch.isOnline) {
    return `${base} (Offline)`;
  }
  return base;
}

function branchSortRank(branch: SuperAdminBranchOption): number {
  if (branch.onboardingStatus === "LIVE" && branch.isOnline) return 0;
  if (branch.onboardingStatus === "LIVE") return 1;
  return 2;
}

export function parseAndSortSuperAdminBranches(raw: unknown): SuperAdminBranchOption[] {
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const parsed: SuperAdminBranchOption[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const merchantId =
      typeof record.merchantId === "string" ? record.merchantId.trim() : "";
    if (!merchantId || seen.has(merchantId)) continue;
    seen.add(merchantId);

    const name =
      typeof record.name === "string" && record.name.trim()
        ? record.name.trim()
        : merchantId;
    const city = typeof record.city === "string" ? record.city.trim() : "";
    const onboardingStatus =
      typeof record.onboardingStatus === "string" && record.onboardingStatus.trim()
        ? record.onboardingStatus.trim()
        : "UNKNOWN";
    const isOnline = record.isOnline === true;

    parsed.push({ merchantId, name, city, onboardingStatus, isOnline });
  }

  return parsed.sort((a, b) => {
    const rankDiff = branchSortRank(a) - branchSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    const nameDiff = a.name.localeCompare(b.name);
    if (nameDiff !== 0) return nameDiff;
    return a.merchantId.localeCompare(b.merchantId);
  });
}

export async function fetchSuperAdminBranches(params: {
  getIdToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<FetchSuperAdminBranchesResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? SUPER_ADMIN_BRANCHES_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (params.signal) {
    if (params.signal.aborted) {
      return { ok: false, message: "Request cancelled." };
    }
    params.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const token = await params.getIdToken();
    if (controller.signal.aborted) {
      return {
        ok: false,
        message: timedOut
          ? "Request timed out while loading branches."
          : "Request cancelled.",
      };
    }

    const res = await fetchFn("/api/v1/admin/delivery-zones", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: controller.signal,
    });

    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;

    if (!res.ok) {
      const serverMsg =
        typeof payload.error === "string" && payload.error.trim().length > 0
          ? payload.error.trim()
          : null;
      return {
        ok: false,
        message: serverMsg || "Could not load branches.",
        httpStatus: res.status,
      };
    }

    return {
      ok: true,
      branches: parseAndSortSuperAdminBranches(payload.branches),
    };
  } catch {
    if (timedOut) {
      return {
        ok: false,
        message: "Request timed out while loading branches.",
      };
    }
    return {
      ok: false,
      message: "Could not load branches. Check your connection and retry.",
    };
  } finally {
    clearTimeout(timer);
    if (params.signal) {
      params.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
