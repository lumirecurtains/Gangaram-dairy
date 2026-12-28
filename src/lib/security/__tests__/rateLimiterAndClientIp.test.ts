import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { extractTrustedClientIp, hashClientIpKey } from "@/lib/security/clientIp";
import {
  ATOMIC_RATE_LIMIT_SCOPES,
  computeShardCap,
  enforceAtomicRateLimit,
  MAX_JSON_BODY_BYTES,
  readBoundedJsonBody,
  resetAtomicL1CacheForTests,
} from "@/lib/security/rateLimiter";

type DocEntry = { version: number; data: Record<string, unknown> };

function createOccMockFirestore(options?: {
  simulateLatencyMs?: number;
  forceError?: Error | null;
  forceAbortedAlways?: boolean;
}) {
  const store = new Map<string, DocEntry>();
  let totalWrites = 0;

  const makeRef = (path: string) => ({
    path,
    id: path.split("/").pop() ?? "",
  });

  const db = {
    collection: (col: string) => ({
      doc: (id: string) => makeRef(`${col}/${id}`),
    }),
    doc: (path: string) => makeRef(path),
    async runTransaction<T>(
      fn: (tx: unknown) => Promise<T>,
      txOpts?: { maxAttempts?: number }
    ): Promise<T> {
      const maxAttempts = txOpts?.maxAttempts ?? 5;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (options?.forceError) {
          throw options.forceError;
        }
        if (options?.forceAbortedAlways) {
          const err = Object.assign(new Error("10 ABORTED: cross-transaction contention"), {
            code: 10,
          });
          if (attempt === maxAttempts) throw err;
          continue;
        }

        const readVersions = new Map<string, number>();
        const stagedWrites = new Map<string, { data: Record<string, unknown>; merge: boolean }>();

        const tx = {
          get: async (ref: { path: string; id: string }) => {
            if (options?.simulateLatencyMs) {
              await new Promise((r) => setTimeout(r, options.simulateLatencyMs));
            }
            const cur = store.get(ref.path);
            readVersions.set(ref.path, cur?.version ?? 0);
            return {
              exists: Boolean(cur),
              id: ref.id,
              data: () => (cur ? { ...cur.data } : undefined),
            };
          },
          set: (
            ref: { path: string },
            data: Record<string, unknown>,
            opts?: { merge?: boolean }
          ) => {
            stagedWrites.set(ref.path, { data: { ...data }, merge: Boolean(opts?.merge) });
          },
        };

        const result = await fn(tx);

        // OCC conflict check before commit
        let conflicted = false;
        for (const [p, expectedVersion] of readVersions.entries()) {
          const liveVersion = store.get(p)?.version ?? 0;
          if (liveVersion !== expectedVersion) {
            conflicted = true;
            break;
          }
        }

        if (conflicted) {
          if (attempt === maxAttempts) {
            throw Object.assign(new Error("10 ABORTED: transaction contention"), { code: 10 });
          }
          // Tiny jittered backoff to simulate realistic Firestore OCC retry
          await new Promise((r) => setTimeout(r, 1 + (attempt % 3)));
          continue;
        }

        for (const [p, write] of stagedWrites.entries()) {
          const prev = store.get(p);
          const nextData =
            write.merge && prev ? { ...prev.data, ...write.data } : { ...write.data };
          store.set(p, { version: (prev?.version ?? 0) + 1, data: nextData });
          totalWrites += 1;
        }

        return result;
      }

      throw Object.assign(new Error("10 ABORTED: retries exhausted"), { code: 10 });
    },
  };

  return {
    db: db as unknown as Firestore,
    store,
    getTotalWrites: () => totalWrites,
    seed: (path: string, data: Record<string, unknown>) => {
      store.set(path, { version: 1, data: { ...data } });
    },
  };
}

