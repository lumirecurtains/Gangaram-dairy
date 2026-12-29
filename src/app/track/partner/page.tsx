"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import {
  COUPLE_TRIVIA_CARDS,
  type CoupleTriviaCard,
  type PublicPartnerOrderStatus,
} from "@/lib/together/trackingMagic";
import {
  Heart,
  RefreshCw,
  Loader2,
  ShieldCheck,
  Sparkles,
  Clock,
  CookingPot,
  Package,
  Bike,
  Home,
  XCircle,
  CheckCircle,
  AlertTriangle,
} from "lucide-react";

const PARTNER_TRACK_STORAGE_KEY = "gangaram_partner_track_token";

function readStoredPartnerToken(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(PARTNER_TRACK_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

function writeStoredPartnerToken(token: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(PARTNER_TRACK_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

function clearStoredPartnerToken(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(PARTNER_TRACK_STORAGE_KEY);
  } catch {
    // Ignore restricted-mode storage errors
  }
}

function extractTokenFromHash(hash: string): string {
  if (!hash.startsWith("#t=")) return "";
  try {
    return decodeURIComponent(hash.slice("#t=".length)).trim();
  } catch {
    return hash.slice("#t=".length).trim();
  }
}

interface PartnerTrackPayload {
  status: PublicPartnerOrderStatus;
  statusLabel: string;
  updatedAt: string;
  expiresAt: string;
  surpriseNote: string | null;
  trivia: ReadonlyArray<CoupleTriviaCard>;
}

function getStatusVisual(status: PublicPartnerOrderStatus) {
  switch (status) {
    case "paid":
    case "preparing":
      return { icon: CookingPot, badge: "Preparing" };
    case "ready":
      return { icon: Package, badge: "Ready" };
    case "out_for_delivery":
      return { icon: Bike, badge: "On the Way" };
    case "delivered":
      return { icon: Home, badge: "Delivered" };
    case "cancelled":
      return { icon: XCircle, badge: "Cancelled" };
    case "refunded":
      return { icon: CheckCircle, badge: "Refunded" };
    default:
      return { icon: Clock, badge: "In Progress" };
  }
}

export default function PartnerTrackingPage() {
  const [token, setToken] = useState<string>("");
  const [data, setData] = useState<PartnerTrackPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Client-side only Couple Trivia state (ZERO Firestore writes, ZERO API calls)
  const [triviaIndex, setTriviaIndex] = useState(0);
  const [selectedTriviaOption, setSelectedTriviaOption] = useState<number | null>(null);

  const loadStatus = useCallback(async (activeToken: string, isRefresh = false) => {
    if (!activeToken) {
      setError("Invalid or incomplete partner tracking link.");
      setLoading(false);
      return;
    }
    if (isRefresh) setRefreshing(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/together/partner-track", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-partner-track-token": activeToken,
        },
        body: JSON.stringify({ token: activeToken }),
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      const json = await res.json();
      if (!res.ok) {
        setData(null);
        if (res.status === 403 || res.status === 410) {
          clearStoredPartnerToken();
          setToken("");
        }
        setError(json.error || "Unable to verify partner tracking link.");
        return;
      }
      setData(json as PartnerTrackPayload);
    } catch {
      setError("Network error while checking order status.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Read #t= fragment -> persist to sessionStorage BEFORE scrubbing URL hash, hydrate on reload,
  // and listen to hashchange for fresh #t= tokens (TWP-003, TWP-011)
  useEffect(() => {
    if (typeof window === "undefined") return;

    const adoptFromHashOrStorage = (hash: string) => {
      const fromHash = extractTokenFromHash(hash);
      if (fromHash) {
        writeStoredPartnerToken(fromHash);
        window.history.replaceState(null, "", window.location.pathname);
        setToken(fromHash);
        loadStatus(fromHash, false);
        return;
      }
      const stored = readStoredPartnerToken();
      setToken(stored);
      loadStatus(stored, false);
    };

    adoptFromHashOrStorage(window.location.hash);

    const handleHashChange = () => {
      const fresh = extractTokenFromHash(window.location.hash);
      if (fresh) {
        writeStoredPartnerToken(fresh);
        window.history.replaceState(null, "", window.location.pathname);
        setToken(fresh);
        loadStatus(fresh, false);
      }
    };

    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, [loadStatus]);

  const triviaList = data?.trivia?.length ? data.trivia : COUPLE_TRIVIA_CARDS;
  const activeTrivia = triviaList[triviaIndex % triviaList.length];

  const handleNextTrivia = () => {
    setSelectedTriviaOption(null);
    setTriviaIndex((prev) => (prev + 1) % triviaList.length);
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-xl mx-auto w-full pb-24 md:pb-14 space-y-5 focus:outline-none scroll-mt-20"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-pink-500/15 text-pink-800 dark:text-pink-300">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" /> Safe Read-Only Partner View
          </div>
          {Boolean(token && data && !error) && (
            <button
              type="button"
              onClick={() => loadStatus(token, true)}
              disabled={refreshing}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh Status
            </button>
          )}
        </div>

        {loading ? (
          <div className="py-16 flex flex-col items-center gap-2">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              Checking order status...
            </p>
          </div>
        ) : error || !data ? (
          <section
            className="rounded-2xl p-6 border text-center space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <AlertTriangle className="w-9 h-9 mx-auto text-amber-800 dark:text-amber-400" aria-hidden="true" />
            <h1 className="text-lg font-bold">Partner Link Unavailable</h1>
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {error || "This tracking link is invalid, revoked, or expired."}
            </p>
            <Link
              href="/together"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-xs font-bold text-white"
              style={{ background: "var(--primary-fill)" }}
            >
              Explore Gangaram Together
            </Link>
          </section>
        ) : (
          <>
            {/* Public Order Status Card (Zero PII / Zero PIN / Zero Address) */}
            {(() => {
              const visual = getStatusVisual(data.status);
              const Icon = visual.icon;
              return (
                <section
                  aria-live="polite"
                  aria-atomic="true"
                  className="rounded-2xl p-6 border text-center space-y-2"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  <div
                    className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center mb-2"
                    style={{ background: "rgba(255,87,34,0.12)", color: "var(--primary)" }}
                  >
                    <Icon className="w-7 h-7" aria-hidden="true" />
                  </div>
                  <span className="inline-block px-3 py-0.5 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-800 dark:text-emerald-400">
                    {visual.badge}
                  </span>
                  <h1 className="text-2xl font-extrabold heading-tight">{data.statusLabel}</h1>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Tap &ldquo;Refresh Status&rdquo; anytime for the latest kitchen/delivery update.
                  </p>
                </section>
              );
            })()}

            {/* Digital Surprise Note */}
            {data.surpriseNote && (
              <section
                className="rounded-2xl p-5 border space-y-2"
                style={{
                  background:
                    "linear-gradient(135deg, rgba(236,72,153,0.12) 0%, rgba(255,87,34,0.08) 100%)",
                  borderColor: "var(--border)",
                }}
              >
                <p className="text-xs font-bold uppercase tracking-wider text-pink-800 dark:text-pink-300 flex items-center gap-1.5">
                  <Heart className="w-3.5 h-3.5 fill-current" aria-hidden="true" /> Digital Surprise Note for You
                </p>
                <p className="text-base font-bold leading-relaxed">&ldquo;{data.surpriseNote}&rdquo;</p>
              </section>
            )}

            {/* Pre-Seeded Hinglish Couple Trivia (100% Client-Side) */}
            {activeTrivia && (
              <section
                className="rounded-2xl p-5 border space-y-3"
                style={{ background: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 text-violet-700 dark:text-violet-300">
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" /> Wait-Time Couple Trivia
                  </p>
                  <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    {(triviaIndex % triviaList.length) + 1}/{triviaList.length}
                  </span>
                </div>
                <p className="font-bold text-sm">{activeTrivia.question}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeTrivia.options.map((opt, idx) => (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={selectedTriviaOption === idx}
                      onClick={() => setSelectedTriviaOption(idx)}
                      className={`min-h-[44px] p-3 rounded-xl border text-xs font-bold text-left transition-all ${
                        selectedTriviaOption === idx
                          ? "border-pink-600 bg-pink-500/15 text-pink-800 dark:text-pink-300"
                          : ""
                      }`}
                      style={
                        selectedTriviaOption === idx
                          ? undefined
                          : { background: "var(--bg)", borderColor: "var(--border)" }
                      }
                    >
                      {opt}
                    </button>
                  ))}
                </div>
                <div aria-live="polite" aria-atomic="true">
                  {selectedTriviaOption !== null && (
                    <p
                      className="text-xs p-3 rounded-xl bg-violet-500/10 text-violet-700 dark:text-violet-300 font-medium"
                    >
                      {activeTrivia.funFact}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleNextTrivia}
                  className="inline-flex items-center min-h-[44px] px-2 -ml-2 rounded-lg text-xs font-bold underline"
                  style={{ color: "var(--primary)" }}
                >
                  Next Trivia Card →
                </button>
              </section>
            )}

            <p className="text-[11px] text-center" style={{ color: "var(--text-secondary)" }}>
              Privacy Protected: Delivery PIN, phone number, address, and payment details are never
              shared on this page.
            </p>
          </>
        )}
      </main>
      <Footer />
      <BottomNav />
    </div>
  );
}
