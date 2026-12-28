"use client";

// ============================================================
// CLIENT-SIDE ATOMIC ROOM IDENTITY, CROSS-TAB SYNC & RECOVERY
// TWP-003, TWP-010, AUD-06, AUD-15
//
// Strict Storage Tiers (zero mid-session IDB -> localStorage store-hopping):
//   Tier 1 ("idb"): IndexedDB `gangaram_together_v1` / `roomJoinKeys` (short pure tx ONLY)
//   Tier 2 ("locked_localstorage"): ONLY at initial boot when IDB fails AND BOTH
//     `navigator.locks` + writable `localStorage` succeed.
//   Tier 3 (Fail-Closed): returns `{ ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" }`.
//
// Host credentials NEVER touch IDB or localStorage (ephemeral RAM + sessionStorage only).
// Guest `guestToken` NEVER touches IDB or localStorage (RAM + sessionStorage only).
// ============================================================

export const ROOM_IDB_NAME = "gangaram_together_v1";
export const ROOM_IDB_STORE = "roomJoinKeys";
export const ROOM_IDB_VERSION = 1;
export const ROOM_IDENTITY_DEFAULT_TTL_MS = 45 * 60 * 1000;

export type AtomicStorageBackend = "idb" | "locked_localstorage";
export type RecoveryDurability = "durable" | "tab_only" | "memory_only";

export interface RoomSessionRecord {
  guestId: string;
  guestToken: string;
  displayName: string;
  role: "host" | "guest";
  /** Present ONLY for host in ephemeral RAM / sessionStorage; NEVER persisted for guests. */
  joinToken?: string;
  expiresAtMs?: number;
}

export interface DurableRoomIdentityRecord {
  roomId: string;
  clientJoinKey: string;
  guestId: string | null;
  displayName: string | null;
  recoveryToken: string | null;
  recoveryGeneration: number;
  expiresAtMs: number;
  updatedAtMs: number;
}

export type RoomBroadcastEvent =
  | { type: "REQUEST_SESSION"; senderId: string; roomId: string }
  | { type: "SESSION_REPLY"; senderId: string; roomId: string; session: RoomSessionRecord }
  | { type: "SESSION_ROTATED"; senderId: string; roomId: string; session: RoomSessionRecord }
  | { type: "ROOM_INVALIDATED"; senderId: string; roomId: string; reason: string };

