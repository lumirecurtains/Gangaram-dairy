"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { collection, doc, getDoc, getDocs, limit, query } from "firebase/firestore";
import { getFirebaseFirestore } from "@/lib/firebase";
import { useCart, useLocation } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";
import { VegIndicator } from "@/lib/components/menu/DishCardShell";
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
  bindAtomicRoomStorage,
  clearPendingJoinToken,
  clearRoomIdentity,
  commitRotatedGuestSession,
  getOrCreateClientJoinKey,
  readDurableRoomIdentity,
  readPendingJoinToken,
  readSessionStorageRoomSession,
  safeProbeRoomSession,
  saveHostRoomSession,
  setInMemoryRoomSession,
  subscribeRoomSyncChannel,
  sweepExpiredRoomIdentities,
  withRoomJoinLock,
  writePendingJoinToken,
  type DurableRoomIdentityRecord,
  type RecoveryDurability,
  type RoomSessionRecord,
} from "@/lib/together/roomIdentity";
import {
  Heart,
  Users,
  RefreshCw,
  Share2,
  Copy,
  Check,
  Loader2,
  Plus,
  Minus,
  Trash2,
  Sparkles,
  ShoppingBag,
  Clock,
  ThumbsUp,
  ThumbsDown,
  AlertTriangle,
  ArrowLeft,
  UserX,
  XCircle,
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

type StoredGuestSession = RoomSessionRecord;
type PendingSwipeItem = { itemId: string; decision: "like" | "pass" };

const SWIPE_BATCH_SIZE = 5;
const SWIPE_THRESHOLD_PX = 60;

function getPendingSwipesKey(roomId: string, guestId: string): string {
  return `together_room_swipes_${roomId}_${guestId}`;
}

function readPendingSwipesFromStorage(roomId: string, guestId: string): PendingSwipeItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(getPendingSwipesKey(roomId, guestId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is PendingSwipeItem =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>).itemId === "string" &&
        ((entry as Record<string, unknown>).decision === "like" ||
          (entry as Record<string, unknown>).decision === "pass")
    );
  } catch {
    return [];
  }
}

function writePendingSwipesToStorage(
  roomId: string,
  guestId: string,
  swipes: ReadonlyArray<PendingSwipeItem>
): void {
  if (typeof window === "undefined") return;
  try {
    const key = getPendingSwipesKey(roomId, guestId);
    if (swipes.length === 0) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(swipes));
    }
  } catch {
    // Non-fatal: blocked storage must never throw
  }
}

function clearPendingSwipesFromStorage(roomId: string, guestId?: string | null): void {
  if (typeof window === "undefined" || !guestId) return;
  try {
    window.sessionStorage.removeItem(getPendingSwipesKey(roomId, guestId));
  } catch {
    // Non-fatal
  }
}

function makeActionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return `act_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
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
  const [queryJoinRejected, setQueryJoinRejected] = useState(false);
  const [joinName, setJoinName] = useState<string>("");
  const [joining, setJoining] = useState(false);
  const [reclaiming, setReclaiming] = useState(false);
  const [durableIdentity, setDurableIdentity] = useState<DurableRoomIdentityRecord | null>(null);
  const [reclaimCandidate, setReclaimCandidate] = useState<{
    guestId: string;
    displayName: string;
    canReclaimWithInvite: boolean;
  } | null>(null);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [recoveryDurability, setRecoveryDurability] = useState<RecoveryDurability>("durable");

  const [room, setRoom] = useState<SanitizedRoom | null>(null);
  const [loadingRoom, setLoadingRoom] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [roomExpired, setRoomExpired] = useState(false);
  const [roomClosed, setRoomClosed] = useState(false);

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

  // Local 5-swipe buffer (strictly 1 server write per 5 swipes, persisted to sessionStorage)
  const [pendingSwipes, setPendingSwipes] = useState<PendingSwipeItem[]>([]);
  const swipesHydratedForRef = useRef<string | null>(null);

  // Horizontal touch/pointer swipe gesture tracking (TWP-009)
  const swipePointerRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const [swipeDragX, setSwipeDragX] = useState(0);

  const checkAtomicStorage = useCallback(async (forceRebind = false) => {
    const bound = await bindAtomicRoomStorage(undefined, { forceRebind });
    setStorageBlocked(!bound.ok);
    return bound.ok;
  }, []);

  // Initialize session, #join= reload survival (TWP-003), reject ?join= query param,
  // probe sibling tabs via BroadcastChannel, and load durable guest recovery record (TWP-010)
  useEffect(() => {
    if (!roomId || typeof window === "undefined") return;
    let active = true;

    const extractFragmentJoin = (hash: string): string => {
      if (!hash.startsWith("#join=")) return "";
      try {
        return decodeURIComponent(hash.slice("#join=".length)).trim();
      } catch {
        return hash.slice("#join=".length).trim();
      }
    };

    const init = async () => {
      void sweepExpiredRoomIdentities();

      // Strictly reject ?join= query string fallback: scrub URL and ask host for #join= link
      const sp = new URLSearchParams(window.location.search);
      if (sp.has("join")) {
        sp.delete("join");
        const cleanSearch = sp.toString();
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ""}`
        );
        if (active) {
          setQueryJoinRejected(true);
          setRoomError(
            "Query-string invite links (?join=) are not supported for security. Ask the host to share a #join= link."
          );
        }
      }

      // Pre-join #join= reload survival: save to sessionStorage BEFORE scrubbing URL hash
      const fragmentToken = extractFragmentJoin(window.location.hash);
      if (fragmentToken) {
        writePendingJoinToken(roomId, fragmentToken);
        window.history.replaceState(null, "", window.location.pathname);
        if (active) {
          setJoinTokenFromUrl(fragmentToken);
          setQueryJoinRejected(false);
        }
      } else {
        const storedPending = readPendingJoinToken(roomId);
        if (storedPending && active) {
          setJoinTokenFromUrl(storedPending);
        }
      }

      // 1. Check current-tab session (RAM or sessionStorage)
      const existingSession = readSessionStorageRoomSession(roomId);
      if (existingSession) {
        if (active) {
          setSession(existingSession);
          setLoadingRoom(true);
        }
        return;
      }

      // 2. Probe live sibling tabs via BroadcastChannel (adopts host or guest live RAM session)
      const probed = await safeProbeRoomSession(roomId, 150);
      if (!active) return;
      if (probed) {
        if (probed.role === "host") {
          saveHostRoomSession(roomId, probed);
        } else {
          setInMemoryRoomSession(roomId, probed);
          clearPendingJoinToken(roomId);
          try {
            window.sessionStorage.setItem(
              `together_room_session_${roomId}`,
              JSON.stringify(probed)
            );
          } catch {
            // Ignore
          }
        }
        setSession(probed);
        setLoadingRoom(true);
        return;
      }

      // 3. Check atomic storage availability & durable guest crash-recovery record
      const storageOk = await checkAtomicStorage(false);
      if (!active) return;
      if (storageOk) {
        const durable = await readDurableRoomIdentity(roomId);
        if (active && durable) {
          setDurableIdentity(durable);
          if (durable.guestId && durable.recoveryToken) {
            setReclaimCandidate({
              guestId: durable.guestId,
              displayName: durable.displayName || "Partner",
              canReclaimWithInvite: false,
            });
          }
        }
      }

      if (active) {
        setLoadingRoom(false);
      }
    };

    void init();

    const handleHashChange = () => {
      const fresh = extractFragmentJoin(window.location.hash);
      if (fresh) {
        writePendingJoinToken(roomId, fresh);
        window.history.replaceState(null, "", window.location.pathname);
        setJoinTokenFromUrl(fresh);
        setQueryJoinRejected(false);
        setRoomError(null);
      }
    };

    window.addEventListener("hashchange", handleHashChange);
    return () => {
      active = false;
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, [roomId, checkAtomicStorage]);

  // Subscribe to cross-tab BroadcastChannel sync (live host duplication, guest rotation, invalidation)
  useEffect(() => {
    if (!roomId || typeof window === "undefined") return;
    return subscribeRoomSyncChannel(roomId, {
      getActiveSession: () => session,
      onSessionAdopted: (adopted) => {
        setSession(adopted);
        setReclaimCandidate(null);
        setRoomError(null);
      },
      onRoomInvalidated: (reason) => {
        clearPendingSwipesFromStorage(roomId, session?.guestId);
        setPendingSwipes([]);
        setSession(null);
        setRoom(null);
        if (reason === "ROOM_CLOSED") {
          setRoomClosed(true);
        } else if (reason === "ROOM_EXPIRED") {
          setRoomExpired(true);
        }
      },
    });
  }, [roomId, session]);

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
            const isClosed = data.code === "ROOM_CLOSED";
            if (isClosed) setRoomClosed(true);
            else setRoomExpired(true);
            clearPendingSwipesFromStorage(roomId, creds.guestId);
            setPendingSwipes([]);
            await clearRoomIdentity(roomId, isClosed ? "ROOM_CLOSED" : "ROOM_EXPIRED");
            setSession(null);
            setRoom(null);
          } else if (res.status === 403 && data.code === "NOT_ROOM_MEMBER") {
            clearPendingSwipesFromStorage(roomId, creds.guestId);
            setPendingSwipes([]);
            await clearRoomIdentity(roomId, "NOT_ROOM_MEMBER");
            setSession(null);
            setRoom(null);
          }
          setRoomError(data.error || "Unable to load room.");
          return;
        }
        setRoom(data.room);
        setRoomExpired(false);
        setRoomClosed(false);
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

  // Rehydrate persisted pendingSwipes on reload/session ready, filtering out already-synced room.mySwipes
  useEffect(() => {
    if (!roomId || !session?.guestId || !room) return;
    const key = `${roomId}:${session.guestId}`;
    const syncedIds = new Set(Object.keys(room.mySwipes ?? {}));
    if (swipesHydratedForRef.current !== key) {
      swipesHydratedForRef.current = key;
      const restored = readPendingSwipesFromStorage(roomId, session.guestId).filter(
        (entry) => !syncedIds.has(entry.itemId)
      );
      setPendingSwipes(restored);
      writePendingSwipesToStorage(roomId, session.guestId, restored);
    } else {
      setPendingSwipes((prev) => {
        const filtered = prev.filter((entry) => !syncedIds.has(entry.itemId));
        if (filtered.length !== prev.length) {
          writePendingSwipesToStorage(roomId, session.guestId, filtered);
          return filtered;
        }
        return prev;
      });
    }
  }, [roomId, session?.guestId, room]);

  // Persist pendingSwipes to sessionStorage whenever buffered swipes change
  useEffect(() => {
    if (!roomId || !session?.guestId) return;
    if (swipesHydratedForRef.current !== `${roomId}:${session.guestId}`) return;
    writePendingSwipesToStorage(roomId, session.guestId, pendingSwipes);
  }, [roomId, session?.guestId, pendingSwipes]);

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

  const handleReclaimSession = async (override?: {
    guestId: string;
    useInviteToken?: boolean;
  }) => {
    if (!roomId || reclaiming || storageBlocked) return;
    setReclaiming(true);
    setRoomError(null);
    try {
      await withRoomJoinLock(roomId, async () => {
        const keyRes = await getOrCreateClientJoinKey(roomId);
        if (!keyRes.ok) {
          setStorageBlocked(true);
          return;
        }

        const targetGuestId = override?.guestId ?? reclaimCandidate?.guestId ?? durableIdentity?.guestId ?? "";
        const useInvite = override?.useInviteToken ?? (reclaimCandidate?.canReclaimWithInvite && !keyRes.record.recoveryToken);
        const bodyPayload: Record<string, unknown> = {
          guestId: targetGuestId,
          clientJoinKey: keyRes.record.clientJoinKey,
        };
        if (!useInvite && keyRes.record.recoveryToken) {
          bodyPayload.recoveryToken = keyRes.record.recoveryToken;
        } else if (joinTokenFromUrl) {
          bodyPayload.joinToken = joinTokenFromUrl;
        }

        const res = await fetch(`/api/v1/together/rooms/${encodeURIComponent(roomId)}/reclaim`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bodyPayload),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 410) {
            const isClosed = data.code === "ROOM_CLOSED";
            if (isClosed) setRoomClosed(true);
            else setRoomExpired(true);
            await clearRoomIdentity(roomId, isClosed ? "ROOM_CLOSED" : "ROOM_EXPIRED");
            setReclaimCandidate(null);
            setDurableIdentity(null);
          } else if (
            res.status === 403 &&
            (data.code === "INVALID_RECOVERY_CREDENTIAL" ||
              data.code === "NOT_ROOM_MEMBER" ||
              data.code === "HOST_RECLAIM_FORBIDDEN")
          ) {
            await clearRoomIdentity(roomId, data.code || "INVALID_RECOVERY_CREDENTIAL");
            setReclaimCandidate(null);
            setDurableIdentity(null);
          } else if (res.status === 403 || res.status === 404) {
            clearPendingJoinToken(roomId);
          }
          setRoomError(data.error || "Could not reconnect to room.");
          showToast(data.error || "Could not reconnect to room.", "error");
          return;
        }

        const expiresAtMs = data.room?.expiresAt
          ? new Date(data.room.expiresAt).getTime()
          : Date.now() + 45 * 60 * 1000;

        const committed = await commitRotatedGuestSession({
          roomId,
          clientJoinKey: keyRes.record.clientJoinKey,
          guestId: data.guestCredentials.guestId,
          guestToken: data.guestCredentials.guestToken,
          displayName: data.guestCredentials.displayName,
          recoveryToken: data.guestCredentials.recoveryToken,
          recoveryGeneration: Number(data.guestCredentials.recoveryGeneration ?? 1),
          expiresAtMs,
          backend: keyRes.backend,
        });

        setRecoveryDurability(committed.recoveryDurability);
        setSession(committed.session);
        setRoom(data.room);
        setReclaimCandidate(null);
        showToast("Reconnected to Together Room!", "success");
      });
    } catch {
      showToast("Network error while reconnecting.", "error");
    } finally {
      setReclaiming(false);
    }
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomId || !joinTokenFromUrl || storageBlocked) {
      showToast("Missing invite token — ask the host for a fresh room link.", "error");
      return;
    }
    setJoining(true);
    setRoomError(null);
    try {
      await withRoomJoinLock(roomId, async () => {
        const keyRes = await getOrCreateClientJoinKey(roomId);
        if (!keyRes.ok) {
          setStorageBlocked(true);
          return;
        }

        const res = await fetch(`/api/v1/together/rooms/${encodeURIComponent(roomId)}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            joinToken: joinTokenFromUrl,
            clientJoinKey: keyRes.record.clientJoinKey,
            displayName: joinName.trim() || "Partner",
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 409 && data.code === "ALREADY_JOINED" && data.existingGuestId) {
            setReclaimCandidate({
              guestId: String(data.existingGuestId),
              displayName: String(data.existingDisplayName || "Partner"),
              canReclaimWithInvite: Boolean(data.canReclaimWithInvite),
            });
            setRoomError("You already joined this room from this browser. Reconnect below.");
            return;
          }
          if (res.status === 410) {
            const isClosed = data.code === "ROOM_CLOSED";
            if (isClosed) setRoomClosed(true);
            else setRoomExpired(true);
            await clearRoomIdentity(roomId, isClosed ? "ROOM_CLOSED" : "ROOM_EXPIRED");
          } else if (res.status === 403 || res.status === 404) {
            clearPendingJoinToken(roomId);
          }
          setRoomError(data.error || "Could not join room.");
          showToast(data.error || "Could not join room", "error");
          return;
        }

        const expiresAtMs = data.room?.expiresAt
          ? new Date(data.room.expiresAt).getTime()
          : Date.now() + 45 * 60 * 1000;

        const committed = await commitRotatedGuestSession({
          roomId,
          clientJoinKey: keyRes.record.clientJoinKey,
          guestId: data.guestCredentials.guestId,
          guestToken: data.guestCredentials.guestToken,
          displayName: data.guestCredentials.displayName,
          recoveryToken: data.guestCredentials.recoveryToken,
          recoveryGeneration: 1,
          expiresAtMs,
          backend: keyRes.backend,
        });

        setRecoveryDurability(committed.recoveryDurability);
        setSession(committed.session);
        setRoom(data.room);
        showToast("Joined Together Room!", "success");
      });
    } catch {
      showToast("Network error while joining room.", "error");
    } finally {
      setJoining(false);
    }
  };

  const runRoomAction = async (
    payload: Record<string, unknown>,
    successMsg?: string,
    options?: { suppressErrorToast?: boolean }
  ): Promise<{ ok: boolean; status?: number; data?: Record<string, unknown> }> => {
    if (!session || !roomId) return { ok: false };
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
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        if (res.status === 410) {
          const isClosed = data.code === "ROOM_CLOSED";
          if (isClosed) setRoomClosed(true);
          else setRoomExpired(true);
          clearPendingSwipesFromStorage(roomId, session.guestId);
          setPendingSwipes([]);
          await clearRoomIdentity(roomId, isClosed ? "ROOM_CLOSED" : "ROOM_EXPIRED");
          setSession(null);
          setRoom(null);
        } else if (res.status === 403 && data.code === "NOT_ROOM_MEMBER") {
          clearPendingSwipesFromStorage(roomId, session.guestId);
          setPendingSwipes([]);
          await clearRoomIdentity(roomId, "NOT_ROOM_MEMBER");
          setSession(null);
          setRoom(null);
        }
        if (!options?.suppressErrorToast) {
          showToast(
            typeof data.error === "string" ? data.error : "Action failed",
            "error"
          );
        }
        return { ok: false, status: res.status, data };
      }
      if (payload.type === "CLOSE_ROOM") {
        clearPendingSwipesFromStorage(roomId, session.guestId);
        setPendingSwipes([]);
        await clearRoomIdentity(roomId, "ROOM_CLOSED");
        setRoomClosed(true);
        setSession(null);
        setRoom(null);
        showToast("Room closed.", "success");
        return { ok: true, status: res.status, data };
      }
      setRoom(data.room as SanitizedRoom);
      if (successMsg) showToast(successMsg, "success");
      return { ok: true, status: res.status, data };
    } catch {
      showToast("Network error — try again.", "error");
      return { ok: false };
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
    batch: PendingSwipeItem[],
    finalBatch: boolean,
    allowRecoveryRetry = true
  ) => {
    if (batch.length === 0) return;
    const res = await runRoomAction(
      {
        type: "SWIPE_BATCH",
        swipes: batch,
        finalBatch,
      },
      `Saved ${batch.length} swipes!`,
      { suppressErrorToast: allowRecoveryRetry }
    );
    if (res.ok) {
      setPendingSwipes([]);
      if (roomId && session?.guestId) {
        writePendingSwipesToStorage(roomId, session.guestId, []);
      }
      return;
    }

    // TWP-009: Recover cleanly when 1+ items in a swipe batch became unavailable
    if (
      res.status === 400 &&
      res.data?.code === "ITEM_UNAVAILABLE_OR_WRONG_MERCHANT" &&
      Array.isArray(res.data.unavailableItemIds)
    ) {
      const badIds = new Set(
        res.data.unavailableItemIds.filter((id): id is string => typeof id === "string")
      );
      if (badIds.size > 0) {
        const remainingHealthy = batch.filter((s) => !badIds.has(s.itemId));
        setAllMenuItems((prev) => prev.filter((item) => !badIds.has(item.id)));
        setPendingSwipes(remainingHealthy);
        if (roomId && session?.guestId) {
          writePendingSwipesToStorage(roomId, session.guestId, remainingHealthy);
        }
        showToast("Removed unavailable dish from swipe batch", "error");

        const batchIds = new Set(batch.map((s) => s.itemId));
        const deckRemainingAfterPrune = unswipedMenu.filter(
          (item) => !badIds.has(item.id) && !batchIds.has(item.id)
        ).length;
        if (
          allowRecoveryRetry &&
          remainingHealthy.length > 0 &&
          (remainingHealthy.length >= SWIPE_BATCH_SIZE ||
            deckRemainingAfterPrune === 0 ||
            finalBatch)
        ) {
          await flushSwipeBatch(
            remainingHealthy.slice(0, SWIPE_BATCH_SIZE),
            remainingHealthy.length < SWIPE_BATCH_SIZE,
            false
          );
        }
        return;
      }
    }

    if (allowRecoveryRetry && typeof res.data?.error === "string") {
      showToast(res.data.error, "error");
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

  const handleSwipePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (busyAction) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button")) return;
    swipePointerRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
    };
    setSwipeDragX(0);
  };

  const handleSwipePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = swipePointerRef.current;
    if (!active || active.pointerId !== e.pointerId) return;
    const dx = e.clientX - active.startX;
    const dy = e.clientY - active.startY;
    if (Math.abs(dx) > Math.abs(dy)) {
      setSwipeDragX(Math.max(-120, Math.min(120, dx)));
    }
  };

  const handleSwipePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = swipePointerRef.current;
    swipePointerRef.current = null;
    setSwipeDragX(0);
    if (!active || active.pointerId !== e.pointerId || busyAction) return;
    const dx = e.clientX - active.startX;
    const dy = e.clientY - active.startY;
    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      void handleSwipeDecision(dx > 0 ? "like" : "pass");
    }
  };

  const handleSwipePointerCancel = () => {
    swipePointerRef.current = null;
    setSwipeDragX(0);
  };

  // Guest isolation (AUD-06): ONLY the room host sees invite links / WhatsApp share controls
  const inviteLink = useMemo(() => {
    if (typeof window === "undefined" || !roomId) return "";
    if (session?.role !== "host" || !session.joinToken) return "";
    return `${window.location.origin}/together/room/${roomId}#join=${encodeURIComponent(session.joinToken)}`;
  }, [roomId, session?.role, session?.joinToken]);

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
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-4xl mx-auto w-full pb-28 space-y-6 focus:outline-none scroll-mt-20"
      >
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/together"
            className="inline-flex items-center gap-1.5 min-h-[44px] px-2 -ml-2 rounded-lg text-sm font-semibold hover:opacity-80"
            style={{ color: "var(--text-secondary)" }}
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to Together
          </Link>
          {session && room && !roomExpired && (
            <button
              type="button"
              onClick={() => fetchRoom(session)}
              disabled={refreshing}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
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
        ) : roomClosed || roomExpired ? (
          <div
            className="rounded-2xl p-8 text-center border space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <Clock className="w-10 h-10 mx-auto text-amber-800 dark:text-amber-400" aria-hidden="true" />
            <h1 className="text-xl font-bold">
              {roomClosed ? "This Together Room Was Closed" : "This Together Room Expired"}
            </h1>
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {roomClosed
                ? "The host closed this shared room. Start a new room from /together anytime!"
                : "Shared rooms stay open for 45 minutes. Start a fresh room from /together!"}
            </p>
            <Link
              href="/together"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold text-white"
              style={{ background: "var(--primary-fill)" }}
            >
              Create New Room
            </Link>
          </div>
        ) : !session ? (
          <section
            className="rounded-2xl p-6 max-w-md mx-auto border space-y-4"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-pink-500/15 text-pink-800 dark:text-pink-300">
              <Heart className="w-3.5 h-3.5 fill-current" aria-hidden="true" /> Zero-Login Shared Room
            </div>

            {storageBlocked ? (
              <div className="space-y-3">
                <h1 className="text-xl font-extrabold heading-tight">Site Storage Required</h1>
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-400 text-xs font-semibold flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Browser site storage is blocked or unavailable. Please allow site storage for
                    this page to join a Together Room safely.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void checkAtomicStorage(true)}
                  className="w-full min-h-[44px] py-2.5 rounded-xl text-xs font-bold text-white"
                  style={{ background: "var(--primary-fill)" }}
                >
                  Retry Storage Check
                </button>
              </div>
            ) : reclaimCandidate ? (
              <div className="space-y-3">
                <h1 className="text-2xl font-extrabold heading-tight">Reconnect to Your Room</h1>
                <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  Your previous guest session can be restored safely without taking an extra slot.
                </p>
                {roomError && (
                  <div role="alert" className="p-3 rounded-xl bg-red-500/10 text-red-700 dark:text-red-400 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" /> {roomError}
                  </div>
                )}
                <button
                  type="button"
                  disabled={reclaiming || storageBlocked}
                  onClick={() => void handleReclaimSession()}
                  className="w-full min-h-[44px] py-3 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50"
                  style={{ background: "var(--primary-fill)" }}
                >
                  {reclaiming ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  )}
                  Reconnect as {reclaimCandidate.displayName}
                </button>
              </div>
            ) : !joinTokenFromUrl && !queryJoinRejected ? (
              <div className="space-y-3">
                <h1 className="text-xl font-extrabold heading-tight">Host Session Ended</h1>
                <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  Host sessions remain active only while your browser tab stays open; friends
                  already in the room can continue ordering until it expires in 45 minutes.
                </p>
                {roomError && (
                  <div role="alert" className="p-3 rounded-xl bg-red-500/10 text-red-700 dark:text-red-400 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" /> {roomError}
                  </div>
                )}
                <Link
                  href="/together"
                  className="inline-flex w-full min-h-[44px] items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold text-white"
                  style={{ background: "var(--primary-fill)" }}
                >
                  Create New Room
                </Link>
              </div>
            ) : (
              <>
                <h1 className="text-2xl font-extrabold heading-tight">Join Your Partner&apos;s Room</h1>
                <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  No login or app download needed. Enter your first name to pick dishes and swipe to match.
                </p>
                {roomError && (
                  <div role="alert" className="p-3 rounded-xl bg-red-500/10 text-red-700 dark:text-red-400 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" /> {roomError}
                  </div>
                )}
                {!joinTokenFromUrl ? (
                  <p className="text-xs text-amber-800 dark:text-amber-400 font-semibold">
                    Ask the host to share a fresh #join= invite link.
                  </p>
                ) : (
                  <form onSubmit={handleJoinRoom} className="space-y-3">
                    <div>
                      <label htmlFor="room-join-name" className="block text-xs font-bold mb-1" style={{ color: "var(--text-secondary)" }}>
                        Your Name
                      </label>
                      <input
                        id="room-join-name"
                        name="joinName"
                        type="text"
                        maxLength={32}
                        value={joinName}
                        onChange={(e) => setJoinName(e.target.value)}
                        placeholder="Your name (e.g., Priya, Aman)"
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border text-sm outline-none focus:border-[var(--primary)]"
                        style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={joining || storageBlocked}
                      className="w-full min-h-[44px] py-3 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50"
                      style={{ background: "var(--primary-fill)" }}
                    >
                      {joining ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Users className="w-4 h-4" aria-hidden="true" />}
                      Join Room Now
                    </button>
                  </form>
                )}
              </>
            )}
          </section>
        ) : !room ? (
          <div
            className="rounded-2xl p-6 text-center border space-y-3"
            style={{ background: "var(--surface)", borderColor: "var(--border)" }}
          >
            <AlertTriangle className="w-8 h-8 mx-auto text-amber-800 dark:text-amber-400" aria-hidden="true" />
            <p className="font-semibold">{roomError || "Room could not be loaded."}</p>
            <button
              type="button"
              onClick={() => fetchRoom(session)}
              className="inline-flex items-center justify-center min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-white"
              style={{ background: "var(--primary-fill)" }}
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            {/* Post-rotation degraded durability banners (AUD-15) */}
            {recoveryDurability === "tab_only" && (
              <div
                role="status"
                className="rounded-xl p-3 border border-amber-500/30 bg-amber-500/10 text-xs font-medium text-amber-800 dark:text-amber-400 flex items-center gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  Keep a room tab open — crash-recovery storage failed for this browser session.
                </span>
              </div>
            )}
            {recoveryDurability === "memory_only" && (
              <div
                role="alert"
                className="rounded-xl p-3 border border-red-500/30 bg-red-500/10 text-xs font-medium text-red-700 dark:text-red-400 flex items-center gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  Do not refresh or close this tab — browser storage is unavailable, so your room
                  session is held in memory only.
                </span>
              </div>
            )}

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
                  <span className="text-xs font-bold uppercase tracking-wider text-pink-800 dark:text-pink-300">
                    Together Room · {room.merchantName}
                  </span>
                  <h1 className="text-xl sm:text-2xl font-extrabold heading-tight">
                    Ordering with {room.members.map((m) => m.displayName).join(" & ")}
                  </h1>
                  <div className="flex flex-wrap items-center gap-3 mt-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5" aria-hidden="true" /> {room.memberCount}/{room.maxGuests} participants
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" /> {room.actionCount}/{room.maxActions} actions used
                    </span>
                    {minutesRemaining !== null && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" /> ~{minutesRemaining} min left
                      </span>
                    )}
                  </div>
                </div>

                {session.role === "host" && (
                  <div className="flex flex-wrap gap-2">
                    {inviteLink && (
                      <>
                        <a
                          href={`https://wa.me/?text=${encodeURIComponent(
                            `🍽️ Join my Gangaram Together Room for ${room.merchantName} (no login needed!): ${inviteLink}`
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800"
                        >
                          <Share2 className="w-3.5 h-3.5" aria-hidden="true" /> Invite on WhatsApp
                        </a>
                        <button
                          type="button"
                          onClick={handleCopyInvite}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border"
                          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                        >
                          {copiedInvite ? <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                          {copiedInvite ? "Copied" : "Copy Link"}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void runRoomAction({ type: "CLOSE_ROOM" })}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border border-red-500/30 text-red-700 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50"
                      style={{ background: "var(--surface)" }}
                    >
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" /> Close Room
                    </button>
                  </div>
                )}
              </div>

              {/* Host-Only Participant Moderation (AUD-18a) */}
              {session.role === "host" && room.members.some((m) => m.role === "guest") && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {room.members
                    .filter((m) => m.role === "guest")
                    .map((guest) => (
                      <span
                        key={guest.guestId}
                        className="inline-flex items-center gap-1.5 pl-3 pr-1 rounded-full text-xs border"
                        style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                      >
                        <span>{guest.displayName}</span>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() =>
                            void runRoomAction(
                              { type: "REMOVE_GUEST", targetGuestId: guest.guestId },
                              `Removed ${guest.displayName}`
                            )
                          }
                          className="inline-flex items-center justify-center gap-1 min-h-[44px] px-2.5 rounded-full text-red-700 dark:text-red-400 hover:opacity-80 font-bold disabled:opacity-50"
                          aria-label={`Remove ${guest.displayName}`}
                        >
                          <UserX className="w-3.5 h-3.5" aria-hidden="true" /> Remove
                        </button>
                      </span>
                    ))}
                </div>
              )}

              {/* Matches Banner */}
              <div aria-live="polite" aria-atomic="true">
                {room.matches.length > 0 && (
                  <div className="rounded-xl p-3 bg-pink-500/15 border border-pink-500/30">
                    <p className="text-xs font-bold text-pink-800 dark:text-pink-300 flex items-center gap-1.5">
                      <Heart className="w-3.5 h-3.5 fill-current" aria-hidden="true" /> Mutual Matches ({room.matches.length})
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
                            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-full text-xs font-bold bg-pink-700 hover:bg-pink-800 text-white"
                          >
                            <Plus className="w-3.5 h-3.5" aria-hidden="true" /> {dish?.name ?? matchId}
                            {dish ? ` · ₹${dish.ourPrice}` : ""}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Tab Switcher (WAI-ARIA Tabs) */}
            <div role="tablist" aria-label="Shared Room views" className="flex gap-2">
              <button
                id="room-tab-cart"
                role="tab"
                type="button"
                aria-selected={activeTab === "cart"}
                aria-controls="room-panel-cart"
                onClick={() => setActiveTab("cart")}
                className={`flex-1 min-h-[44px] py-2.5 rounded-xl text-sm font-bold border transition-all ${
                  activeTab === "cart" ? "text-white border-transparent" : ""
                }`}
                style={
                  activeTab === "cart"
                    ? { background: "var(--primary-fill)" }
                    : { background: "var(--surface)", borderColor: "var(--border)" }
                }
              >
                Shared Picks ({room.items.length})
              </button>
              <button
                id="room-tab-swipe"
                role="tab"
                type="button"
                aria-selected={activeTab === "swipe"}
                aria-controls="room-panel-swipe"
                onClick={() => setActiveTab("swipe")}
                className={`flex-1 min-h-[44px] py-2.5 rounded-xl text-sm font-bold border transition-all ${
                  activeTab === "swipe" ? "text-white border-transparent" : ""
                }`}
                style={
                  activeTab === "swipe"
                    ? { background: "var(--primary-fill)" }
                    : { background: "var(--surface)", borderColor: "var(--border)" }
                }
              >
                Swipe-to-Match ({room.matches.length} matched)
              </button>
            </div>

            {activeTab === "cart" ? (
              <div
                id="room-panel-cart"
                role="tabpanel"
                aria-labelledby="room-tab-cart"
                className="grid grid-cols-1 md:grid-cols-2 gap-5"
              >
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
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() =>
                                    item.qty > 1
                                      ? void runRoomAction(
                                          {
                                            type: "ADD_ITEM",
                                            itemId: item.itemId,
                                            mode: "set",
                                            qty: item.qty - 1,
                                          },
                                          `Updated ${item.name} qty to ${item.qty - 1}`
                                        )
                                      : void runRoomAction(
                                          { type: "REMOVE_ITEM", itemId: item.itemId },
                                          `Removed ${item.name}`
                                        )
                                  }
                                  className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg border text-sm font-bold disabled:opacity-40"
                                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                                  aria-label={
                                    item.qty > 1
                                      ? `Decrease ${item.name} quantity`
                                      : `Remove ${item.name}`
                                  }
                                >
                                  {item.qty > 1 ? (
                                    <Minus className="w-4 h-4" aria-hidden="true" />
                                  ) : (
                                    <Trash2 className="w-4 h-4 text-red-700 dark:text-red-400" aria-hidden="true" />
                                  )}
                                </button>
                                <span
                                  className="min-w-[1.5rem] text-center text-xs font-extrabold tabular-nums"
                                  aria-label={`Quantity ${item.qty}`}
                                >
                                  {item.qty}
                                </span>
                                <button
                                  type="button"
                                  disabled={busyAction || item.qty >= 10}
                                  onClick={() =>
                                    void runRoomAction(
                                      {
                                        type: "ADD_ITEM",
                                        itemId: item.itemId,
                                        mode: "set",
                                        qty: item.qty + 1,
                                      },
                                      `Updated ${item.name} qty to ${item.qty + 1}`
                                    )
                                  }
                                  className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg border text-sm font-bold disabled:opacity-40"
                                  style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                                  aria-label={`Increase ${item.name} quantity`}
                                >
                                  <Plus className="w-4 h-4" />
                                </button>
                              </div>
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
                                className="inline-flex items-center justify-center min-h-[44px] px-3 py-2 rounded-lg text-xs font-bold bg-pink-700 hover:bg-pink-800 text-white whitespace-nowrap"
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
                    className="w-full min-h-[44px] py-3 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 disabled:opacity-40"
                    style={{ background: "var(--primary-fill)" }}
                  >
                    {movingToCheckout ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Verifying Live Menu...
                      </>
                    ) : (
                      <>
                        <ShoppingBag className="w-4 h-4" aria-hidden="true" /> Move Room Basket to Checkout
                      </>
                    )}
                  </button>
                  {menuError && (
                    <p role="alert" className="text-xs text-red-700 dark:text-red-400 font-medium">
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
                      <p className="font-semibold text-red-700 dark:text-red-400 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" /> {menuError}
                      </p>
                      <button
                        type="button"
                        onClick={() => setMenuReloadSeq((n) => n + 1)}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold text-white"
                        style={{ background: "var(--primary-fill)" }}
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Retry Menu Load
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
                          className="p-2.5 rounded-xl border flex items-center justify-between gap-2.5"
                          style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div
                              className="relative w-12 h-12 rounded-lg overflow-hidden shrink-0"
                              style={{ background: "var(--surface-muted)" }}
                            >
                              <SafeFoodImage
                                src={dish.imageUrl}
                                alt={dish.name}
                                sizes="48px"
                                fallbackVariant={dish.veg === false ? "non_veg" : "veg"}
                                className="object-cover"
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <VegIndicator veg={dish.veg ?? true} />
                                <p className="text-sm font-semibold truncate">{dish.name}</p>
                              </div>
                              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                                {dish.category} · ₹{dish.ourPrice}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() =>
                              void runRoomAction(
                                { type: "ADD_ITEM", itemId: dish.id, mode: "increment", delta: 1 },
                                `Added ${dish.name}`
                              )
                            }
                            className="inline-flex items-center justify-center gap-1 min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-bold text-white shrink-0"
                            style={{ background: "var(--primary-fill)" }}
                          >
                            <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add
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
                id="room-panel-swipe"
                role="tabpanel"
                aria-labelledby="room-tab-swipe"
                className="rounded-2xl p-6 border max-w-md mx-auto w-full text-center space-y-4"
                style={{ background: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
                  <span>Batched sync: {pendingSwipes.length}/{SWIPE_BATCH_SIZE} swipes buffered</span>
                  <span>Matches appear when 2+ guests like a dish</span>
                </div>

                <div aria-live="polite" aria-atomic="true">
                  {currentSwipeCard ? (
                    <div
                      onPointerDown={handleSwipePointerDown}
                      onPointerMove={handleSwipePointerMove}
                      onPointerUp={handleSwipePointerUp}
                      onPointerCancel={handleSwipePointerCancel}
                      className="rounded-2xl p-5 border space-y-2.5 select-none transition-transform"
                      style={{
                        background: "var(--bg)",
                        borderColor: "var(--border)",
                        touchAction: "pan-y",
                        transform: swipeDragX !== 0 ? `translateX(${swipeDragX}px)` : undefined,
                      }}
                    >
                      <div
                        className="relative aspect-[16/10] w-full rounded-xl overflow-hidden"
                        style={{ background: "var(--surface-muted)" }}
                      >
                        <SafeFoodImage
                          src={currentSwipeCard.imageUrl}
                          alt={currentSwipeCard.name}
                          sizes="(max-width: 640px) 100vw, 400px"
                          fallbackVariant={currentSwipeCard.veg === false ? "non_veg" : "veg"}
                          className="object-cover"
                        />
                      </div>
                      <div className="flex items-center justify-center gap-2">
                        <VegIndicator veg={currentSwipeCard.veg ?? true} />
                        <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-orange-500/15 text-orange-800 dark:text-orange-300">
                          {currentSwipeCard.category}
                        </span>
                      </div>
                      <h3 className="text-xl font-extrabold">{currentSwipeCard.name}</h3>
                      {currentSwipeCard.description && (
                        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {currentSwipeCard.description}
                        </p>
                      )}
                      <p className="text-lg font-extrabold" style={{ color: "var(--primary)" }}>
                        ₹{currentSwipeCard.ourPrice}
                      </p>

                      <div className="flex gap-3 pt-2">
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleSwipeDecision("pass")}
                          className="flex-1 min-h-[44px] py-3 rounded-xl text-sm font-bold border flex items-center justify-center gap-1.5 hover:opacity-90"
                          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
                        >
                          <ThumbsDown className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" /> Pass
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleSwipeDecision("like")}
                          className="flex-1 min-h-[44px] py-3 rounded-xl text-sm font-bold text-white bg-pink-700 hover:bg-pink-800 flex items-center justify-center gap-1.5"
                        >
                          <ThumbsUp className="w-4 h-4" aria-hidden="true" /> Want This!
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="py-8 space-y-2">
                      <Sparkles className="w-8 h-8 mx-auto text-pink-700 dark:text-pink-300" aria-hidden="true" />
                      <p className="font-bold">You swiped all available dishes!</p>
                      <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                        Tap Refresh Room once your partner finishes swiping to see mutual matches.
                      </p>
                    </div>
                  )}
                </div>

                {pendingSwipes.length > 0 && unswipedMenu.length === 0 && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => flushSwipeBatch(pendingSwipes, true)}
                    className="w-full min-h-[44px] py-2.5 rounded-xl text-xs font-bold text-white"
                    style={{ background: "var(--primary-fill)" }}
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
