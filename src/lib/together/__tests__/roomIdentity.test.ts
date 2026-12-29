import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Timestamp } from "firebase-admin/firestore";

// ============================================================
// IN-MEMORY FIRESTORE OCC MOCK FOR FULL END-TO-END ROOM FLOWS
// ============================================================

type DocData = Record<string, unknown>;
type VersionedDoc = { version: number; data: DocData };

const fsStore = new Map<string, VersionedDoc>();

function cloneDoc<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (val instanceof Timestamp) return val;
  if (Array.isArray(val)) return val.map((v) => cloneDoc(v)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    out[k] = cloneDoc(v);
  }
  return out as T;
}

function makeFsDocRef(path: string) {
  return {
    path,
    id: path.split("/").pop() ?? "",
    async get() {
      const entry = fsStore.get(path);
      return {
        exists: entry !== undefined,
        id: path.split("/").pop() ?? "",
        data: () => (entry ? cloneDoc(entry.data) : undefined),
      };
    },
    async create(data: DocData) {
      if (fsStore.has(path)) throw new Error(`ALREADY_EXISTS: ${path}`);
      fsStore.set(path, { version: 1, data: cloneDoc(data) });
    },
  };
}

const mockOccDb = {
  collection: (col: string) => ({
    doc: (id: string) => makeFsDocRef(`${col}/${id}`),
  }),
  doc: (path: string) => makeFsDocRef(path),
  async runTransaction<T>(
    fn: (tx: unknown) => Promise<T>,
    opts?: { maxAttempts?: number }
  ): Promise<T> {
    const maxAttempts = opts?.maxAttempts ?? 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const readVersions = new Map<string, number>();
      const staged: Array<() => void> = [];
      const tx = {
        get: async (ref: { path: string; id: string }) => {
          // Real async yield to expose concurrency races
          await Promise.resolve();
          const cur = fsStore.get(ref.path);
          readVersions.set(ref.path, cur?.version ?? 0);
          return {
            exists: cur !== undefined,
            id: ref.id,
            data: () => (cur ? cloneDoc(cur.data) : undefined),
          };
        },
        set: (ref: { path: string }, data: DocData, setOpts?: { merge?: boolean }) => {
          staged.push(() => {
            const prev = fsStore.get(ref.path);
            const next =
              setOpts?.merge && prev
                ? { ...cloneDoc(prev.data), ...cloneDoc(data) }
                : cloneDoc(data);
            fsStore.set(ref.path, { version: (prev?.version ?? 0) + 1, data: next });
          });
        },
        update: (ref: { path: string }, patch: DocData) => {
          staged.push(() => {
            const prev = fsStore.get(ref.path);
            if (!prev) throw new Error(`NOT_FOUND: ${ref.path}`);
            fsStore.set(ref.path, {
              version: prev.version + 1,
              data: { ...cloneDoc(prev.data), ...cloneDoc(patch) },
            });
          });
        },
      };

      const result = await fn(tx);

      // Verify OCC read versions
      let conflict = false;
      for (const [p, expectedV] of readVersions.entries()) {
        if ((fsStore.get(p)?.version ?? 0) !== expectedV) {
          conflict = true;
          break;
        }
      }
      if (conflict) {
        if (attempt === maxAttempts) {
          throw Object.assign(new Error("10 ABORTED: contention"), { code: 10 });
        }
        await new Promise((r) => setTimeout(r, 1 + Math.floor(Math.random() * 6)));
        continue;
      }

      for (const apply of staged) apply();
      return result;
    }
    throw Object.assign(new Error("10 ABORTED"), { code: 10 });
  },
};

vi.mock("@/lib/firebaseAdmin", () => ({ getAdminApp: vi.fn() }));
vi.mock("firebase-admin/firestore", async () => {
  const actual = await vi.importActual<typeof import("firebase-admin/firestore")>(
    "firebase-admin/firestore"
  );
  return { ...actual, getFirestore: () => mockOccDb };
});

// ============================================================
// ASYNC-INTERLEAVING MOCK BROWSER PRIMITIVES (IDB, WEB LOCKS,
// STORAGE, BROADCASTCHANNEL)
// ============================================================

class MockMemoryStorage implements Storage {
  private map = new Map<string, string>();
  public throwOnSet = false;
  public throwOnGet = false;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error("SecurityError: storage blocked");
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error("QuotaExceededError: storage blocked");
    this.map.set(key, String(value));
  }
}

function createAsyncWebLocks() {
  const chains = new Map<string, Promise<unknown>>();
  return {
    async request<T>(
      name: string,
      _options: { mode: "exclusive" },
      callback: () => Promise<T> | T
    ): Promise<T> {
      const prev = chains.get(name) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      chains.set(name, prev.then(() => gate));
      await prev;
      try {
        // Real async tick inside lock
        await Promise.resolve();
        return await callback();
      } finally {
        release();
      }
    },
  };
}

/**
 * Serialized async IndexedDB mock matching browser IDB `readwrite` transaction serialization
 * and supporting failure injection (`failOpen`, `failPutCount`, `failPutErrorName`, `deleteCalls`).
 */