export interface BroadcastChannelLike {
  onmessage: ((ev: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface WebLocksLike {
  request<T>(
    name: string,
    options: { mode: "exclusive" },
    callback: () => Promise<T> | T
  ): Promise<T>;
}

export interface RoomIdentityEnv {
  indexedDB?: IDBFactory | null;
  locks?: WebLocksLike | null;
  localStorage?: Storage | null;
  sessionStorage?: Storage | null;
  BroadcastChannel?: (new (name: string) => BroadcastChannelLike) | null;
  getRandomValues?: (arr: Uint8Array) => Uint8Array;
  now?: () => number;
  senderId?: string;
}

export type AtomicStorageBindResult =
  | { ok: true; backend: AtomicStorageBackend }
  | { ok: false; reason: "ATOMIC_STORAGE_UNAVAILABLE" };

export type GetOrCreateJoinKeyResult =
  | { ok: true; backend: AtomicStorageBackend; record: DurableRoomIdentityRecord; created: boolean }
  | { ok: false; reason: "ATOMIC_STORAGE_UNAVAILABLE" };

export interface CommitRotatedGuestSessionResult {
  session: RoomSessionRecord;
  recoveryDurability: RecoveryDurability;
  sessionSaved: boolean;
  durableSaved: boolean;
}

export function getRoomSessionStorageKey(roomId: string): string {
  return `together_room_session_${roomId}`;
}

export function getPendingJoinStorageKey(roomId: string): string {
  return `together_room_pending_join_${roomId}`;
}

export function getLocalJoinKeyStorageKey(roomId: string): string {
  return `together_room_joinkey_${roomId}`;
}

export function getRoomLockName(roomId: string): string {
  return `together_room_join_${roomId}`;
}

export function getRoomBroadcastChannelName(roomId: string): string {
  return `together_room_sync_${roomId}`;
}

// ---- Current-tab in-memory session anchor (zero-throw continuity) ----
const inMemoryRoomSessions = new Map<string, RoomSessionRecord>();
let boundAtomicBackend: AtomicStorageBackend | null = null;
const tabSenderId = `tab_${Math.random().toString(36).slice(2, 10)}`;

export function getInMemoryRoomSession(roomId: string): RoomSessionRecord | null {
  return inMemoryRoomSessions.get(roomId) ?? null;
}

export function setInMemoryRoomSession(roomId: string, session: RoomSessionRecord): void {
  inMemoryRoomSessions.set(roomId, { ...session });
}

export function deleteInMemoryRoomSession(roomId: string): void {
  inMemoryRoomSessions.delete(roomId);
}

export function resetInMemoryRoomSessionsForTests(): void {
  inMemoryRoomSessions.clear();
  boundAtomicBackend = null;
}

export function getBoundAtomicBackend(): AtomicStorageBackend | null {
  return boundAtomicBackend;
}

function resolveEnv(env?: RoomIdentityEnv): Required<RoomIdentityEnv> {
  const g = typeof globalThis !== "undefined" ? (globalThis as Record<string, unknown>) : {};
  const nav = (g.navigator as { locks?: WebLocksLike } | undefined) ?? undefined;
  const cryptoObj = g.crypto as { getRandomValues?: (arr: Uint8Array) => Uint8Array } | undefined;

  let defaultLocal: Storage | null = null;
  let defaultSession: Storage | null = null;
  try {
    defaultLocal = (g.localStorage as Storage | undefined) ?? null;
  } catch {
    defaultLocal = null;
  }
  try {
    defaultSession = (g.sessionStorage as Storage | undefined) ?? null;
  } catch {
    defaultSession = null;
  }

  return {
    indexedDB: env && "indexedDB" in env ? (env.indexedDB ?? null) : ((g.indexedDB as IDBFactory | undefined) ?? null),
    locks: env && "locks" in env ? (env.locks ?? null) : (nav?.locks ?? null),
    localStorage: env && "localStorage" in env ? (env.localStorage ?? null) : defaultLocal,
    sessionStorage: env && "sessionStorage" in env ? (env.sessionStorage ?? null) : defaultSession,
    BroadcastChannel:
      env && "BroadcastChannel" in env
        ? (env.BroadcastChannel ?? null)
        : ((g.BroadcastChannel as (new (name: string) => BroadcastChannelLike) | undefined) ?? null),
    getRandomValues:
      env?.getRandomValues ??
      ((arr: Uint8Array) => {
        if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
          return cryptoObj.getRandomValues(arr);
        }
        for (let i = 0; i < arr.length; i++) {
          arr[i] = Math.floor(Math.random() * 256);
        }
        return arr;
      }),
    now: env?.now ?? (() => Date.now()),
    senderId: env?.senderId ?? tabSenderId,
  };
}

export function generateClientJoinKey(env?: RoomIdentityEnv): string {
  const resolved = resolveEnv(env);
  const bytes = new Uint8Array(32);
  resolved.getRandomValues(bytes);
  // Base64url encoding without external dependencies (43 URL-safe chars)
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function openRoomIdentityDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(ROOM_IDB_NAME, ROOM_IDB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    req.onupgradeneeded = () => {
      try {
        const db = req.result;
        if (!db.objectStoreNames.contains(ROOM_IDB_STORE)) {
          db.createObjectStore(ROOM_IDB_STORE, { keyPath: "roomId" });
        }
      } catch (err) {
        reject(err);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    req.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  const msg = (err as { message?: unknown }).message;
  return name === "AbortError" || (typeof msg === "string" && /AbortError/i.test(msg));
}

function testLocalStorageWritable(storage: Storage | null): boolean {
  if (!storage) return false;
  const probeKey = "__together_storage_probe__";
  try {
    storage.setItem(probeKey, "1");
    const val = storage.getItem(probeKey);
    storage.removeItem(probeKey);
    return val === "1";
  } catch {
    return false;
  }
}

/**
 * Binds the storage tier ONCE at initial boot:
 * - Tier 1: IndexedDB (`gangaram_together_v1` / `roomJoinKeys`)
 * - Tier 2: `locked_localstorage` ONLY when IDB fails AND BOTH `navigator.locks` + writable `localStorage` succeed
 * - Tier 3: Fail-closed `ATOMIC_STORAGE_UNAVAILABLE`
 * Never store-hops mid-session from IDB -> localStorage.
 */
export async function bindAtomicRoomStorage(
  env?: RoomIdentityEnv,
  options?: { forceRebind?: boolean }
): Promise<AtomicStorageBindResult> {
  if (boundAtomicBackend && !options?.forceRebind) {
    return { ok: true, backend: boundAtomicBackend };
  }

  const resolved = resolveEnv(env);

  if (resolved.indexedDB) {
    try {
      const db = await openRoomIdentityDb(resolved.indexedDB);
      try {
        db.close();
      } catch {
        // Ignore close error
      }
      boundAtomicBackend = "idb";
      return { ok: true, backend: "idb" };
    } catch {
      // Fall through to Tier 2 check ONLY at initial boot
    }
  }

  if (
    resolved.locks &&
    typeof resolved.locks.request === "function" &&
    testLocalStorageWritable(resolved.localStorage)
  ) {
    boundAtomicBackend = "locked_localstorage";
    return { ok: true, backend: "locked_localstorage" };
  }

  return { ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" };
}

/**
 * Outer workflow lock: wraps multi-step join/reclaim in `navigator.locks.request` when available,
 * and falls back cleanly when Web Locks are absent (relying on short atomic IDB tx + server OCC).
 */
export async function withRoomJoinLock<T>(
  roomId: string,
  fn: () => Promise<T>,
  env?: RoomIdentityEnv
): Promise<T> {
  const resolved = resolveEnv(env);
  if (resolved.locks && typeof resolved.locks.request === "function") {
    return resolved.locks.request(getRoomLockName(roomId), { mode: "exclusive" }, fn);
  }
  return fn();
}

function isValidStoredRecord(raw: unknown, roomId: string): raw is DurableRoomIdentityRecord {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return (
    r.roomId === roomId &&
    typeof r.clientJoinKey === "string" &&
    r.clientJoinKey.length >= 32 &&
    typeof r.expiresAtMs === "number" &&
    Number.isFinite(r.expiresAtMs)
  );
}

/**
 * Pure short IDB `readwrite` transaction for get-or-create clientJoinKey (zero external awaits inside tx).
 */
async function idbGetOrCreateJoinKey(
  idb: IDBFactory,
  roomId: string,
  candidateKey: string,
  nowMs: number
): Promise<{ record: DurableRoomIdentityRecord; created: boolean }> {
  const db = await openRoomIdentityDb(idb);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(ROOM_IDB_STORE, "readwrite");
      const store = tx.objectStore(ROOM_IDB_STORE);
      let finalRecord: DurableRoomIdentityRecord | null = null;
      let created = false;

      const getReq = store.get(roomId);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (isValidStoredRecord(existing, roomId) && existing.expiresAtMs > nowMs) {
          finalRecord = existing;
          created = false;
          return;
        }
        const fresh: DurableRoomIdentityRecord = {
          roomId,
          clientJoinKey: candidateKey,
          guestId: null,
          displayName: null,
          recoveryToken: null,
          recoveryGeneration: 0,
          expiresAtMs: nowMs + ROOM_IDENTITY_DEFAULT_TTL_MS,
          updatedAtMs: nowMs,
        };
        finalRecord = fresh;
        created = true;
        store.put(fresh);
      };
      getReq.onerror = () => reject(getReq.error ?? new Error("IDB get failed"));

      tx.oncomplete = () => {
        if (finalRecord) resolve({ record: finalRecord, created });
        else reject(new Error("IDB transaction completed without record"));
      };
      tx.onerror = () => reject(tx.error ?? new Error("IDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? Object.assign(new Error("IDB aborted"), { name: "AbortError" }));
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

async function idbReadRecord(
  idb: IDBFactory,
  roomId: string
): Promise<DurableRoomIdentityRecord | null> {
  const db = await openRoomIdentityDb(idb);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(ROOM_IDB_STORE, "readonly");
      const store = tx.objectStore(ROOM_IDB_STORE);
      const req = store.get(roomId);
      req.onsuccess = () => {
        const val = req.result;
        resolve(isValidStoredRecord(val, roomId) ? val : null);
      };
      req.onerror = () => reject(req.error ?? new Error("IDB read failed"));
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

async function idbPutRecord(
  idb: IDBFactory,
  record: DurableRoomIdentityRecord
): Promise<void> {
  const db = await openRoomIdentityDb(idb);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ROOM_IDB_STORE, "readwrite");
      const store = tx.objectStore(ROOM_IDB_STORE);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IDB put failed"));
      tx.onabort = () => reject(tx.error ?? Object.assign(new Error("IDB aborted"), { name: "AbortError" }));
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

async function idbDeleteRecord(idb: IDBFactory, roomId: string): Promise<void> {
  const db = await openRoomIdentityDb(idb);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ROOM_IDB_STORE, "readwrite");
      const store = tx.objectStore(ROOM_IDB_STORE);
      store.delete(roomId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IDB delete failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IDB delete aborted"));
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

async function idbSweepExpired(idb: IDBFactory, nowMs: number): Promise<void> {
  const db = await openRoomIdentityDb(idb);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ROOM_IDB_STORE, "readwrite");
      const store = tx.objectStore(ROOM_IDB_STORE);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const all = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        for (const item of all) {
          if (
            item &&
            typeof item === "object" &&
            typeof (item as { roomId?: unknown }).roomId === "string" &&
            Number((item as { expiresAtMs?: unknown }).expiresAtMs ?? 0) <= nowMs
          ) {
            store.delete((item as { roomId: string }).roomId);
          }
        }
      };
      getAllReq.onerror = () => reject(getAllReq.error ?? new Error("IDB sweep failed"));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IDB sweep tx failed"));
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

/**
 * Atomically gets or creates the single browser-wide `clientJoinKey` for `roomId`.
 * Guarantees concurrent tabs converge on 1 identical key across both Tier 1 (IDB) and
 * Tier 2 (locked localStorage), or fails closed (Tier 3) without fabricating uncoordinated keys.
 */
export async function getOrCreateClientJoinKey(
  roomId: string,
  env?: RoomIdentityEnv
): Promise<GetOrCreateJoinKeyResult> {
  const bound = await bindAtomicRoomStorage(env);
  if (!bound.ok) return bound;

  const resolved = resolveEnv(env);
  const nowMs = resolved.now();
  const candidateKey = generateClientJoinKey(resolved);

  if (bound.backend === "idb") {
    if (!resolved.indexedDB) {
      return { ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" };
    }
    try {
      const { record, created } = await idbGetOrCreateJoinKey(
        resolved.indexedDB,
        roomId,
        candidateKey,
        nowMs
      );
      return { ok: true, backend: "idb", record, created };
    } catch {
      // NEVER mid-session store-hop IDB -> localStorage
      return { ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" };
    }
  }

  // Tier 2: strictly inside navigator.locks exclusive lock
  if (!resolved.locks || !resolved.localStorage) {
    return { ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" };
  }
  try {
    return await resolved.locks.request(
      getRoomLockName(roomId),
      { mode: "exclusive" },
      () => {
        const storageKey = getLocalJoinKeyStorageKey(roomId);
        const raw = resolved.localStorage!.getItem(storageKey);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (isValidStoredRecord(parsed, roomId) && parsed.expiresAtMs > nowMs) {
              return {
                ok: true as const,
                backend: "locked_localstorage" as const,
                record: parsed,
                created: false,
              };
            }
          } catch {
            // Corrupted JSON -> replace atomically inside exclusive lock
          }
        }
        const fresh: DurableRoomIdentityRecord = {
          roomId,
          clientJoinKey: candidateKey,
          guestId: null,
          displayName: null,
          recoveryToken: null,
          recoveryGeneration: 0,
          expiresAtMs: nowMs + ROOM_IDENTITY_DEFAULT_TTL_MS,
          updatedAtMs: nowMs,
        };
        resolved.localStorage!.setItem(storageKey, JSON.stringify(fresh));
        return {
          ok: true as const,
          backend: "locked_localstorage" as const,
          record: fresh,
          created: true,
        };
      }
    );
  } catch {
    return { ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" };
  }
}

export async function readDurableRoomIdentity(
  roomId: string,
  env?: RoomIdentityEnv
): Promise<DurableRoomIdentityRecord | null> {
  const bound = await bindAtomicRoomStorage(env);
  if (!bound.ok) return null;

  const resolved = resolveEnv(env);
  const nowMs = resolved.now();

  if (bound.backend === "idb") {
    if (!resolved.indexedDB) return null;
    try {
      const rec = await idbReadRecord(resolved.indexedDB, roomId);
      if (rec && rec.expiresAtMs > nowMs) return rec;
      return null;
    } catch {
      return null;
    }
  }

  if (!resolved.localStorage) return null;
  try {
    const raw = resolved.localStorage.getItem(getLocalJoinKeyStorageKey(roomId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (isValidStoredRecord(parsed, roomId) && parsed.expiresAtMs > nowMs) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

// ---- SessionStorage helpers (ephemeral per-tab session & pre-join #join= token) ----

export function readSessionStorageRoomSession(
  roomId: string,
  env?: RoomIdentityEnv
): RoomSessionRecord | null {
  const resolved = resolveEnv(env);
  const inMem = getInMemoryRoomSession(roomId);
  if (inMem) return inMem;
  if (!resolved.sessionStorage) return null;
  try {
    const raw = resolved.sessionStorage.getItem(getRoomSessionStorageKey(roomId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RoomSessionRecord;
    if (parsed?.guestId && parsed?.guestToken) {
      setInMemoryRoomSession(roomId, parsed);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Persists ephemeral host session ONLY to in-memory Map + sessionStorage (NEVER IDB or localStorage).
 */
export function saveHostRoomSession(
  roomId: string,
  session: RoomSessionRecord,
  env?: RoomIdentityEnv
): { sessionSaved: boolean } {
  setInMemoryRoomSession(roomId, session);
  const resolved = resolveEnv(env);
  if (!resolved.sessionStorage) return { sessionSaved: false };
  try {
    resolved.sessionStorage.setItem(getRoomSessionStorageKey(roomId), JSON.stringify(session));
    return { sessionSaved: true };
  } catch {
    return { sessionSaved: false };
  }
}

export function readPendingJoinToken(roomId: string, env?: RoomIdentityEnv): string {
  const resolved = resolveEnv(env);
  if (!resolved.sessionStorage) return "";
  try {
    return resolved.sessionStorage.getItem(getPendingJoinStorageKey(roomId))?.trim() ?? "";
  } catch {
    return "";
  }
}

export function writePendingJoinToken(
  roomId: string,
  joinToken: string,
  env?: RoomIdentityEnv
): void {
  const resolved = resolveEnv(env);
  if (!resolved.sessionStorage || !joinToken) return;
  try {
    resolved.sessionStorage.setItem(getPendingJoinStorageKey(roomId), joinToken);
  } catch {
    // Ignore storage errors
  }
}

export function clearPendingJoinToken(roomId: string, env?: RoomIdentityEnv): void {
  const resolved = resolveEnv(env);
  if (!resolved.sessionStorage) return;
  try {
    resolved.sessionStorage.removeItem(getPendingJoinStorageKey(roomId));
  } catch {
    // Ignore
  }
}

// ---- Fault-Tolerant BroadcastChannel IPC (AUD-15) ----

function warnBroadcastUnavailable(roomId: string): void {
  console.warn({ event: "ROOM_BROADCAST_UNAVAILABLE", roomId });
}

export function safeBroadcastRoomEvent(
  roomId: string,
  event: RoomBroadcastEvent,
  env?: RoomIdentityEnv
): boolean {
  const resolved = resolveEnv(env);
  const BC = resolved.BroadcastChannel;
  if (!BC) return false;

  let ch: BroadcastChannelLike | null = null;
  try {
    ch = new BC(getRoomBroadcastChannelName(roomId));
    ch.postMessage(event);
    return true;
  } catch {
    warnBroadcastUnavailable(roomId);
    return false;
  } finally {
    if (ch) {
      try {
        ch.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

/**
 * Probes live sibling tabs for an active RAM session (host or guest).
 * If BroadcastChannel is unavailable, resolves `null` in 0ms without hanging.
 */
export function safeProbeRoomSession(
  roomId: string,
  timeoutMs = 150,
  env?: RoomIdentityEnv
): Promise<RoomSessionRecord | null> {
  const resolved = resolveEnv(env);
  const BC = resolved.BroadcastChannel;
  if (!BC) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    let ch: BroadcastChannelLike | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (session: RoomSessionRecord | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (ch) {
        try {
          ch.close();
        } catch {
          // Ignore
        }
      }
      resolve(session);
    };

    try {
      ch = new BC(getRoomBroadcastChannelName(roomId));
      ch.onmessage = (ev) => {
        const msg = ev?.data as RoomBroadcastEvent | null;
        if (
          msg &&
          msg.roomId === roomId &&
          msg.senderId !== resolved.senderId &&
          (msg.type === "SESSION_REPLY" || msg.type === "SESSION_ROTATED") &&
          msg.session?.guestId &&
          msg.session?.guestToken
        ) {
          finish(msg.session);
        }
      };
      ch.postMessage({
        type: "REQUEST_SESSION",
        senderId: resolved.senderId,
        roomId,
      } satisfies RoomBroadcastEvent);
    } catch {
      warnBroadcastUnavailable(roomId);
      finish(null);
      return;
    }

    timer = setTimeout(() => finish(null), timeoutMs);
  });
}

export function subscribeRoomSyncChannel(
  roomId: string,
  handlers: {
    getActiveSession: () => RoomSessionRecord | null;
    onSessionAdopted: (session: RoomSessionRecord) => void;
    onRoomInvalidated: (reason: string) => void;
  },
  env?: RoomIdentityEnv
): () => void {
  const resolved = resolveEnv(env);
  const BC = resolved.BroadcastChannel;
  if (!BC) return () => {};

  let ch: BroadcastChannelLike | null = null;
  try {
    ch = new BC(getRoomBroadcastChannelName(roomId));
    ch.onmessage = (ev) => {
      const msg = ev?.data as RoomBroadcastEvent | null;
      if (!msg || msg.roomId !== roomId || msg.senderId === resolved.senderId) return;

      if (msg.type === "REQUEST_SESSION") {
        const current = handlers.getActiveSession() ?? getInMemoryRoomSession(roomId);
        if (current && ch) {
          try {
            ch.postMessage({
              type: "SESSION_REPLY",
              senderId: resolved.senderId,
              roomId,
              session: current,
            } satisfies RoomBroadcastEvent);
          } catch {
            warnBroadcastUnavailable(roomId);
          }
        }
      } else if (msg.type === "SESSION_ROTATED" && msg.session?.guestId && msg.session?.guestToken) {
        setInMemoryRoomSession(roomId, msg.session);
        if (resolved.sessionStorage) {
          try {
            resolved.sessionStorage.setItem(
              getRoomSessionStorageKey(roomId),
              JSON.stringify(msg.session)
            );
          } catch {
            // Ignore
          }
        }
        handlers.onSessionAdopted(msg.session);
      } else if (msg.type === "ROOM_INVALIDATED") {
        deleteInMemoryRoomSession(roomId);
        if (resolved.sessionStorage) {
          try {
            resolved.sessionStorage.removeItem(getRoomSessionStorageKey(roomId));
            resolved.sessionStorage.removeItem(getPendingJoinStorageKey(roomId));
          } catch {
            // Ignore
          }
        }
        handlers.onRoomInvalidated(msg.reason);
      }
    };
  } catch {
    warnBroadcastUnavailable(roomId);
    return () => {};
  }

  return () => {
    if (ch) {
      try {
        ch.close();
      } catch {
        // Ignore
      }
    }
  };
}

/**
 * Strict fault-isolated post-200 guest rotation commit (AUD-15):
 * 1. Anchors active session in `inMemoryRoomSessions` FIRST (zero-throw) & clears `pending_join`.
 * 2. Best-effort persists ephemeral session to `sessionStorage` (NEVER writes `guestToken` to IDB/localStorage).
 * 3. Best-effort broadcasts `SESSION_ROTATED` to live sibling tabs.
 * 4. Writes `{ clientJoinKey, guestId, displayName, recoveryToken, recoveryGeneration, expiresAtMs }`
 *    to the BOUND atomic store ONLY (1 retry on IDB AbortError, NEVER store-hopping IDB -> localStorage).
 *    On durable failure: best-effort deletes stale record from bound store to purge spent T_1,
 *    and returns `tab_only` (if sessionStorage succeeded) or `memory_only` (if sessionStorage failed).
 */
export async function commitRotatedGuestSession(params: {
  roomId: string;
  clientJoinKey: string;
  guestId: string;
  guestToken: string;
  displayName: string;
  recoveryToken: string;
  recoveryGeneration: number;
  expiresAtMs: number;
  backend?: AtomicStorageBackend;
  env?: RoomIdentityEnv;
}): Promise<CommitRotatedGuestSessionResult> {
  const resolved = resolveEnv(params.env);
  const nowMs = resolved.now();

  const session: RoomSessionRecord = {
    guestId: params.guestId,
    guestToken: params.guestToken,
    displayName: params.displayName,
    role: "guest",
    expiresAtMs: params.expiresAtMs,
  };

  // 1. In-memory anchor FIRST (zero-throw continuity) + clear pending_join
  setInMemoryRoomSession(params.roomId, session);
  clearPendingJoinToken(params.roomId, resolved);

  // 2. Best-effort sessionStorage persistence
  let sessionSaved = false;
  if (resolved.sessionStorage) {
    try {
      resolved.sessionStorage.setItem(
        getRoomSessionStorageKey(params.roomId),
        JSON.stringify(session)
      );
      sessionSaved = true;
    } catch {
      sessionSaved = false;
    }
  }

  // 3. Best-effort sibling tab sync
  safeBroadcastRoomEvent(
    params.roomId,
    {
      type: "SESSION_ROTATED",
      senderId: resolved.senderId,
      roomId: params.roomId,
      session,
    },
    resolved
  );

  // 4. Write recovery record strictly to the bound atomic store (NEVER store-hop IDB -> localStorage)
  const targetBackend = params.backend ?? boundAtomicBackend;
  const durableRecord: DurableRoomIdentityRecord = {
    roomId: params.roomId,
    clientJoinKey: params.clientJoinKey,
    guestId: params.guestId,
    displayName: params.displayName,
    recoveryToken: params.recoveryToken,
    recoveryGeneration: params.recoveryGeneration,
    expiresAtMs: params.expiresAtMs,
    updatedAtMs: nowMs,
  };

  let durableSaved = false;

  if (targetBackend === "idb" && resolved.indexedDB) {
    try {
      await idbPutRecord(resolved.indexedDB, durableRecord);
      durableSaved = true;
    } catch (firstErr) {
      if (isAbortError(firstErr)) {
        try {
          await idbPutRecord(resolved.indexedDB, durableRecord);
          durableSaved = true;
        } catch {
          durableSaved = false;
        }
      } else {
        durableSaved = false;
      }
    }
    if (!durableSaved) {
      // Best-effort purge of spent T_1 from bound store
      await idbDeleteRecord(resolved.indexedDB, params.roomId).catch(() => {});
    }
  } else if (targetBackend === "locked_localstorage" && resolved.localStorage) {
    const writeTier2 = () => {
      resolved.localStorage!.setItem(
        getLocalJoinKeyStorageKey(params.roomId),
        JSON.stringify(durableRecord)
      );
    };
    try {
      if (resolved.locks && typeof resolved.locks.request === "function") {
        await resolved.locks.request(
          getRoomLockName(params.roomId),
          { mode: "exclusive" },
          writeTier2
        );
      } else {
        writeTier2();
      }
      durableSaved = true;
    } catch {
      durableSaved = false;
      try {
        resolved.localStorage.removeItem(getLocalJoinKeyStorageKey(params.roomId));
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  const recoveryDurability: RecoveryDurability = durableSaved
    ? "durable"
    : sessionSaved
      ? "tab_only"
      : "memory_only";

  return {
    session,
    recoveryDurability,
    sessionSaved,
    durableSaved,
  };
}

/**
 * Purges all room credentials (in-memory, sessionStorage, IDB, Tier 2 localStorage)
 * and broadcasts ROOM_INVALIDATED to sibling tabs.
 */
export async function clearRoomIdentity(
  roomId: string,
  reason = "ROOM_INVALIDATED",
  env?: RoomIdentityEnv
): Promise<void> {
  const resolved = resolveEnv(env);
  deleteInMemoryRoomSession(roomId);

  if (resolved.sessionStorage) {
    try {
      resolved.sessionStorage.removeItem(getRoomSessionStorageKey(roomId));
      resolved.sessionStorage.removeItem(getPendingJoinStorageKey(roomId));
    } catch {
      // Ignore
    }
  }

  if (resolved.localStorage) {
    try {
      resolved.localStorage.removeItem(getLocalJoinKeyStorageKey(roomId));
    } catch {
      // Ignore
    }
  }

  if (resolved.indexedDB) {
    await idbDeleteRecord(resolved.indexedDB, roomId).catch(() => {});
  }

  safeBroadcastRoomEvent(
    roomId,
    {
      type: "ROOM_INVALIDATED",
      senderId: resolved.senderId,
      roomId,
      reason,
    },
    resolved
  );
}

/**
 * Proactively purges expired room identity records across in-memory, sessionStorage,
 * Tier 1 IDB, and Tier 2 localStorage.
 */
export async function sweepExpiredRoomIdentities(
  nowMs?: number,
  env?: RoomIdentityEnv
): Promise<void> {
  const resolved = resolveEnv(env);
  const cutoff = nowMs ?? resolved.now();

  for (const [roomId, sess] of inMemoryRoomSessions.entries()) {
    if (typeof sess.expiresAtMs === "number" && sess.expiresAtMs <= cutoff) {
      inMemoryRoomSessions.delete(roomId);
    }
  }

  if (resolved.sessionStorage) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < resolved.sessionStorage.length; i++) {
        const key = resolved.sessionStorage.key(i);
        if (!key || !key.startsWith("together_room_session_")) continue;
        const raw = resolved.sessionStorage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as RoomSessionRecord;
          if (typeof parsed.expiresAtMs === "number" && parsed.expiresAtMs <= cutoff) {
            keysToRemove.push(key);
          }
        } catch {
          keysToRemove.push(key);
        }
      }
      for (const k of keysToRemove) {
        resolved.sessionStorage.removeItem(k);
      }
    } catch {
      // Ignore
    }
  }

  if (resolved.localStorage) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < resolved.localStorage.length; i++) {
        const key = resolved.localStorage.key(i);
        if (!key || !key.startsWith("together_room_joinkey_")) continue;
        const raw = resolved.localStorage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as DurableRoomIdentityRecord;
          if (!parsed || Number(parsed.expiresAtMs ?? 0) <= cutoff) {
            keysToRemove.push(key);
          }
        } catch {
          keysToRemove.push(key);
        }
      }
      for (const k of keysToRemove) {
        resolved.localStorage.removeItem(k);
      }
    } catch {
      // Ignore
    }
  }

  if (resolved.indexedDB) {
    await idbSweepExpired(resolved.indexedDB, cutoff).catch(() => {});
  }
}
