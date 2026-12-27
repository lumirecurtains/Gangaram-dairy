"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { collection, doc, getDoc, getDocs, limit, query } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useCart, useLocation } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { showToast } from "@/lib/components/common/Toast";
import {
  checkReorderBranchCompatibility,
  revalidateOrderItemsForReorder,
} from "@/lib/components/order/CustomerOrderCard";
import {
  aggregateRoomItemsForRevalidation,
  type TogetherMenuItem,
} from "@/lib/together/togetherHelpers";
import {
  Heart,
  Users,
  RefreshCw,
  Share2,
  Copy,
  Check,
  Loader2,
  Plus,
  Trash2,
  Sparkles,
  ShoppingBag,
  Clock,
  ThumbsUp,
  ThumbsDown,
  AlertTriangle,
  ArrowLeft,
} from "lucide-react";

interface RoomMember {
  guestId: string;
  displayName: string;
  role: "host" | "guest";
  joinedAt: string;
}

interface RoomItem {
  selectionKey: string;
  guestId: string;
  itemId: string;
  name: string;
  ourPrice: number;
  qty: number;
  copiedFromGuestId: string | null;
}

interface SanitizedRoom {
  roomId: string;
  merchantId: string;
  merchantName: string;
  members: RoomMember[];
  memberCount: number;
  maxGuests: number;
  items: RoomItem[];
  mySwipes: Record<string, "like" | "pass">;
  matches: string[];
  version: number;
  actionCount: number;
  maxActions: number;
  createdAt: string;
  expiresAt: string;
}

interface StoredGuestSession {
  guestId: string;
  guestToken: string;
  displayName: string;
  role: "host" | "guest";
  joinToken?: string;
}

const SWIPE_BATCH_SIZE = 5;

function makeActionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return `act_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function getSessionKey(roomId: string): string {
  return `together_room_session_${roomId}`;
}

function parseLiveMenuDoc(id: string, data: Record<string, unknown>): TogetherMenuItem {
  return {
    id,
    name: String(data.name || "Dish"),
    description: typeof data.description === "string" ? data.description : undefined,
    ourPrice: typeof data.ourPrice === "number" ? data.ourPrice : Number(data.ourPrice),
    baseCost:
      typeof data.baseCost === "number" && Number.isFinite(data.baseCost)
        ? data.baseCost
        : undefined,
    hotelProfit:
      typeof data.hotelProfit === "number" && Number.isFinite(data.hotelProfit)
        ? data.hotelProfit
        : undefined,
    aggregatorPrice:
      typeof data.aggregatorPrice === "number" && Number.isFinite(data.aggregatorPrice)
        ? data.aggregatorPrice
        : null,
    isAvailable: data.isAvailable === true,
    category: String(data.category || "Menu"),
    imageUrl: typeof data.imageUrl === "string" ? data.imageUrl : undefined,
    veg: typeof data.veg === "boolean" ? data.veg : undefined,
  };
}

export default function TogetherRoomPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const router = useRouter();
  const { addItems } = useCart();
  const { status: locationStatus, resolvedBranch } = useLocation();

  const [session, setSession] = useState<StoredGuestSession | null>(null);
  const [joinTokenFromUrl, setJoinTokenFromUrl] = useState<string>("");
  const [joinName, setJoinName] = useState<string>("");
  const [joining, setJoining] = useState(false);

  const [room, setRoom] = useState<SanitizedRoom | null>(null);
  const [loadingRoom, setLoadingRoom] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [roomExpired, setRoomExpired] = useState(false);

  const [allMenuItems, setAllMenuItems] = useState<TogetherMenuItem[]>([]);
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [menuReloadSeq, setMenuReloadSeq] = useState(0);
  const [movingToCheckout, setMovingToCheckout] = useState(false);
  const [activeTab, setActiveTab] = useState<"cart" | "swipe">("cart");
  const [busyAction, setBusyAction] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const menuItems = useMemo(
    () =>
      allMenuItems.filter(
        (item) => item.isAvailable === true && Number.isFinite(item.ourPrice) && item.ourPrice > 0
      ),
    [allMenuItems]
  );

  // Local 5-swipe buffer (strictly 1 server write per 5 swipes)
  const [pendingSwipes, setPendingSwipes] = useState<
    Array<{ itemId: string; decision: "like" | "pass" }>
  >([]);

  // Initialize session & read #join= fragment without leaking token to server/Referer
  useEffect(() => {
    if (!roomId || typeof window === "undefined") return;
    let extractedToken = "";

    if (window.location.hash.startsWith("#join=")) {
      extractedToken = decodeURIComponent(window.location.hash.slice("#join=".length)).trim();
      window.history.replaceState(null, "", window.location.pathname);
    } else {
      const sp = new URLSearchParams(window.location.search);
      const queryToken = sp.get("join")?.trim() ?? "";
      if (queryToken) {
        extractedToken = queryToken;
        window.history.replaceState(null, "", window.location.pathname);
      }
    }

    if (extractedToken) {
      setJoinTokenFromUrl(extractedToken);
    }

    try {
      const raw = window.sessionStorage.getItem(getSessionKey(roomId));
      if (raw) {
        const parsed = JSON.parse(raw) as StoredGuestSession;
        if (parsed?.guestId && parsed?.guestToken) {
          setSession(parsed);
          setLoadingRoom(true);
          return;
        }
      }
    } catch {
      // Ignore storage access errors
    }
    setLoadingRoom(false);
  }, [roomId]);

  const fetchRoom = useCallback(
    async (creds: StoredGuestSession, silent = false) => {
      if (!roomId) return;
      if (!silent) setRefreshing(true);
      setRoomError(null);
      try {
        const res = await fetch(`/api/v1/together/rooms/${encodeURIComponent(roomId)}`, {
          method: "GET",
          headers: {
            "x-together-guest-id": creds.guestId,
            "x-together-guest-token": creds.guestToken,
          },
          cache: "no-store",
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 410) {
            setRoomExpired(true);
          }
          setRoomError(data.error || "Unable to load room.");
          return;
        }
        setRoom(data.room);
        setRoomExpired(false);
      } catch {
        setRoomError("Network error while loading room.");
      } finally {
        setLoadingRoom(false);
        setRefreshing(false);
      }
    },
    [roomId]
  );

  // Initial one-shot fetch when session exists (ZERO polling)
  useEffect(() => {
    if (session) {
      fetchRoom(session, true);
    }
  }, [session, fetchRoom]);

  // One-shot menu load for the room's merchant (ZERO onSnapshot listeners)
  useEffect(() => {
    if (!room?.merchantId) return;
    let active = true;
    setLoadingMenu(true);
    setMenuError(null);
    const loadMenu = async () => {
      try {
        const db = getFirebaseFirestore();
        const snap = await getDocs(
          query(collection(db, "merchants", room.merchantId, "menus"), limit(120))
        );
        if (!active) return;
        const parsed: TogetherMenuItem[] = snap.docs.map((d) =>
          parseLiveMenuDoc(d.id, d.data() as Record<string, unknown>)
        );
        setAllMenuItems(parsed);
      } catch {
        if (!active) return;
        setAllMenuItems([]);
        setMenuError("Could not load live restaurant menu. Retry before moving to checkout.");
      } finally {
        if (active) setLoadingMenu(false);
      }
    };
    void loadMenu();
    return () => {
      active = false;
    };
  }, [room?.merchantId, menuReloadSeq]);

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomId || !joinTokenFromUrl) {
      showToast("Missing invite token — ask the host for a fresh room link.", "error");
      return;
    }
    setJoining(true);
    setRoomError(null);
    try {
      const res = await fetch(`/api/v1/together/rooms/${encodeURIComponent(roomId)}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          joinToken: joinTokenFromUrl,
          displayName: joinName.trim() || "Partner",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 410) setRoomExpired(true);
        setRoomError(data.error || "Could not join room.");
        showToast(data.error || "Could not join room", "error");
        return;
      }

      const nextSession: StoredGuestSession = {
        guestId: data.guestCredentials.guestId,
        guestToken: data.guestCredentials.guestToken,
        displayName: data.guestCredentials.displayName,
        role: "guest",
        joinToken: joinTokenFromUrl,
      };
      try {
        window.sessionStorage.setItem(getSessionKey(roomId), JSON.stringify(nextSession));
      } catch {
        // Ignore
      }
      setSession(nextSession);
      setRoom(data.room);
      showToast("Joined Together Room!", "success");
    } catch {
      showToast("Network error while joining room.", "error");
    } finally {
      setJoining(false);
    }
  };

  const runRoomAction = async (payload: Record<string, unknown>, successMsg?: string) => {
    if (!session || !roomId) return false;
    setBusyAction(true);
    try {
      const res = await fetch(`/api/v1/together/rooms/${encodeURIComponent(roomId)}/actions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-together-guest-id": session.guestId,
          "x-together-guest-token": session.guestToken,
        },
        body: JSON.stringify({
          actionId: makeActionId(),
          ...payload,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 410) setRoomExpired(true);
        showToast(data.error || "Action failed", "error");
        return false;
      }
      setRoom(data.room);
      if (successMsg) showToast(successMsg, "success");
      return true;
    } catch {
      showToast("Network error — try again.", "error");
      return false;
    } finally {
      setBusyAction(false);
    }
  };

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of room?.members ?? []) {
      map.set(m.guestId, m.displayName);
    }
    return map;
  }, [room?.members]);

  const menuById = useMemo(() => {
    const map = new Map<string, TogetherMenuItem>();
    for (const item of menuItems) {
      map.set(item.id, item);
    }
    return map;
  }, [menuItems]);

  // Swipe deck: available menu items not yet swiped by me or buffered locally
  const unswipedMenu = useMemo(() => {
    const alreadySwiped = new Set<string>(Object.keys(room?.mySwipes ?? {}));
    for (const pending of pendingSwipes) {
      alreadySwiped.add(pending.itemId);
    }
    return menuItems.filter((item) => !alreadySwiped.has(item.id));
  }, [menuItems, room?.mySwipes, pendingSwipes]);

  const currentSwipeCard = unswipedMenu[0] ?? null;

  const flushSwipeBatch = async (
    batch: Array<{ itemId: string; decision: "like" | "pass" }>,
    finalBatch: boolean
  ) => {
    if (batch.length === 0) return;
    const ok = await runRoomAction(
      {
        type: "SWIPE_BATCH",
        swipes: batch,
        finalBatch,
      },
      `Saved ${batch.length} swipes!`
    );
    if (ok) {
      setPendingSwipes([]);
    }
  };

  const handleSwipeDecision = async (decision: "like" | "pass") => {
    if (!currentSwipeCard || busyAction) return;
    const nextBatch = [...pendingSwipes, { itemId: currentSwipeCard.id, decision }];
    const remainingAfterThis = unswipedMenu.length - 1;

    if (nextBatch.length >= SWIPE_BATCH_SIZE) {
      setPendingSwipes(nextBatch);
      await flushSwipeBatch(nextBatch.slice(0, SWIPE_BATCH_SIZE), false);
    } else if (remainingAfterThis === 0) {
      setPendingSwipes(nextBatch);
      await flushSwipeBatch(nextBatch, true);
    } else {
      setPendingSwipes(nextBatch);
    }
  };

  const inviteLink = useMemo(() => {
    if (typeof window === "undefined" || !roomId) return "";
    const token = session?.joinToken || joinTokenFromUrl;
    if (!token) return "";
    return `${window.location.origin}/together/room/${roomId}#join=${encodeURIComponent(token)}`;
  }, [roomId, session?.joinToken, joinTokenFromUrl]);

  const handleCopyInvite = async () => {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopiedInvite(true);
      showToast("Invite link copied!", "success");
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      showToast("Copy failed — use WhatsApp share.", "error");
    }
  };

  const handleMoveToCheckout = async () => {
    if (!room || room.items.length === 0) {
      showToast("Add at least one item to the room cart first.", "error");
      return;
    }
    if (loadingMenu || menuError || movingToCheckout) {
      return;
    }

    const branchCompatibility = checkReorderBranchCompatibility({
      orderMerchantId: room.merchantId,
      locationStatus,
      resolvedBranch,
    });
    if (!branchCompatibility.compatible) {
      showToast(branchCompatibility.message, "error");
      return;
    }

    setMovingToCheckout(true);
    try {
      const db = getFirebaseFirestore();
      const [storefrontSnap, menuSnap] = await Promise.all([
        getDoc(doc(db, "storefronts", room.merchantId)),
        getDocs(query(collection(db, "merchants", room.merchantId, "menus"), limit(120))),
      ]);

      if (!storefrontSnap.exists()) {
        showToast("This restaurant is no longer available for ordering.", "error");
        return;
      }

      const sfData = storefrontSnap.data() as Record<string, unknown>;
      const liveMerchantName =
        typeof sfData.name === "string" && sfData.name.trim().length > 0
          ? sfData.name.trim()
          : room.merchantName;

      if (sfData.onboardingStatus !== "LIVE" || sfData.isOnline !== true) {
        showToast(`${liveMerchantName} is currently offline and cannot accept orders.`, "error");
        return;
      }

      const liveMenu: TogetherMenuItem[] = menuSnap.docs.map((d) =>
        parseLiveMenuDoc(d.id, d.data() as Record<string, unknown>)
      );
      setAllMenuItems(liveMenu);

      const aggregated = aggregateRoomItemsForRevalidation(room.items);
      const revalidated = revalidateOrderItemsForReorder(aggregated, liveMenu);

      if (revalidated.validItems.length === 0) {
        showToast("None of the items in the room basket are currently available.", "error");
        return;
      }

      const notices: string[] = [];
      if (revalidated.removedItems.length > 0) {
        const preview = revalidated.removedItems
          .slice(0, 2)
          .map((r) => r.name)
          .join(", ");
        const extra =
          revalidated.removedItems.length > 2
            ? ` +${revalidated.removedItems.length - 2} more`
            : "";
        notices.push(
          `${revalidated.removedItems.length} unavailable item(s) removed (${preview}${extra})`
        );
      }
      if (revalidated.priceChanges.length > 0) {
        notices.push(
          `${revalidated.priceChanges.length} item price(s) updated to live menu prices`
        );
      }

      const outcome = addItems(
        revalidated.validItems,
        room.merchantId,
        liveMerchantName,
        "room_checkout"
      );

      if (outcome === "pending_switch") {
        showToast(
          notices.length > 0
            ? `${notices.join("; ")} — confirm switching your cart to continue to checkout.`
            : "Confirm switching your cart to move this room basket to checkout.",
          "success"
        );
        return;
      }

      if (outcome === "added") {
        showToast(
          notices.length > 0
            ? `Room basket moved to cart (${notices.join("; ")}).`
            : "Merged room items moved to your cart with verified live prices!",
          "success"
        );
        router.push("/checkout");
      }
    } catch {
      showToast("Failed to verify live menu for checkout. Please try again.", "error");
    } finally {
      setMovingToCheckout(false);
    }
  };

  const roomTotal = useMemo(
    () => (room?.items ?? []).reduce((sum, item) => sum + item.ourPrice * item.qty, 0),
    [room?.items]
  );

  const minutesRemaining = useMemo(() => {
    if (!room?.expiresAt) return null;
    const diff = new Date(room.expiresAt).getTime() - Date.now();
    return Math.max(0, Math.ceil(diff / 60000));
  }, [room?.expiresAt]);

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main id="main-content" className="flex-1 px-4 py-6 max-w-4xl mx-auto w-full pb-28 space-y-6">
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/together"
            className="inline-flex items-center gap-1.5 text-sm font-semibold hover:opacity-80"
            style={{ color: "var(--text-secondary)" }}
          >
            <ArrowLeft className="w-4 h-4" /> Back to Together
          </Link>
          {session && room && !roomExpired && (
            <button
              type="button"
              onClick={() => fetchRoom(session)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh Room
            </button>
          )}
        </div>

        {loadingRoom ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              Opening Together Room...
            </p>
          </div>
        ) : roomExpired ? (
          <div
            className="rounded-2xl p-8 text-center border space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <Clock className="w-10 h-10 mx-auto text-amber-500" />
            <h1 className="text-xl font-bold">This Together Room Expired</h1>
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              Shared rooms stay open for 45 minutes. Start a fresh room from /together!
            </p>
            <Link
              href="/together"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold text-white"
              style={{ background: "var(--primary)" }}
            >
              Create New Room
            </Link>
          </div>
        ) : !session ? (
          <section
            className="rounded-2xl p-6 max-w-md mx-auto border space-y-4"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-pink-500/15 text-pink-600 dark:text-pink-400">
              <Heart className="w-3.5 h-3.5 fill-current" /> Zero-Login Shared Room
            </div>
            <h1 className="text-2xl font-extrabold heading-tight">Join Your Partner&apos;s Room</h1>
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              No login or app download needed. Enter your first name to pick dishes and swipe to match.
            </p>
            {roomError && (
              <div className="p-3 rounded-xl bg-red-500/10 text-red-600 text-xs font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" /> {roomError}
              </div>
            )}
            {!joinTokenFromUrl ? (
              <p className="text-xs text-amber-600 font-semibold">
                Invite link is incomplete. Ask your host to share the full WhatsApp invite link again.
              </p>
            ) : (
              <form onSubmit={handleJoinRoom} className="space-y-3">
                <input
                  type="text"
                  maxLength={32}
                  value={joinName}
                  onChange={(e) => setJoinName(e.target.value)}
                  placeholder="Your name (e.g., Priya, Aman)"
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none focus:border-[var(--primary)]"
                  style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
                />
                <button
                  type="submit"
                  disabled={joining}
                  className="w-full py-3 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50"
                  style={{ background: "var(--primary)" }}
                >
                  {joining ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4" />}
                  Join Room Now
                </button>
              </form>
            )}
          </section>
        ) : !room ? (
          <div
            className="rounded-2xl p-6 text-center border space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <AlertTriangle className="w-8 h-8 mx-auto text-amber-500" />
            <p className="font-semibold">{roomError || "Room could not be loaded."}</p>
            <button
              type="button"
              onClick={() => fetchRoom(session)}
              className="px-4 py-2 rounded-xl text-xs font-bold text-white"
              style={{ background: "var(--primary)" }}
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            {/* Room Header */}
            <section
              className="rounded-2xl p-5 border space-y-4"
              style={{
                background:
                  "linear-gradient(135deg, rgba(255,87,34,0.1) 0%, rgba(236,72,153,0.1) 100%)",
                borderColor: "var(--border)",
              }}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-pink-600 dark:text-pink-400">
                    Together Room · {room.merchantName}
                  </span>
                  <h1 className="text-xl sm:text-2xl font-extrabold heading-tight">
                    Ordering with {room.members.map((m) => m.displayName).join(" & ")}
                  </h1>
                  <div className="flex flex-wrap items-center gap-3 mt-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5" /> {room.memberCount}/{room.maxGuests} guests
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5" /> {room.actionCount}/{room.maxActions} actions used
                    </span>
                    {minutesRemaining !== null && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" /> ~{minutesRemaining} min left
                      </span>
                    )}
                  </div>
                </div>

                {inviteLink && (
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(
                        `🍽️ Join my Gangaram Together Room for ${room.merchantName} (no login needed!): ${inviteLink}`
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500"
                    >
                      <Share2 className="w-3.5 h-3.5" /> Invite on WhatsApp
                    </a>
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border"
                      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                    >
                      {copiedInvite ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedInvite ? "Copied" : "Copy Link"}
                    </button>
                  </div>
                )}
              </div>

              {/* Matches Banner */}
              {room.matches.length > 0 && (
                <div className="rounded-xl p-3 bg-pink-500/15 border border-pink-500/30">
                  <p className="text-xs font-bold text-pink-600 dark:text-pink-300 flex items-center gap-1.5">
                    <Heart className="w-3.5 h-3.5 fill-current" /> Mutual Matches ({room.matches.length})
                  </p>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {room.matches.map((matchId) => {
                      const dish = menuById.get(matchId);
                      return (
                        <button
                          key={matchId}
                          type="button"
                          disabled={busyAction}
                          onClick={() =>
                            runRoomAction(
                              { type: "ADD_ITEM", itemId: matchId, qty: 1 },
                              `Added matched dish ${dish?.name ?? ""}!`
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-pink-600 text-white hover:bg-pink-500"
                        >
                          <Plus className="w-3 h-3" /> {dish?.name ?? matchId}
                          {dish ? ` · ₹${dish.ourPrice}` : ""}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Tab Switcher */}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setActiveTab("cart")}
                className={`flex-1 py-2.5 rounded-xl text-sm font-bold border transition-all ${
                  activeTab === "cart" ? "text-white border-transparent" : ""
                }`}
                style={
                  activeTab === "cart"
                    ? { background: "var(--primary)" }
                    : { background: "var(--surface)", borderColor: "var(--border)" }
                }
              >
                Shared Picks ({room.items.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("swipe")}
                className={`flex-1 py-2.5 rounded-xl text-sm font-bold border transition-all ${
                  activeTab === "swipe" ? "text-white border-transparent" : ""
                }`}
                style={
                  activeTab === "swipe"
                    ? { background: "var(--primary)" }
                    : { background: "var(--surface)", borderColor: "var(--border)" }
                }
              >
                Swipe-to-Match ({room.matches.length} matched)
              </button>
            </div>

            {activeTab === "cart" ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Room Selections + "I'll Have That Too" */}
                <section
                  className="rounded-2xl p-4 border space-y-3"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  <div className="flex items-center justify-between">
                    <h2 className="font-bold text-base">Room Basket</h2>
                    <span className="text-sm font-extrabold">₹{roomTotal}</span>
                  </div>

                  {room.items.length === 0 ? (
                    <p className="text-xs py-6 text-center" style={{ color: "var(--text-secondary)" }}>
                      No dishes picked yet. Add items from the restaurant menu!
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {room.items.map((item) => {
                        const isMine = item.guestId === session.guestId;
                        const ownerName = memberNameById.get(item.guestId) ?? "Guest";
                        return (
                          <div
                            key={item.selectionKey}
                            className="p-3 rounded-xl border flex items-center justify-between gap-2"
                            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-bold truncate">{item.name}</p>
                              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                                Picked by {isMine ? "You" : ownerName} · Qty {item.qty} · ₹
                                {item.ourPrice * item.qty}
                              </p>
                            </div>
                            {isMine ? (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() =>
                                  runRoomAction(
                                    { type: "REMOVE_ITEM", itemId: item.itemId },
                                    `Removed ${item.name}`
                                  )
                                }
                                className="p-2 rounded-lg text-red-500 hover:bg-red-500/10"
                                aria-label={`Remove ${item.name}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() =>
                                  runRoomAction(
                                    {
                                      type: "COPY_PARTNER_ITEM",
                                      itemId: item.itemId,
                                      sourceGuestId: item.guestId,
                                    },
                                    `Added "${item.name}" to your picks too!`
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-pink-600 text-white hover:bg-pink-500 whitespace-nowrap"
                              >
                                I&apos;ll Have That Too
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleMoveToCheckout()}
                    disabled={
                      room.items.length === 0 ||
                      loadingMenu ||
                      Boolean(menuError) ||
                      movingToCheckout
                    }
                    className="w-full py-3 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 disabled:opacity-40"
                    style={{ background: "var(--primary)" }}
                  >
                    {movingToCheckout ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" /> Verifying Live Menu...
                      </>
                    ) : (
                      <>
                        <ShoppingBag className="w-4 h-4" /> Move Room Basket to Checkout
                      </>
                    )}
                  </button>
                  {menuError && (
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400 font-medium">
                      Live menu must load before checkout. Retry loading the menu first.
                    </p>
                  )}
                </section>

                {/* Live Merchant Menu */}
                <section
                  className="rounded-2xl p-4 border space-y-3"
                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                >
                  <h2 className="font-bold text-base">Add from {room.merchantName}</h2>
                  {loadingMenu ? (
                    <div className="py-8 flex justify-center">
                      <Loader2 className="w-5 h-5 animate-spin" />
                    </div>
                  ) : menuError ? (
                    <div
                      role="alert"
                      className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 space-y-2.5 text-xs"
                    >
                      <p className="font-semibold text-red-600 dark:text-red-400 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 shrink-0" /> {menuError}
                      </p>
                      <button
                        type="button"
                        onClick={() => setMenuReloadSeq((n) => n + 1)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold text-white"
                        style={{ background: "var(--primary)" }}
                      >
                        <RefreshCw className="w-3.5 h-3.5" /> Retry Menu Load
                      </button>
                    </div>
                  ) : menuItems.length === 0 ? (
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      No available menu items loaded.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                      {menuItems.map((dish) => (
                        <div
                          key={dish.id}
                          className="p-2.5 rounded-xl border flex items-center justify-between gap-2"
                          style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold truncate">{dish.name}</p>
                            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                              {dish.category} · ₹{dish.ourPrice}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() =>
                              runRoomAction(
                                { type: "ADD_ITEM", itemId: dish.id, qty: 1 },
                                `Added ${dish.name}`
                              )
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold text-white shrink-0"
                            style={{ background: "var(--primary)" }}
                          >
                            <Plus className="w-3.5 h-3.5" /> Add
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              /* Batched 5-Swipe Swipe-to-Match */
              <section
                className="rounded-2xl p-6 border max-w-md mx-auto w-full text-center space-y-4"
                style={{ background: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
                  <span>Batched sync: {pendingSwipes.length}/{SWIPE_BATCH_SIZE} swipes buffered</span>
                  <span>Matches show only when both like</span>
                </div>

                {currentSwipeCard ? (
                  <div
                    className="rounded-2xl p-6 border space-y-2"
                    style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                  >
                    <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-orange-500/15 text-orange-600">
                      {currentSwipeCard.category}
                    </span>
                    <h3 className="text-xl font-extrabold">{currentSwipeCard.name}</h3>
                    {currentSwipeCard.description && (
                      <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                        {currentSwipeCard.description}
                      </p>
                    )}
                    <p className="text-lg font-extrabold" style={{ color: "var(--primary)" }}>
                      ₹{currentSwipeCard.ourPrice}
                    </p>

                    <div className="flex gap-3 pt-4">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleSwipeDecision("pass")}
                        className="flex-1 py-3 rounded-xl text-sm font-bold border flex items-center justify-center gap-1.5 hover:opacity-90"
                        style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                      >
                        <ThumbsDown className="w-4 h-4 text-slate-500" /> Pass
                      </button>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleSwipeDecision("like")}
                        className="flex-1 py-3 rounded-xl text-sm font-bold text-white bg-pink-600 hover:bg-pink-500 flex items-center justify-center gap-1.5"
                      >
                        <ThumbsUp className="w-4 h-4" /> Want This!
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="py-8 space-y-2">
                    <Sparkles className="w-8 h-8 mx-auto text-pink-500" />
                    <p className="font-bold">You swiped all available dishes!</p>
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      Tap Refresh Room once your partner finishes swiping to see mutual matches.
                    </p>
                  </div>
                )}

                {pendingSwipes.length > 0 && unswipedMenu.length === 0 && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => flushSwipeBatch(pendingSwipes, true)}
                    className="w-full py-2.5 rounded-xl text-xs font-bold text-white"
                    style={{ background: "var(--primary)" }}
                  >
                    Sync Final {pendingSwipes.length} Swipes
                  </button>
                )}
              </section>
            )}
          </>
        )}
      </main>
      <Footer />
      <BottomNav />
    </div>
  );
}