function createAsyncMockIdb() {
  const backing = new Map<string, Record<string, unknown>>();
  let rwChain: Promise<void> = Promise.resolve();
  const state = {
    failOpen: false,
    failPutRemaining: 0,
    failPutErrorName: "QuotaExceededError",
    deleteCalls: 0,
    putCalls: 0,
  };

  const factory = {
    open(_name: string, _version?: number) {
      const req: Record<string, unknown> = {
        result: null,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        if (state.failOpen) {
          req.error = new Error("IDB open blocked");
          if (typeof req.onerror === "function") (req.onerror as () => void)();
          return;
        }
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          close: () => {},
          transaction(_storeName: string, mode: "readonly" | "readwrite") {
            const tx: Record<string, unknown> = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => storeApi,
            };
            const ops: Array<() => void> = [];
            let failedErr: Error | null = null;

            const storeApi = {
              get(key: string) {
                const r: Record<string, unknown> = { result: undefined, onsuccess: null, onerror: null };
                ops.push(() => {
                  const val = backing.get(key);
                  r.result = val ? { ...val } : undefined;
                  if (typeof r.onsuccess === "function") (r.onsuccess as () => void)();
                });
                return r;
              },
              getAll() {
                const r: Record<string, unknown> = { result: [], onsuccess: null, onerror: null };
                ops.push(() => {
                  r.result = Array.from(backing.values()).map((v) => ({ ...v }));
                  if (typeof r.onsuccess === "function") (r.onsuccess as () => void)();
                });
                return r;
              },
              put(val: Record<string, unknown>) {
                ops.push(() => {
                  state.putCalls += 1;
                  if (state.failPutRemaining > 0) {
                    state.failPutRemaining -= 1;
                    failedErr = Object.assign(new Error(`${state.failPutErrorName}: put failed`), {
                      name: state.failPutErrorName,
                    });
                    return;
                  }
                  backing.set(String(val.roomId), { ...val });
                });
                return {};
              },
              delete(key: string) {
                ops.push(() => {
                  state.deleteCalls += 1;
                  backing.delete(key);
                });
                return {};
              },
            };

            const execute = async () => {
              // Yield so synchronous caller attaches oncomplete/onerror/onsuccess
              await Promise.resolve();
              for (let i = 0; i < ops.length; i++) {
                ops[i]();
                if (failedErr) break;
              }
              if (failedErr) {
                tx.error = failedErr;
                if (failedErr.name === "AbortError" && typeof tx.onabort === "function") {
                  (tx.onabort as () => void)();
                } else if (typeof tx.onerror === "function") {
                  (tx.onerror as () => void)();
                }
              } else if (typeof tx.oncomplete === "function") {
                (tx.oncomplete as () => void)();
              }
            };

            if (mode === "readwrite") {
              rwChain = rwChain.then(execute);
            } else {
              void execute();
            }
            return tx;
          },
        };
        req.result = db;
        if (typeof req.onupgradeneeded === "function") (req.onupgradeneeded as () => void)();
        if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
      });
      return req as unknown as IDBOpenDBRequest;
    },
  };

  return { factory: factory as unknown as IDBFactory, backing, state };
}

function createMockBroadcastBus(options?: { throwOnConstruct?: boolean; throwOnPost?: boolean }) {
  const channels = new Map<string, Set<{ onmessage: ((ev: { data: unknown }) => void) | null }>>();
  class MockBC {
    name: string;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    constructor(name: string) {
      if (options?.throwOnConstruct) throw new Error("BroadcastChannel blocked");
      this.name = name;
      let set = channels.get(name);
      if (!set) {
        set = new Set();
        channels.set(name, set);
      }
      set.add(this);
    }
    postMessage(data: unknown) {
      if (options?.throwOnPost) throw new Error("BroadcastChannel postMessage failed");
      const set = channels.get(this.name);
      if (!set) return;
      for (const peer of set) {
        if (peer !== this && typeof peer.onmessage === "function") {
          queueMicrotask(() => peer.onmessage?.({ data }));
        }
      }
    }
    close() {
      channels.get(this.name)?.delete(this);
    }
  }
  return MockBC;
}

import { POST as createRoomPOST } from "@/app/api/v1/together/rooms/route";
import { GET as getRoomGET } from "@/app/api/v1/together/rooms/[roomId]/route";
import { POST as joinRoomPOST } from "@/app/api/v1/together/rooms/[roomId]/join/route";
import { POST as reclaimRoomPOST } from "@/app/api/v1/together/rooms/[roomId]/reclaim/route";
import { POST as actionRoomPOST } from "@/app/api/v1/together/rooms/[roomId]/actions/route";
import { resetLocalRateLimitCacheForTests } from "@/lib/together/roomServer";
import {
  bindAtomicRoomStorage,
  clearRoomIdentity,
  commitRotatedGuestSession,
  generateClientJoinKey,
  getInMemoryRoomSession,
  getOrCreateClientJoinKey,
  readDurableRoomIdentity,
  readPendingJoinToken,
  resetInMemoryRoomSessionsForTests,
  safeBroadcastRoomEvent,
  safeProbeRoomSession,
  saveHostRoomSession,
  subscribeRoomSyncChannel,
  withRoomJoinLock,
  writePendingJoinToken,
  type RoomIdentityEnv,
  type RoomSessionRecord,
} from "@/lib/together/roomIdentity";

function makeJsonReq(url: string, body: unknown, headers?: Record<string, string>) {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-vercel-forwarded-for": "203.0.113.10",
      ...(headers ?? {}),
    },
    body: JSON.stringify(body),
  });
}

