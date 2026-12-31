"use client";

import { useCallback, useEffect, useState } from "react";
import { Award, AlertCircle, RefreshCw, Sparkles } from "lucide-react";
import { useAuth } from "@/lib/contexts";
import { Skeleton } from "@/lib/components/common/Skeleton";

export interface LoyaltyWalletData {
  pointsBalance: number;
  lifetimePoints: number;
}

export type LoyaltyWalletState =
  | { status: "loading" }
  | { status: "error"; message: string; httpStatus?: number }
  | { status: "ready"; data: LoyaltyWalletData };

export type FetchLoyaltyWalletResult =
  | { ok: true; data: LoyaltyWalletData }
  | { ok: false; message: string; httpStatus?: number };

export const LOYALTY_FETCH_TIMEOUT_MS = 12_000;

export async function fetchLoyaltyWallet(params: {
  getIdToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<FetchLoyaltyWalletResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? LOYALTY_FETCH_TIMEOUT_MS;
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
          ? "Request timed out while loading loyalty points. Please try again."
          : "Request cancelled.",
      };
    }

    const res = await fetchFn("/api/v1/promotions/loyalty", {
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
      const fallbackMessage =
        res.status === 403
          ? "Loyalty wallet access is restricted for this account."
          : res.status === 401
            ? "Please sign in again to view your loyalty points."
            : "Could not load your loyalty points right now.";

      return {
        ok: false,
        message: serverMsg || fallbackMessage,
        httpStatus: res.status,
      };
    }

    const pointsBalance =
      typeof payload.pointsBalance === "number" && Number.isFinite(payload.pointsBalance)
        ? Math.max(0, payload.pointsBalance)
        : 0;
    const lifetimePoints =
      typeof payload.lifetimePoints === "number" && Number.isFinite(payload.lifetimePoints)
        ? Math.max(0, payload.lifetimePoints)
        : 0;

    return {
      ok: true,
      data: { pointsBalance, lifetimePoints },
    };
  } catch {
    if (timedOut) {
      return {
        ok: false,
        message: "Request timed out while loading loyalty points. Please try again.",
      };
    }
    return {
      ok: false,
      message: "Network error while loading loyalty points. Please try again.",
    };
  } finally {
    clearTimeout(timer);
    if (params.signal) {
      params.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

interface LoyaltyWalletCardViewProps {
  state: LoyaltyWalletState;
  onRetry?: () => void;
}

export function LoyaltyWalletCardView({
  state,
  onRetry,
}: LoyaltyWalletCardViewProps) {
  if (state.status === "loading") {
    return (
      <section
        aria-label="Loyalty Wallet"
        aria-busy="true"
        className="rounded-xl p-4"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center gap-2 mb-3">
          <Skeleton className="w-8 h-8 rounded-lg" />
          <Skeleton className="w-32 h-5 rounded" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-16 rounded-lg" />
        </div>
      </section>
    );
  }

  if (state.status === "error") {
    return (
      <section
        aria-label="Loyalty Wallet"
        className="rounded-2xl px-4 py-3 flex items-center justify-between gap-3"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0"
            style={{ background: "var(--error-light)", color: "var(--error)" }}
          >
            <AlertCircle className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-bold heading-tight">Loyalty Wallet</h2>
            <p role="alert" className="text-xs leading-snug line-clamp-2" style={{ color: "var(--text-secondary)" }}>
              {state.message}
            </p>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-xl text-xs font-semibold transition-all hover:opacity-90 flex-shrink-0"
            style={{
              background: "var(--primary-light)",
              color: "var(--primary)",
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
        )}
      </section>
    );
  }

  const { pointsBalance, lifetimePoints } = state.data;
  const isZeroPoints = pointsBalance === 0 && lifetimePoints === 0;

  return (
    <section
      aria-label="Loyalty Wallet"
      className="rounded-xl p-4"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2.5">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center"
            style={{ background: "var(--primary-light)", color: "var(--primary)" }}
          >
            <Award className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-bold heading-tight">Loyalty Wallet</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Read-only points summary
            </p>
          </div>
        </div>
      </div>

      {isZeroPoints ? (
        <div
          className="rounded-lg p-3.5 flex items-start gap-3"
          style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
        >
          <Sparkles
            className="w-4 h-4 mt-0.5 flex-shrink-0"
            style={{ color: "var(--primary)" }}
            aria-hidden="true"
          />
          <div>
            <p className="text-sm font-semibold tabular-nums">0 pts</p>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
              No points yet. Place your next order to earn 1 point per ₹1 spent, plus 50 bonus
              points on orders of ₹500 or more.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div
              className="rounded-lg p-3"
              style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Available Points
              </p>
              <p
                className="text-2xl font-extrabold mt-0.5 tabular-nums"
                style={{ color: "var(--primary)" }}
              >
                {pointsBalance.toLocaleString("en-IN")}
              </p>
            </div>
            <div
              className="rounded-lg p-3"
              style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Lifetime Earned
              </p>
              <p className="text-2xl font-extrabold mt-0.5 tabular-nums">
                {lifetimePoints.toLocaleString("en-IN")}
              </p>
            </div>
          </div>
          <p className="text-xs mt-3" style={{ color: "var(--text-secondary)" }}>
            Earn 1 point per ₹1 spent on paid orders (+50 bonus points on orders of ₹500+).
          </p>
        </>
      )}
    </section>
  );
}

export function LoyaltyWalletCard() {
  const { user } = useAuth();
  const [state, setState] = useState<LoyaltyWalletState>({ status: "loading" });
  const [reloadNonce, setReloadNonce] = useState(0);

  const handleRetry = useCallback(() => {
    setState({ status: "loading" });
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;
    const controller = new AbortController();

    fetchLoyaltyWallet({
      getIdToken: () => user.getIdToken(),
      signal: controller.signal,
    }).then((result) => {
      if (!active || controller.signal.aborted) return;
      if (result.ok) {
        setState({ status: "ready", data: result.data });
      } else {
        setState({
          status: "error",
          message: result.message,
          httpStatus: result.httpStatus,
        });
      }
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [user, reloadNonce]);

  if (!user) return null;

  return <LoyaltyWalletCardView state={state} onRetry={handleRetry} />;
}