describe("Part 2B — TWP-005 Trusted Client IP, Atomic Rate Limiter & 16 KiB Body Guard", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    resetAtomicL1CacheForTests();
    savedEnv.VERCEL = process.env.VERCEL;
    savedEnv.TRUSTED_IP_HEADER = process.env.TRUSTED_IP_HEADER;
    savedEnv.TRUSTED_PROXY_HOPS = process.env.TRUSTED_PROXY_HOPS;
    delete process.env.VERCEL;
    delete process.env.TRUSTED_IP_HEADER;
    delete process.env.TRUSTED_PROXY_HOPS;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.restoreAllMocks();
  });

  it("extractTrustedClientIp enforces Vercel/env gating, ignores spoofed XFF & UA, and warns RATE_LIMIT_MISSING_TRUSTED_IP (AUD-03, AUD-09)", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // 1. Outside Vercel with NO env configured: ignores x-vercel-forwarded-for & x-forwarded-for
    const spoofReq = new NextRequest("http://localhost/api/v1/together/partner-track", {
      headers: {
        "x-vercel-forwarded-for": "1.2.3.4",
        "x-forwarded-for": "9.9.9.9, 8.8.8.8",
        "user-agent": "SpoofBrowser/1.0",
        "accept-language": "en-US",
      },
    });
    expect(
      extractTrustedClientIp(spoofReq, { endpoint: "together:partner-track:ip" })
    ).toEqual({ kind: "missing" });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "RATE_LIMIT_MISSING_TRUSTED_IP",
        endpoint: "together:partner-track:ip",
      })
    );

    // 2. On Vercel (VERCEL=1): trusts x-vercel-forwarded-for
    process.env.VERCEL = "1";
    expect(extractTrustedClientIp(spoofReq, { endpoint: "test" })).toEqual({
      kind: "ip",
      ip: "1.2.3.4",
    });
    delete process.env.VERCEL;

    // 3. Outside Vercel with explicit TRUSTED_IP_HEADER
    process.env.TRUSTED_IP_HEADER = "cf-connecting-ip";
    const cfReq = new NextRequest("http://localhost/api/v1/together/partner-track", {
      headers: {
        "cf-connecting-ip": "198.51.100.77",
        "x-forwarded-for": "203.0.113.1",
      },
    });
    expect(extractTrustedClientIp(cfReq)).toEqual({ kind: "ip", ip: "198.51.100.77" });
    delete process.env.TRUSTED_IP_HEADER;

    // 4. Outside Vercel with explicit TRUSTED_PROXY_HOPS=1 uses rightmost XFF hop (never spoofable leftmost)
    process.env.TRUSTED_PROXY_HOPS = "1";
    expect(extractTrustedClientIp(spoofReq)).toEqual({ kind: "ip", ip: "8.8.8.8" });

    // Deterministic IP hash key ignores UA/Accept-Language
    expect(hashClientIpKey("8.8.8.8", "together:partner-track:ip")).toBe(
      hashClientIpKey("8.8.8.8", "together:partner-track:ip")
    );
    expect(hashClientIpKey("8.8.8.8", "together:partner-track:ip")).toHaveLength(32);
  });

  it("rotating UA, Accept-Language, and spoofed X-Forwarded-For with missing trusted IP hits 429 ANON_GLOBAL_RATE_LIMITED at exact limit", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mock = createOccMockFirestore();
    const nowMs = Date.UTC(2026, 11, 28, 10, 15, 0);

    for (let i = 0; i < 3; i++) {
      const req = new NextRequest("http://localhost/api/v1/together/partner-track", {
        headers: {
          "x-forwarded-for": `203.0.113.${i + 1}`,
          "user-agent": `RotatingBot/${i}`,
          "accept-language": `en-US,q=0.${i + 1}`,
        },
      });
      const res = await enforceAtomicRateLimit({
        request: req,
        scope: "together:partner-track:ip",
        anonGlobalLimit: 3,
        globalLimit: 1000,
        nowMs,
        db: mock.db,
      });
      expect(res.allowed).toBe(true);
    }

    const blocked = await enforceAtomicRateLimit({
      request: new NextRequest("http://localhost/api/v1/together/partner-track", {
        headers: {
          "x-forwarded-for": "198.51.100.250",
          "user-agent": "BrandNewUA/99",
          "accept-language": "hi-IN",
        },
      }),
      scope: "together:partner-track:ip",
      anonGlobalLimit: 3,
      globalLimit: 1000,
      nowMs,
      db: mock.db,
    });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.status).toBe(429);
      expect(blocked.code).toBe("ANON_GLOBAL_RATE_LIMITED");
      expect(Number(blocked.headers["Retry-After"])).toBeGreaterThanOrEqual(1);
    }
    warnSpy.mockRestore();
  });

  it("K=1 evaluates subject BEFORE global and performs 0 global writes on subject reject", async () => {
    const mock = createOccMockFirestore();
    const nowMs = Date.UTC(2026, 11, 28, 10, 0, 0);

    // First 2 requests succeed (4 writes: 2 subject + 2 global)
    for (let i = 0; i < 2; i++) {
      const r = await enforceAtomicRateLimit({
        scope: "orders:partner-share:uid",
        uid: "uid-1",
        subjectLimit: 2,
        globalLimit: 300,
        nowMs,
        db: mock.db,
      });
      expect(r.allowed).toBe(true);
    }
    const writesBeforeReject = mock.getTotalWrites();
    const globalBeforeReject = Number(
      mock.store.get("rateLimitCounters/orders_partner-share_uid_global_2026122810")?.data
        .count ?? 0
    );
    expect(globalBeforeReject).toBe(2);

    // 3rd request from uid-1 fails UID_RATE_LIMITED with 0 global writes
    const rejected = await enforceAtomicRateLimit({
      scope: "orders:partner-share:uid",
      uid: "uid-1",
      subjectLimit: 2,
      globalLimit: 300,
      nowMs,
      db: mock.db,
    });
    expect(rejected.allowed).toBe(false);
    if (!rejected.allowed) {
      expect(rejected.status).toBe(429);
      expect(rejected.code).toBe("UID_RATE_LIMITED");
    }
    expect(mock.getTotalWrites()).toBe(writesBeforeReject);
    expect(
      mock.store.get("rateLimitCounters/orders_partner-share_uid_global_2026122810")?.data.count
    ).toBe(2);

    // Every written counter includes windowStart and ttlAt
    const subjectDoc = mock.store.get(
      "rateLimitCounters/orders_partner-share_uid_uid_uid-1_2026122810"
    )?.data;
    expect(subjectDoc?.windowStart).toBeInstanceOf(Timestamp);
    expect(subjectDoc?.ttlAt).toBeInstanceOf(Timestamp);
  });

  it("K=4 skew-immune spillover drains s1..s3 when s0 is pre-saturated and returns GLOBAL_CAP_REACHED only at exact globalLimit+1", async () => {
    process.env.VERCEL = "1";
    const mock = createOccMockFirestore();
    const nowMs = Date.UTC(2026, 11, 28, 11, 0, 0);
    const globalLimit = 10; // Caps: s0=3, s1=3, s2=2, s3=2 (sum === 10)
    expect(
      computeShardCap(globalLimit, 0) +
        computeShardCap(globalLimit, 1) +
        computeShardCap(globalLimit, 2) +
        computeShardCap(globalLimit, 3)
    ).toBe(globalLimit);

    // Pre-saturate s0 completely (3/3), leave s1..s3 at 0
    mock.seed("rateLimitCounters/together_partner-track_ip_global_2026122811_s0", {
      count: 3,
      windowStart: Timestamp.fromMillis(nowMs),
      ttlAt: Timestamp.fromMillis(nowMs + 86_400_000),
    });

    // Remaining 7 global slots (s1=3, s2=2, s3=2) MUST ALL succeed even if startShard always starts at 0!
    for (let i = 0; i < 7; i++) {
      const req = new NextRequest("http://localhost/api/v1/together/partner-track", {
        headers: { "x-vercel-forwarded-for": `10.0.0.${i + 1}` },
      });
      const res = await enforceAtomicRateLimit({
        request: req,
        scope: "together:partner-track:ip",
        globalLimit,
        subjectLimit: 120,
        burstLimit: 0,
        shards: 4,
        nowMs,
        db: mock.db,
        selectStartShard: () => 0,
      });
      expect(res.allowed).toBe(true);
    }

    // 11th total global request (8th after s0=3) MUST hit 429 GLOBAL_CAP_REACHED
    const capped = await enforceAtomicRateLimit({
      request: new NextRequest("http://localhost/api/v1/together/partner-track", {
        headers: { "x-vercel-forwarded-for": "10.0.0.99" },
      }),
      scope: "together:partner-track:ip",
      globalLimit,
      subjectLimit: 120,
      burstLimit: 0,
      shards: 4,
      nowMs,
      db: mock.db,
      selectStartShard: () => 0,
    });
    expect(capped.allowed).toBe(false);
    if (!capped.allowed) {
      expect(capped.status).toBe(429);
      expect(capped.code).toBe("GLOBAL_CAP_REACHED");
    }
  });

  it("handles 32 concurrent multi-IP requests below global cap with 0% fail-open, 0% false 503, <5% contention, and p95 <= 3 attempts", async () => {
    process.env.VERCEL = "1";
    const mock = createOccMockFirestore({ simulateLatencyMs: 0 });
    const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);

    const results = await Promise.all(
      Array.from({ length: 32 }, (_, idx) => {
        const req = new NextRequest("http://localhost/api/v1/together/partner-track", {
          headers: { "x-vercel-forwarded-for": `192.0.2.${idx + 1}` },
        });
        return enforceAtomicRateLimit({
          request: req,
          scope: "together:partner-track:ip",
          globalLimit: 1_000,
          subjectLimit: 120,
          burstLimit: 15,
          shards: 4,
          nowMs,
          db: mock.db,
        });
      })
    );

    const false503 = results.filter((r) => !r.allowed && r.status === 503).length;
    const contention = results.filter(
      (r) => !r.allowed && r.code === "RATE_LIMIT_CONTENTION"
    ).length;
    const attempts = results.map((r) => r.attempts).sort((a, b) => a - b);
    const p95 = attempts[Math.min(attempts.length - 1, Math.floor(attempts.length * 0.95))];

    expect(false503).toBe(0);
    expect(contention / results.length).toBeLessThan(0.05);
    expect(p95).toBeLessThanOrEqual(3);

    // Sum of all 4 shard counts equals exact number of allowed requests (0% fail-open)
    const allowedCount = results.filter((r) => r.allowed).length;
    let totalShardCount = 0;
    for (let s = 0; s < 4; s++) {
      totalShardCount += Number(
        mock.store.get(`rateLimitCounters/together_partner-track_ip_global_2026122812_s${s}`)
          ?.data.count ?? 0
      );
    }
    expect(totalShardCount).toBe(allowedCount);
  });

  it("clamps Retry-After >= 1 across UTC :59:59.950Z -> :00:00.050Z rollover (AUD-12)", async () => {
    const mock = createOccMockFirestore();
    const beforeRolloverMs = Date.UTC(2026, 11, 28, 12, 59, 59, 950);
    const afterRolloverMs = Date.UTC(2026, 11, 28, 13, 0, 0, 50);

    // Hit limit 50ms before UTC hour end -> Retry-After must clamp to integer >= 1 (never 0)
    await enforceAtomicRateLimit({
      scope: "orders:partner-share:uid",
      uid: "rollover-u",
      subjectLimit: 1,
      globalLimit: 300,
      nowMs: beforeRolloverMs,
      db: mock.db,
    });
    const blockedBefore = await enforceAtomicRateLimit({
      scope: "orders:partner-share:uid",
      uid: "rollover-u",
      subjectLimit: 1,
      globalLimit: 300,
      nowMs: beforeRolloverMs,
      db: mock.db,
    });
    expect(blockedBefore.allowed).toBe(false);
    if (!blockedBefore.allowed) {
      expect(blockedBefore.status).toBe(429);
      expect(blockedBefore.headers["Retry-After"]).toBe("1");
      expect(blockedBefore.retryAfterSeconds).toBe(1);
    }

    // 100ms later, new UTC hour bucket (13) opens cleanly!
    const allowedAfter = await enforceAtomicRateLimit({
      scope: "orders:partner-share:uid",
      uid: "rollover-u",
      subjectLimit: 1,
      globalLimit: 300,
      nowMs: afterRolloverMs,
      db: mock.db,
    });
    expect(allowedAfter.allowed).toBe(true);
  });

  it("maps gRPC ABORTED (10) exhaustion -> 429 RATE_LIMIT_CONTENTION (Retry-After: 2) and UNAVAILABLE (14) -> 503 QUOTA_CHECK_FAILED (AUD-14)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const abortedMock = createOccMockFirestore({ forceAbortedAlways: true });
    const abortedRes = await enforceAtomicRateLimit({
      scope: "orders:partner-share:uid",
      uid: "u-abort",
      db: abortedMock.db,
    });
    expect(abortedRes.allowed).toBe(false);
    if (!abortedRes.allowed) {
      expect(abortedRes.status).toBe(429);
      expect(abortedRes.code).toBe("RATE_LIMIT_CONTENTION");
      expect(abortedRes.headers["Retry-After"]).toBe("2");
    }
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: "RATE_LIMIT_TX_CONTENTION" })
    );

    const unavailableMock = createOccMockFirestore({
      forceError: Object.assign(new Error("14 UNAVAILABLE: Firestore unreachable"), { code: 14 }),
    });
    const unavailableRes = await enforceAtomicRateLimit({
      scope: "orders:partner-share:uid",
      uid: "u-down",
      db: unavailableMock.db,
    });
    expect(unavailableRes.allowed).toBe(false);
    if (!unavailableRes.allowed) {
      expect(unavailableRes.status).toBe(503);
      expect(unavailableRes.code).toBe("QUOTA_CHECK_FAILED");
      expect(unavailableRes.headers["Cache-Control"]).toBe("private, no-store");
    }
    expect(errSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: "RATE_LIMIT_STORAGE_FAILURE" })
    );
  });

  it("supports [guestRef]-only verified-guest mode (zero global doc writes) and L1 burst pre-filter", async () => {
    const mock = createOccMockFirestore();
    const nowMs = Date.UTC(2026, 11, 28, 14, 0, 0);

    for (let i = 0; i < 2; i++) {
      const r = await enforceAtomicRateLimit({
        scope: "together:room-read:guest",
        guestId: "guest-1",
        subjectLimit: 120,
        burstLimit: 2,
        nowMs,
        db: mock.db,
      });
      expect(r.allowed).toBe(true);
    }

    // 3rd request in same minute hits L1 BURST_RATE_LIMITED with 0 Firestore writes
    const writesBeforeBurst = mock.getTotalWrites();
    const burst = await enforceAtomicRateLimit({
      scope: "together:room-read:guest",
      guestId: "guest-1",
      subjectLimit: 120,
      burstLimit: 2,
      nowMs,
      db: mock.db,
    });
    expect(burst.allowed).toBe(false);
    if (!burst.allowed) {
      expect(burst.status).toBe(429);
      expect(burst.code).toBe("BURST_RATE_LIMITED");
      expect(Number(burst.headers["Retry-After"])).toBeGreaterThanOrEqual(1);
      expect(Number(burst.headers["Retry-After"])).toBeLessThanOrEqual(60);
    }
    expect(mock.getTotalWrites()).toBe(writesBeforeBurst);
    // Verify ZERO global docs were created
    const globalKeys = [...mock.store.keys()].filter((k) => k.includes("_global_"));
    expect(globalKeys).toHaveLength(0);
  });

  it("readBoundedJsonBody enforces 16 KiB cap on both Content-Length and chunked streams without Content-Length (AUD-18b)", async () => {
    const oversizedPayload = JSON.stringify({ pad: "a".repeat(MAX_JSON_BODY_BYTES + 128) });

    // 1. Content-Length rejection
    const reqWithHeader = new NextRequest("http://localhost/api/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(oversizedPayload, "utf8")),
      },
      body: oversizedPayload,
    });
    const resHeader = await readBoundedJsonBody(reqWithHeader, MAX_JSON_BODY_BYTES);
    expect(resHeader.ok).toBe(false);
    if (!resHeader.ok) {
      expect(resHeader.status).toBe(413);
      expect(resHeader.code).toBe("PAYLOAD_TOO_LARGE");
      expect(resHeader.response.headers.get("cache-control")).toBe("private, no-store");
    }

    // 2. Chunked ReadableStream WITHOUT Content-Length header
    const chunkBytes = new TextEncoder().encode(oversizedPayload);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const half = Math.floor(chunkBytes.byteLength / 2);
        controller.enqueue(chunkBytes.slice(0, half));
        controller.enqueue(chunkBytes.slice(half));
        controller.close();
      },
    });
    const chunkedReq = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
      // @ts-expect-error Node fetch Request duplex option
      duplex: "half",
    });
    expect(chunkedReq.headers.get("content-length")).toBeNull();
    const resChunked = await readBoundedJsonBody(chunkedReq, MAX_JSON_BODY_BYTES);
    expect(resChunked.ok).toBe(false);
    if (!resChunked.ok) {
      expect(resChunked.status).toBe(413);
      expect(resChunked.code).toBe("PAYLOAD_TOO_LARGE");
    }

    // 3. Valid small JSON passes
    const smallReq = new NextRequest("http://localhost/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "abc.def" }),
    });
    const resOk = await readBoundedJsonBody(smallReq, MAX_JSON_BODY_BYTES);
    expect(resOk.ok).toBe(true);
    if (resOk.ok) {
      expect(resOk.body.token).toBe("abc.def");
    }
  });

  it("matches exact Design C.7 / AUD-09 ATOMIC_RATE_LIMIT_SCOPES presets across all 7 scopes", () => {
    expect(ATOMIC_RATE_LIMIT_SCOPES).toEqual({
      "orders:partner-share:uid": {
        subjectKind: "uid",
        globalLimit: 300,
        subjectLimit: 20,
        burstLimit: 0,
        shards: 1,
      },
      "together:partner-track:ip": {
        subjectKind: "ip",
        globalLimit: 1_000,
        anonGlobalLimit: 30,
        subjectLimit: 120,
        burstLimit: 15,
        shards: 4,
      },
      "together:rooms:create": {
        subjectKind: "ip",
        globalLimit: 60,
        anonGlobalLimit: 5,
        subjectLimit: 5,
        burstLimit: 0,
        shards: 1,
      },
      "together:rooms:join": {
        subjectKind: "ip",
        globalLimit: 400,
        anonGlobalLimit: 20,
        subjectLimit: 30,
        burstLimit: 10,
        shards: 1,
      },
      "together:rooms:read": {
        subjectKind: "ip",
        globalLimit: 2_000,
        anonGlobalLimit: 60,
        subjectLimit: 300,
        burstLimit: 30,
        shards: 4,
      },
      "together:rooms:actions": {
        subjectKind: "ip",
        globalLimit: 1_500,
        anonGlobalLimit: 40,
        subjectLimit: 240,
        burstLimit: 20,
        shards: 4,
      },
      "together:room-read:guest": {
        subjectKind: "guest",
        globalLimit: 0,
        subjectLimit: 120,
        burstLimit: 15,
        shards: 0,
      },
    });
  });
});