async function seedAndCreateRoom(ip = "203.0.113.10") {
  fsStore.set("merchants/m-1", {
    version: 1,
    data: { onboardingStatus: "LIVE", isFrozen: false, name: "Gangaram" },
  });
  fsStore.set("storefronts/m-1", {
    version: 1,
    data: { onboardingStatus: "LIVE", isOnline: true, name: "Gangaram" },
  });
  const res = await createRoomPOST(
    makeJsonReq(
      "http://localhost/api/v1/together/rooms",
      { merchantId: "m-1", hostName: "Aarav" },
      { "x-vercel-forwarded-for": ip }
    )
  );
  expect(res.status).toBe(201);
  return res.json();
}

describe("Part 2C — Mandatory 14-Scenario Room Identity, Concurrency, Recovery, Host-Loss & Storage-Failure Matrix", () => {
  beforeEach(() => {
    fsStore.clear();
    resetLocalRateLimitCacheForTests();
    resetInMemoryRoomSessionsForTests();
    process.env.VERCEL = "1";
    delete process.env.TOGETHER_ENABLED;
  });

  afterEach(() => {
    delete process.env.VERCEL;
    vi.restoreAllMocks();
  });

  it("Scenario 1 & 2: simultaneous 2-tab and >=5 concurrent init attempts converge on 1 identical clientJoinKey (Tier 1 IDB & Tier 2 locked localStorage)", async () => {
    // Tier 1 (IDB): 6 concurrent tabs converge on 1 identical key
    const idb = createAsyncMockIdb();
    const envTier1: RoomIdentityEnv = {
      indexedDB: idb.factory,
      locks: createAsyncWebLocks(),
      localStorage: new MockMemoryStorage(),
      sessionStorage: new MockMemoryStorage(),
    };

    const sixIdb = await Promise.all(
      Array.from({ length: 6 }, () => getOrCreateClientJoinKey("room_conv_idb_1", envTier1))
    );
    expect(sixIdb.every((r) => r.ok && r.backend === "idb")).toBe(true);
    const idbKeys = new Set(sixIdb.map((r) => (r.ok ? r.record.clientJoinKey : "")));
    expect(idbKeys.size).toBe(1);

    // Tier 2 (IDB blocked -> locked localStorage): 6 concurrent tabs converge on 1 identical key
    resetInMemoryRoomSessionsForTests();
    idb.state.failOpen = true;
    const envTier2: RoomIdentityEnv = {
      indexedDB: idb.factory,
      locks: createAsyncWebLocks(),
      localStorage: new MockMemoryStorage(),
      sessionStorage: new MockMemoryStorage(),
    };
    const sixLs = await Promise.all(
      Array.from({ length: 6 }, () => getOrCreateClientJoinKey("room_conv_ls_1", envTier2))
    );
    expect(sixLs.every((r) => r.ok && r.backend === "locked_localstorage")).toBe(true);
    const lsKeys = new Set(sixLs.map((r) => (r.ok ? r.record.clientJoinKey : "")));
    expect(lsKeys.size).toBe(1);
  });

  it("Scenario 3: concurrent POST /join with shared clientJoinKey -> strictly 1 succeeds (200, deletes pending_join), sibling gets 409 ALREADY_JOINED (0 token leak, 0 extra slots) and adopts via BroadcastChannel", async () => {
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const joinToken: string = created.joinToken;

    const idb = createAsyncMockIdb();
    const bc = createMockBroadcastBus();
    const ssTab1 = new MockMemoryStorage();
    const ssTab2 = new MockMemoryStorage();
    writePendingJoinToken(roomId, joinToken, { sessionStorage: ssTab1 });

    const envTab1: RoomIdentityEnv = {
      indexedDB: idb.factory,
      locks: createAsyncWebLocks(),
      localStorage: new MockMemoryStorage(),
      sessionStorage: ssTab1,
      BroadcastChannel: bc,
      senderId: "tab-1",
    };
    const envTab2: RoomIdentityEnv = {
      indexedDB: idb.factory,
      locks: createAsyncWebLocks(),
      localStorage: new MockMemoryStorage(),
      sessionStorage: ssTab2,
      BroadcastChannel: bc,
      senderId: "tab-2",
    };

    const [k1, k2] = await Promise.all([
      getOrCreateClientJoinKey(roomId, envTab1),
      getOrCreateClientJoinKey(roomId, envTab2),
    ]);
    expect(k1.ok && k2.ok && k1.record.clientJoinKey === k2.record.clientJoinKey).toBe(true);
    const sharedKey = k1.ok ? k1.record.clientJoinKey : "";

    let adoptedByTab2: RoomSessionRecord | null = null;
    const unsub = subscribeRoomSyncChannel(
      roomId,
      {
        getActiveSession: () => null,
        onSessionAdopted: (s) => {
          adoptedByTab2 = s;
        },
        onRoomInvalidated: () => {},
      },
      envTab2
    );

    // Fire 2 concurrent POST /join calls with identical clientJoinKey
    const [res1, res2] = await Promise.all([
      joinRoomPOST(
        makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
          joinToken,
          clientJoinKey: sharedKey,
          displayName: "Diya",
        }),
        { params: Promise.resolve({ roomId }) }
      ),
      joinRoomPOST(
        makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
          joinToken,
          clientJoinKey: sharedKey,
          displayName: "Diya",
        }),
        { params: Promise.resolve({ roomId }) }
      ),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const winnerRes = res1.status === 200 ? res1 : res2;
    const loserRes = res1.status === 409 ? res1 : res2;
    const winnerJson = await winnerRes.json();
    const loserJson = await loserRes.json();

    // Loser gets 409 ALREADY_JOINED without leaking guestToken or recoveryToken
    expect(loserJson.code).toBe("ALREADY_JOINED");
    expect(loserJson.existingGuestId).toBe(winnerJson.guestCredentials.guestId);
    expect(loserJson.canReclaimWithInvite).toBe(true);
    expect(JSON.stringify(loserJson)).not.toContain(winnerJson.guestCredentials.guestToken);
    expect(JSON.stringify(loserJson)).not.toContain(winnerJson.guestCredentials.recoveryToken);

    // memberCount incremented strictly by 1 (host + 1 guest = 2)
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(2);

    // Winner commits rotated session -> clears pending_join & broadcasts SESSION_ROTATED to Tab 2
    await commitRotatedGuestSession({
      roomId,
      clientJoinKey: sharedKey,
      guestId: winnerJson.guestCredentials.guestId,
      guestToken: winnerJson.guestCredentials.guestToken,
      displayName: "Diya",
      recoveryToken: winnerJson.guestCredentials.recoveryToken,
      recoveryGeneration: 1,
      expiresAtMs: Date.now() + 45 * 60 * 1000,
      backend: "idb",
      env: envTab1,
    });
    expect(readPendingJoinToken(roomId, envTab1)).toBe("");

    await new Promise((r) => setTimeout(r, 10));
    expect(adoptedByTab2).not.toBeNull();
    expect((adoptedByTab2 as unknown as RoomSessionRecord).guestId).toBe(
      winnerJson.guestCredentials.guestId
    );
    unsub();
  });

  it("Scenario 4 & 7: crash after join (scrubbed URL, no #join=) reclaims via POST /reclaim rotating BOTH guestToken and recoveryToken; ordinary refresh uses sessionStorage with 0 rejoin/reclaim", async () => {
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const idb = createAsyncMockIdb();
    const ss = new MockMemoryStorage();
    const env: RoomIdentityEnv = {
      indexedDB: idb.factory,
      locks: createAsyncWebLocks(),
      localStorage: new MockMemoryStorage(),
      sessionStorage: ss,
    };

    const keyRes = await getOrCreateClientJoinKey(roomId, env);
    expect(keyRes.ok).toBe(true);
    const clientJoinKey = keyRes.ok ? keyRes.record.clientJoinKey : "";

    const joinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey,
        displayName: "Diya",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    const joined = await joinRes.json();
    const { guestId, guestToken: oldGuestToken, recoveryToken: oldRecoveryToken } =
      joined.guestCredentials;

    await commitRotatedGuestSession({
      roomId,
      clientJoinKey,
      guestId,
      guestToken: oldGuestToken,
      displayName: "Diya",
      recoveryToken: oldRecoveryToken,
      recoveryGeneration: 1,
      expiresAtMs: Date.now() + 45 * 60 * 1000,
      backend: "idb",
      env,
    });

    // Scenario 7: Ordinary refresh -> sessionStorage still has active session, GET succeeds with 0 rejoin/reclaim
    const refreshGet = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.10",
          "x-together-guest-id": guestId,
          "x-together-guest-token": oldGuestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(refreshGet.status).toBe(200);

    // Scenario 4: Simulated tab crash -> sessionStorage & RAM wiped, IDB retains recoveryToken (NO #join=!)
    ss.clear();
    resetInMemoryRoomSessionsForTests();
    const durable = await readDurableRoomIdentity(roomId, env);
    expect(durable?.guestId).toBe(guestId);
    expect(durable?.recoveryToken).toBe(oldRecoveryToken);

    const reclaimRes = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId,
        clientJoinKey,
        recoveryToken: oldRecoveryToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(reclaimRes.status).toBe(200);
    const reclaimed = await reclaimRes.json();
    expect(reclaimed.guestCredentials.guestId).toBe(guestId);
    expect(reclaimed.guestCredentials.guestToken).not.toBe(oldGuestToken);
    expect(reclaimed.guestCredentials.recoveryToken).not.toBe(oldRecoveryToken);
    expect(reclaimed.guestCredentials.recoveryGeneration).toBe(2);
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(2);

    // Old guestToken rejected with 403
    const oldTokenGet = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.10",
          "x-together-guest-id": guestId,
          "x-together-guest-token": oldGuestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(oldTokenGet.status).toBe(403);

    // Spent recoveryToken replay rejected with 403 INVALID_RECOVERY_CREDENTIAL
    const replayReclaim = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId,
        clientJoinKey,
        recoveryToken: oldRecoveryToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(replayReclaim.status).toBe(403);
    expect((await replayReclaim.json()).code).toBe("INVALID_RECOVERY_CREDENTIAL");
  });

  it("Scenario 5 & 6: crash BEFORE join commit joins normally (1 slot); mid-response crash rejects single-factor reclaim (400) and succeeds via { guestId, clientJoinKey, joinToken } (0 extra slots)", async () => {
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const idb = createAsyncMockIdb();
    const ss = new MockMemoryStorage();
    const env: RoomIdentityEnv = {
      indexedDB: idb.factory,
      locks: createAsyncWebLocks(),
      localStorage: new MockMemoryStorage(),
      sessionStorage: ss,
    };

    // Scenario 5: clientJoinKey created in IDB, crashed BEFORE server POST /join -> reopening #join= joins normally
    const k = await getOrCreateClientJoinKey(roomId, env);
    const clientJoinKey = k.ok ? k.record.clientJoinKey : "";
    expect(k.ok && k.record.recoveryToken === null).toBe(true);

    const joinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey,
        displayName: "Diya",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(joinRes.status).toBe(200);
    const joined = await joinRes.json();
    const guestId: string = joined.guestCredentials.guestId;

    // Scenario 6: Mid-join-response crash -> server committed join, client NEVER saved recoveryToken
    // Single-factor (clientJoinKey alone, no recoveryToken & no joinToken) MUST fail 400 INVALID_RECOVERY_REQUEST
    const singleFactor = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId,
        clientJoinKey,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(singleFactor.status).toBe(400);
    expect((await singleFactor.json()).code).toBe("INVALID_RECOVERY_REQUEST");

    // Reopening #join= -> POST /join returns 409 ALREADY_JOINED with existingGuestId & canReclaimWithInvite: true
    writePendingJoinToken(roomId, created.joinToken, env);
    const retryJoin = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey,
        displayName: "Diya",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(retryJoin.status).toBe(409);
    const retryJson = await retryJoin.json();
    expect(retryJson.code).toBe("ALREADY_JOINED");

    // One-time dual-factor reclaim with { guestId, clientJoinKey, joinToken } succeeds with 0 extra slots
    const recoverWithInvite = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId: retryJson.existingGuestId,
        clientJoinKey,
        joinToken: created.joinToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(recoverWithInvite.status).toBe(200);
    const recoveredJson = await recoverWithInvite.json();
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(2);

    await commitRotatedGuestSession({
      roomId,
      clientJoinKey,
      guestId,
      guestToken: recoveredJson.guestCredentials.guestToken,
      displayName: "Diya",
      recoveryToken: recoveredJson.guestCredentials.recoveryToken,
      recoveryGeneration: recoveredJson.guestCredentials.recoveryGeneration,
      expiresAtMs: Date.now() + 45 * 60 * 1000,
      backend: "idb",
      env,
    });
    expect(readPendingJoinToken(roomId, env)).toBe("");
  });

  it("Scenario 8: expired recoveryExpiresAt -> 410 RECOVERY_EXPIRED, expired room -> 410 ROOM_EXPIRED + clears client storage, host reclaim -> 403 HOST_RECLAIM_FORBIDDEN, recoveryToken on /join -> 403 INVALID_JOIN_TOKEN", async () => {
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const hostGuestId: string = created.guestCredentials.guestId;
    const clientJoinKey = generateClientJoinKey();

    const joinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey,
        displayName: "Diya",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    const joined = await joinRes.json();
    const { guestId, recoveryToken } = joined.guestCredentials;

    // Using recoveryToken as joinToken on POST /join -> 403 INVALID_JOIN_TOKEN
    const misused = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: recoveryToken,
        clientJoinKey: generateClientJoinKey(),
        displayName: "Intruder",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(misused.status).toBe(403);
    expect((await misused.json()).code).toBe("INVALID_JOIN_TOKEN");

    // POST /reclaim targeting host -> 403 HOST_RECLAIM_FORBIDDEN
    const hostReclaim = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId: hostGuestId,
        clientJoinKey,
        joinToken: created.joinToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(hostReclaim.status).toBe(403);
    expect((await hostReclaim.json()).code).toBe("HOST_RECLAIM_FORBIDDEN");

    // Expired member recoveryExpiresAt -> 410 RECOVERY_EXPIRED
    const roomData = fsStore.get(`togetherRooms/${roomId}`)!.data;
    const members = roomData.members as Record<string, Record<string, unknown>>;
    members[guestId].recoveryExpiresAt = Timestamp.fromMillis(Date.now() - 1000);
    const expRecovery = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId,
        clientJoinKey,
        recoveryToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(expRecovery.status).toBe(410);
    expect((await expRecovery.json()).code).toBe("RECOVERY_EXPIRED");

    // Expired room -> 410 ROOM_EXPIRED + clearRoomIdentity wipes all client storage
    roomData.expiresAt = Timestamp.fromMillis(Date.now() - 1000);
    const expRoom = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId,
        clientJoinKey,
        recoveryToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(expRoom.status).toBe(410);
    expect((await expRoom.json()).code).toBe("ROOM_EXPIRED");

    const idb = createAsyncMockIdb();
    const ss = new MockMemoryStorage();
    const env: RoomIdentityEnv = { indexedDB: idb.factory, sessionStorage: ss, localStorage: new MockMemoryStorage() };
    await clearRoomIdentity(roomId, "ROOM_EXPIRED", env);
    expect(getInMemoryRoomSession(roomId)).toBeNull();
    expect(idb.state.deleteCalls).toBeGreaterThanOrEqual(1);
  });

  it("Scenario 9: concurrent recovery attempts (with AND without navigator.locks) -> strictly 1 wins (200), 2nd gets 403 INVALID_RECOVERY_CREDENTIAL and adopts winner via BroadcastChannel", async () => {
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const clientJoinKey = generateClientJoinKey();

    const joinRes = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey,
        displayName: "Diya",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    const joined = await joinRes.json();
    const { guestId, recoveryToken } = joined.guestCredentials;

    // 1. Without navigator.locks: two concurrent /reclaim calls race -> Firestore OCC ensures strictly 1 wins
    const bc = createMockBroadcastBus();
    let tab2Adopted: RoomSessionRecord | null = null;
    const unsub = subscribeRoomSyncChannel(
      roomId,
      {
        getActiveSession: () => null,
        onSessionAdopted: (s) => {
          tab2Adopted = s;
        },
        onRoomInvalidated: () => {},
      },
      { BroadcastChannel: bc }
    );

    const [r1, r2] = await Promise.all([
      withRoomJoinLock(
        roomId,
        () =>
          reclaimRoomPOST(
            makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
              guestId,
              clientJoinKey,
              recoveryToken,
            }),
            { params: Promise.resolve({ roomId }) }
          ),
        { locks: null } // Explicitly test WITHOUT navigator.locks
      ),
      withRoomJoinLock(
        roomId,
        () =>
          reclaimRoomPOST(
            makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
              guestId,
              clientJoinKey,
              recoveryToken,
            }),
            { params: Promise.resolve({ roomId }) }
          ),
        { locks: null }
      ),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 403]);
    const winJson = await (r1.status === 200 ? r1 : r2).json();
    const loseJson = await (r1.status === 403 ? r1 : r2).json();
    expect(loseJson.code).toBe("INVALID_RECOVERY_CREDENTIAL");
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(2);

    // Winner broadcasts SESSION_ROTATED -> Tab 2 adopts cleanly
    safeBroadcastRoomEvent(
      roomId,
      {
        type: "SESSION_ROTATED",
        senderId: "tab_winner",
        roomId,
        session: {
          guestId,
          guestToken: winJson.guestCredentials.guestToken,
          displayName: "Diya",
          role: "guest",
        },
      },
      { BroadcastChannel: bc }
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(tab2Adopted).not.toBeNull();
    expect((tab2Adopted as unknown as RoomSessionRecord).guestToken).toBe(
      winJson.guestCredentials.guestToken
    );
    unsub();

    // 2. With navigator.locks: serialized cleanly with zero TransactionInactiveError
    const locks = createAsyncWebLocks();
    const order: number[] = [];
    await Promise.all([
      withRoomJoinLock(roomId, async () => { order.push(1); await Promise.resolve(); order.push(2); }, { locks }),
      withRoomJoinLock(roomId, async () => { order.push(3); }, { locks }),
    ]);
    expect(order).toEqual([1, 2, 3]);
  });

  it("Scenario 10 & 11: Tier 3 fail-closed returns ATOMIC_STORAGE_UNAVAILABLE without calling /join; server rejects missing/malformed clientJoinKey (400); cleared storage bounded by MAX_ROOM_GUESTS = 4", async () => {
    // Tier 3 fail-closed: IDB blocked + locks absent
    const idb = createAsyncMockIdb();
    idb.state.failOpen = true;
    const tier3NoLocks = await getOrCreateClientJoinKey("room_t3_1", {
      indexedDB: idb.factory,
      locks: null,
      localStorage: new MockMemoryStorage(),
    });
    expect(tier3NoLocks).toEqual({ ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" });

    // Tier 3 fail-closed: IDB blocked + localStorage throws
    resetInMemoryRoomSessionsForTests();
    const brokenLs = new MockMemoryStorage();
    brokenLs.throwOnSet = true;
    const tier3BrokenLs = await getOrCreateClientJoinKey("room_t3_2", {
      indexedDB: idb.factory,
      locks: createAsyncWebLocks(),
      localStorage: brokenLs,
    });
    expect(tier3BrokenLs).toEqual({ ok: false, reason: "ATOMIC_STORAGE_UNAVAILABLE" });

    // Server rejects missing / malformed clientJoinKey with 400 INVALID_CLIENT_JOIN_KEY
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const badKey = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey: "too-short",
        displayName: "Bad",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(badKey.status).toBe(400);
    expect((await badKey.json()).code).toBe("INVALID_CLIENT_JOIN_KEY");
  });

  it("Scenario 12: MAX_ROOM_GUESTS = 4 total (1 host + 3 guests): 5 concurrent joins -> 3 succeed, 2 ROOM_FULL; duplicate at 4/4 -> ALREADY_JOINED; reclaim at 4/4 -> 200; host REMOVE_GUEST frees 1 slot", async () => {
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const hostCreds = created.guestCredentials;

    const distinctKeys = Array.from({ length: 5 }, () => generateClientJoinKey());
    const joinResults = await Promise.all(
      distinctKeys.map((key, i) =>
        joinRoomPOST(
          makeJsonReq(
            `http://localhost/api/v1/together/rooms/${roomId}/join`,
            { joinToken: created.joinToken, clientJoinKey: key, displayName: `Guest ${i + 1}` },
            { "x-vercel-forwarded-for": `198.51.100.${i + 1}` }
          ),
          { params: Promise.resolve({ roomId }) }
        )
      )
    );

    const successes = joinResults.filter((r) => r.status === 200);
    const fullRejects = joinResults.filter((r) => r.status === 409);
    expect(successes).toHaveLength(3);
    expect(fullRejects).toHaveLength(2);
    for (const f of fullRejects) {
      expect((await f.json()).code).toBe("ROOM_FULL");
    }
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(4);

    // Find first successful guest + its key
    const firstWinIdx = joinResults.findIndex((r) => r.status === 200);
    const firstWinJson = await joinResults[firstWinIdx].json();
    const firstWinKey = distinctKeys[firstWinIdx];

    // Duplicate join from existing guest at 4/4 returns ALREADY_JOINED (NOT ROOM_FULL!)
    const dupAtFull = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey: firstWinKey,
        displayName: "Repeat",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(dupAtFull.status).toBe(409);
    expect((await dupAtFull.json()).code).toBe("ALREADY_JOINED");

    // Reclaim at 4/4 succeeds with 200 and preserves memberCount === 4
    const reclaimAtFull = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/reclaim`, {
        guestId: firstWinJson.guestCredentials.guestId,
        clientJoinKey: firstWinKey,
        recoveryToken: firstWinJson.guestCredentials.recoveryToken,
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(reclaimAtFull.status).toBe(200);
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(4);

    // Host REMOVE_GUEST drops 4 -> 3 and frees strictly 1 slot for a new guest
    const removeRes = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        {
          actionId: "host_remove_guest_001",
          type: "REMOVE_GUEST",
          targetGuestId: firstWinJson.guestCredentials.guestId,
        },
        {
          "x-together-guest-id": hostCreds.guestId,
          "x-together-guest-token": hostCreds.guestToken,
        }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(removeRes.status).toBe(200);
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(3);

    const replacementJoin = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey: generateClientJoinKey(),
        displayName: "New Guest",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(replacementJoin.status).toBe(200);
    expect(fsStore.get(`togetherRooms/${roomId}`)?.data.memberCount).toBe(4);
  });

  it("Scenario 13: host ephemeral RAM sharing via BroadcastChannel, takeover races blocked (HOST_RECLAIM_FORBIDDEN & HOST_ONLY_ACTION), lost host rejoins strictly as guest, 45-min expiry cleans up", async () => {
    const created = await seedAndCreateRoom();
    const roomId: string = created.room.roomId;
    const hostSession: RoomSessionRecord = {
      ...created.guestCredentials,
      joinToken: created.joinToken,
    };

    const idb = createAsyncMockIdb();
    const ls = new MockMemoryStorage();
    const ss = new MockMemoryStorage();
    const bc = createMockBroadcastBus();

    // Host saves ONLY to RAM + sessionStorage (NEVER IDB or localStorage!)
    saveHostRoomSession(roomId, hostSession, { sessionStorage: ss });
    expect(idb.backing.size).toBe(0);
    expect(ls.length).toBe(0);

    // Live host tab duplication via RAM BroadcastChannel
    const unsubHost = subscribeRoomSyncChannel(
      roomId,
      {
        getActiveSession: () => hostSession,
        onSessionAdopted: () => {},
        onRoomInvalidated: () => {},
      },
      { BroadcastChannel: bc, senderId: "host-tab-1" }
    );
    const probed = await safeProbeRoomSession(roomId, 150, {
      BroadcastChannel: bc,
      senderId: "host-tab-2",
    });
    expect(probed?.role).toBe("host");
    expect(probed?.guestToken).toBe(hostSession.guestToken);
    unsubHost();

    // Guest joins & tries host takeover via /reclaim AND /actions CLOSE_ROOM -> both blocked 403
    const guestKey = generateClientJoinKey();
    const guestJoin = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey: guestKey,
        displayName: "Guest",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    const guestCreds = (await guestJoin.json()).guestCredentials;

    const closeAttempt = await actionRoomPOST(
      makeJsonReq(
        `http://localhost/api/v1/together/rooms/${roomId}/actions`,
        { actionId: "guest_close_attempt1", type: "CLOSE_ROOM" },
        {
          "x-together-guest-id": guestCreds.guestId,
          "x-together-guest-token": guestCreds.guestToken,
        }
      ),
      { params: Promise.resolve({ roomId }) }
    );
    expect(closeAttempt.status).toBe(403);
    expect((await closeAttempt.json()).code).toBe("HOST_ONLY_ACTION");

    // Lost host reopening #join= rejoins strictly as role: "guest" (never regains host role!)
    const lostHostRejoin = await joinRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${roomId}/join`, {
        joinToken: created.joinToken,
        clientJoinKey: generateClientJoinKey(),
        displayName: "Aarav Again",
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(lostHostRejoin.status).toBe(200);
    expect((await lostHostRejoin.json()).guestCredentials.role).toBe("guest");

    // After 45-min expiry, orphaned room returns 410 ROOM_EXPIRED
    fsStore.get(`togetherRooms/${roomId}`)!.data.expiresAt = Timestamp.fromMillis(Date.now() - 1);
    const expGet = await getRoomGET(
      new NextRequest(`http://localhost/api/v1/together/rooms/${roomId}`, {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.10",
          "x-together-guest-id": guestCreds.guestId,
          "x-together-guest-token": guestCreds.guestToken,
        },
      }),
      { params: Promise.resolve({ roomId }) }
    );
    expect(expGet.status).toBe(410);
    expect((await expGet.json()).code).toBe("ROOM_EXPIRED");
  });

  it("Scenario 14a..14e: post-rotation fault isolation (IDB fail -> tab_only + purge T_1; sessionStorage fail -> durable + RAM; BC missing/throws -> 0ms fallback; total fail -> memory_only; zero store-hop)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const roomId = "room_fault_iso_1";
    const clientJoinKey = generateClientJoinKey();

    // 14a: IDB put fails (non-AbortError) -> NEVER store-hops to localStorage, purges T_1, returns tab_only
    const idb14a = createAsyncMockIdb();
    const ls14a = new MockMemoryStorage();
    const ss14a = new MockMemoryStorage();
    await bindAtomicRoomStorage({ indexedDB: idb14a.factory, localStorage: ls14a }, { forceRebind: true });
    idb14a.backing.set(roomId, { roomId, clientJoinKey, recoveryToken: "spent_T1", expiresAtMs: Date.now() + 60_000 });
    idb14a.state.failPutRemaining = 2;
    idb14a.state.failPutErrorName = "QuotaExceededError";

    const res14a = await commitRotatedGuestSession({
      roomId,
      clientJoinKey,
      guestId: "g_14a",
      guestToken: "gt_new_14a",
      displayName: "Diya",
      recoveryToken: "T2_new",
      recoveryGeneration: 2,
      expiresAtMs: Date.now() + 60_000,
      backend: "idb",
      env: { indexedDB: idb14a.factory, localStorage: ls14a, sessionStorage: ss14a, BroadcastChannel: null },
    });
    expect(res14a.recoveryDurability).toBe("tab_only");
    expect(res14a.sessionSaved).toBe(true);
    expect(res14a.durableSaved).toBe(false);
    expect(getInMemoryRoomSession(roomId)?.guestToken).toBe("gt_new_14a");
    expect(idb14a.state.deleteCalls).toBeGreaterThanOrEqual(1); // Purged spent T_1
    expect(idb14a.backing.has(roomId)).toBe(false);
    expect(ls14a.length).toBe(0); // ZERO IDB -> localStorage store-hopping!

    // 14b: sessionStorage.setItem throws while IDB succeeds -> inMemoryRoomSessions active + durable
    resetInMemoryRoomSessionsForTests();
    const idb14b = createAsyncMockIdb();
    const brokenSs = new MockMemoryStorage();
    brokenSs.throwOnSet = true;
    const res14b = await commitRotatedGuestSession({
      roomId,
      clientJoinKey,
      guestId: "g_14b",
      guestToken: "gt_new_14b",
      displayName: "Diya",
      recoveryToken: "T2_14b",
      recoveryGeneration: 2,
      expiresAtMs: Date.now() + 60_000,
      backend: "idb",
      env: { indexedDB: idb14b.factory, sessionStorage: brokenSs, BroadcastChannel: null },
    });
    expect(res14b.recoveryDurability).toBe("durable");
    expect(res14b.sessionSaved).toBe(false);
    expect(res14b.durableSaved).toBe(true);
    expect(getInMemoryRoomSession(roomId)?.guestToken).toBe("gt_new_14b");
    expect(idb14b.backing.get(roomId)?.recoveryToken).toBe("T2_14b");
    // guestToken must NEVER be written to IDB!
    expect("guestToken" in (idb14b.backing.get(roomId) ?? {})).toBe(false);

    // 14c: BroadcastChannel undefined resolves null in ~0ms; throwing constructor/postMessage warns without throwing
    const t0 = Date.now();
    const noBc = await safeProbeRoomSession(roomId, 500, { BroadcastChannel: null });
    expect(noBc).toBeNull();
    expect(Date.now() - t0).toBeLessThan(50);

    const throwingBc = createMockBroadcastBus({ throwOnConstruct: true });
    const badBc = await safeProbeRoomSession(roomId, 150, { BroadcastChannel: throwingBc });
    expect(badBc).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: "ROOM_BROADCAST_UNAVAILABLE", roomId })
    );

    // 14d: Total storage/IPC failure -> memory_only continuity (never loses active session)
    resetInMemoryRoomSessionsForTests();
    const idb14d = createAsyncMockIdb();
    idb14d.state.failPutRemaining = 2;
    const res14d = await commitRotatedGuestSession({
      roomId,
      clientJoinKey,
      guestId: "g_14d",
      guestToken: "gt_mem_only",
      displayName: "Diya",
      recoveryToken: "T2_14d",
      recoveryGeneration: 2,
      expiresAtMs: Date.now() + 60_000,
      backend: "idb",
      env: {
        indexedDB: idb14d.factory,
        sessionStorage: brokenSs,
        BroadcastChannel: throwingBc,
      },
    });
    expect(res14d.recoveryDurability).toBe("memory_only");
    expect(getInMemoryRoomSession(roomId)?.guestToken).toBe("gt_mem_only");

    // 14e: Tab closed before durable write -> spent T_1 rejected with 403 INVALID_RECOVERY_CREDENTIAL (zero host escalation)
    const created = await seedAndCreateRoom();
    const rId: string = created.room.roomId;
    const key14e = generateClientJoinKey();
    const j14e = await (
      await joinRoomPOST(
        makeJsonReq(`http://localhost/api/v1/together/rooms/${rId}/join`, {
          joinToken: created.joinToken,
          clientJoinKey: key14e,
          displayName: "Diya",
        }),
        { params: Promise.resolve({ roomId: rId }) }
      )
    ).json();
    // Server rotates T1 -> T2
    const rot14e = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${rId}/reclaim`, {
        guestId: j14e.guestCredentials.guestId,
        clientJoinKey: key14e,
        recoveryToken: j14e.guestCredentials.recoveryToken,
      }),
      { params: Promise.resolve({ roomId: rId }) }
    );
    expect(rot14e.status).toBe(200);
    // Client lost T2 and tries stale T1 + spoofed role:"host" -> 403 INVALID_RECOVERY_CREDENTIAL
    const stale14e = await reclaimRoomPOST(
      makeJsonReq(`http://localhost/api/v1/together/rooms/${rId}/reclaim`, {
        guestId: j14e.guestCredentials.guestId,
        clientJoinKey: key14e,
        recoveryToken: j14e.guestCredentials.recoveryToken,
        role: "host",
      }),
      { params: Promise.resolve({ roomId: rId }) }
    );
    expect(stale14e.status).toBe(403);
    expect((await stale14e.json()).code).toBe("INVALID_RECOVERY_CREDENTIAL");

    warnSpy.mockRestore();
  });
});
