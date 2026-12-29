import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockCheckRateLimit = vi.fn();

// ============================================================
// INDEPENDENT SIMULATED FIRESTORE TRUETIME SERVER ENGINE
// Completely independent of application Date.now() so skewed
// Vercel instances (T - 15s vs T + 15s) can be tested honestly.
// ============================================================

const SERVER_TS_SENTINEL = { __serverTs: true } as const;

interface SimTimestamp {
  _ms: number;
  toMillis: () => number;
}

function makeSimTs(ms: number): SimTimestamp {
  return { _ms: ms, toMillis: () => ms };
}

function resolveSentinels(
  obj: Record<string, unknown>,
  commitServerMs: number
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === SERVER_TS_SENTINEL) {
      out[k] = makeSimTs(commitServerMs);
    } else if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as SimTimestamp).toMillis === "function") {
      out[k] = makeSimTs((v as SimTimestamp).toMillis());
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = resolveSentinels(v as Record<string, unknown>, commitServerMs);
    } else {
      out[k] = v;
    }
  }
  return out;
}

class SimulatedFirestore {
  docs = new Map<string, Record<string, unknown>>();
  serverNowMs = 1_766_571_000_000;
  omitReadTime = false;
  failTransactions = false;
  failNextBackoffWrite = false;
  txCount = 0;
  private txChain: Promise<unknown> = Promise.resolve();

  reset(startServerMs = 1_766_571_000_000) {
    this.docs.clear();
    this.serverNowMs = startServerMs;
    this.omitReadTime = false;
    this.failTransactions = false;
    this.failNextBackoffWrite = false;
    this.txCount = 0;
    this.txChain = Promise.resolve();
  }

  advanceServerTime(deltaMs: number) {
    this.serverNowMs += deltaMs;
  }

  collection(colPath: string) {
    return {
      doc: (docId: string) => {
        const fullPath = `${colPath}/${docId}`;
        return {
          __path: fullPath,
          id: docId,
          get: async () => this.makeSnapshot(fullPath),
          set: async (payload: Record<string, unknown>, opts?: { merge?: boolean }) => {
            const resolved = resolveSentinels(payload, this.serverNowMs);
            if (opts?.merge && this.docs.has(fullPath)) {
              this.docs.set(fullPath, { ...this.docs.get(fullPath)!, ...resolved });
            } else {
              this.docs.set(fullPath, resolved);
            }
          },
        };
      },
    };
  }

  private makeSnapshot(fullPath: string) {
    const data = this.docs.get(fullPath);
    const snap: Record<string, unknown> = {
      exists: Boolean(data),
      id: fullPath.split("/").pop(),
      data: () => (data ? { ...data } : undefined),
    };
    if (!this.omitReadTime) {
      snap.readTime = makeSimTs(this.serverNowMs);
    }
    return snap;
  }

  // Serializes transactions just like Firestore single-document optimistic concurrency control
  runTransaction<T>(cb: (tx: unknown) => Promise<T>): Promise<T> {
    const run = async () => {
      this.txCount += 1;
      if (this.failTransactions) {
        throw new Error("Simulated Firestore unavailable");
      }
      const staged: Array<{ path: string; payload: Record<string, unknown>; merge?: boolean }> = [];
      const tx = {
        get: async (ref: { __path: string }) => this.makeSnapshot(ref.__path),
        set: (
          ref: { __path: string },
          payload: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) => {
          staged.push({ path: ref.__path, payload, merge: opts?.merge });
        },
      };
      const result = await cb(tx);
      if (
        this.failNextBackoffWrite &&
        staged.some((s) => s.payload.backoffUntil !== undefined && s.payload.backoffUntil !== null)
      ) {
        this.failNextBackoffWrite = false;
        throw new Error("Simulated transient Firestore backoff write failure");
      }
      for (const write of staged) {
        const resolved = resolveSentinels(write.payload, this.serverNowMs);
        if (write.merge && this.docs.has(write.path)) {
          this.docs.set(write.path, { ...this.docs.get(write.path)!, ...resolved });
        } else {
          this.docs.set(write.path, resolved);
        }
      }
      return result;
    };

    const next = this.txChain.then(run, run);
    this.txChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}

const simDb = new SimulatedFirestore();

vi.mock("@/lib/security/rateLimiter", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => SERVER_TS_SENTINEL,
  },
  Timestamp: {
    fromMillis: (ms: number) => makeSimTs(ms),
    now: () => makeSimTs(simDb.serverNowMs),
  },
  getFirestore: () => simDb,
}));

import { GET as reverseGeocodeGET } from "../reverse-geocode/route";
import { GET as pincodeGET } from "../pincode/route";
import {
  acquireGlobalNominatimSlot,
  buildGeocodeCacheKey,
  clearL1GeocodeCache,
  clearPincodeCache,
  GEOCODE_CACHE_COLLECTION,
  GEOCODING_TIMEOUT_MS,
  NOMINATIM_BACKOFF_MS,
  NOMINATIM_GLOBAL_SLOT_COLLECTION,
  NOMINATIM_GLOBAL_SLOT_DOC_ID,
  NOMINATIM_MIN_INTERVAL_MS,
  NOMINATIM_USER_AGENT,
  recordGlobalNominatimBackoff,
} from "@/lib/location/geocodingHelpers";
import { resolveBranchFromZones, type ResolvableBranchMetadata } from "@/lib/location/zoneResolver";
import type { DeliveryZoneRecord } from "@/lib/location/types";

function makeReverseReq(query: string, ip = "203.0.113.5") {
  return new NextRequest(`http://localhost/api/v1/location/reverse-geocode?${query}`, {
    method: "GET",
    headers: { "x-forwarded-for": ip },
  });
}

function makePincodeReq(query: string, ip = "203.0.113.5") {
  return new NextRequest(`http://localhost/api/v1/location/pincode?${query}`, {
    method: "GET",
    headers: { "x-forwarded-for": ip },
  });
}

const SAMPLE_NOMINATIM_PAYLOAD = {
  address: {
    road: "Station Road",
    suburb: "Lohia Nagar",
    city: "Begusarai",
    state: "Bihar",
    postcode: "851101",
  },
};

const SAMPLE_INDIAPOST_PAYLOAD = [
  {
    Status: "Success",
    PostOffice: [
      { Name: "Begusarai H.O", District: "Begusarai", State: "Bihar" },
      { Name: "Lohia Nagar", District: "Begusarai", State: "Bihar" },
      { Name: "Mirzapur Banduar", District: "Begusarai", State: "Bihar" },
    ],
  },
];

describe("Batch 3 — ₹0 Geocoding Proxies, L1/L2 Cache, Clock-Skew-Safe TrueTime Coordination & Fresh Backoff", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    simDb.reset();
    clearL1GeocodeCache();
    clearPincodeCache();
    vi.clearAllMocks();
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 29, resetAt: Date.now() + 60_000 });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // =========================================================================
  // A. NORMALIZATION, ROUNDING, VALIDATION, SSRF, TIMEOUT & LOG PRIVACY
  // =========================================================================
  it("normalizes Nominatim response, rounds coords to 4 decimals, enforces hardcoded HTTPS host & User-Agent", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_NOMINATIM_PAYLOAD), { status: 200 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await reverseGeocodeGET(makeReverseReq("lat=25.4182499&lng=86.1272601"));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json).toEqual({
      ok: true,
      provider: "nominatim",
      cached: false,
      address: {
        street: "Station Road, Lohia Nagar",
        city: "Begusarai",
        state: "Bihar",
        pincode: "851101",
      },
    });

    // Verify hardcoded HTTPS host, rounded 4-decimal coords, and required User-Agent
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(calledUrl);
    expect(parsed.origin).toBe("https://nominatim.openstreetmap.org");
    expect(parsed.pathname).toBe("/reverse");
    expect(parsed.searchParams.get("lat")).toBe("25.4182");
    expect(parsed.searchParams.get("lon")).toBe("86.1273");
    expect(parsed.searchParams.get("format")).toBe("jsonv2");
    expect((calledInit.headers as Record<string, string>)["User-Agent"]).toBe(NOMINATIM_USER_AGENT);

    // L2 cache stored under exact rounded key
    const { cacheKey } = buildGeocodeCacheKey(25.4182499, 86.1272601);
    expect(cacheKey).toBe("25.4182_86.1273");
    expect(simDb.docs.has(`${GEOCODE_CACHE_COLLECTION}/${cacheKey}`)).toBe(true);
  });

  it("normalizes India Post response, caches in LRU, and prevents SSRF via hardcoded HTTPS host", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_INDIAPOST_PAYLOAD), { status: 200 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const r1 = await pincodeGET(makePincodeReq("code=851101"));
    expect(r1.status).toBe(200);
    const j1 = await r1.json();
    expect(j1).toEqual({
      ok: true,
      found: true,
      cached: false,
      pincode: "851101",
      city: "Begusarai",
      district: "Begusarai",
      state: "Bihar",
      localities: ["Begusarai H.O", "Lohia Nagar", "Mirzapur Banduar"],
    });

    const [calledUrl] = fetchMock.mock.calls[0] as [string];
    const parsed = new URL(calledUrl);
    expect(parsed.origin).toBe("https://api.postalpincode.in");
    expect(parsed.pathname).toBe("/pincode/851101");

    // Second lookup hits LRU cache with 0 additional upstream fetches
    const r2 = await pincodeGET(makePincodeReq("code=851101"));
    expect(r2.status).toBe(200);
    const j2 = await r2.json();
    expect(j2.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("L1 cache hit skips slot acquisition and upstream Nominatim fetch; L2 cache hit also skips slot & fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_NOMINATIM_PAYLOAD), { status: 200 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 1. Cold miss -> acquires slot (txCount = 1), calls Nominatim (1), populates L1 & L2
    const r1 = await reverseGeocodeGET(makeReverseReq("lat=25.41821&lng=86.12721"));
    expect((await r1.json()).cached).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(simDb.txCount).toBe(1);

    // 2. L1 hit (different raw coords rounding to same 4 decimals) -> 0 slot tx, 0 fetch
    const r2 = await reverseGeocodeGET(makeReverseReq("lat=25.41824&lng=86.12724"));
    const j2 = await r2.json();
    expect(j2.ok).toBe(true);
    expect(j2.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(simDb.txCount).toBe(1);

    // 3. Clear L1 (simulate cold Vercel instance) -> L2 Firestore hit -> 0 slot tx, 0 fetch
    clearL1GeocodeCache();
    const r3 = await reverseGeocodeGET(makeReverseReq("lat=25.41822&lng=86.12722"));
    const j3 = await r3.json();
    expect(j3.ok).toBe(true);
    expect(j3.cached).toBe(true);
    expect(j3.address.pincode).toBe("851101");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(simDb.txCount).toBe(1);
  });

  it("returns HTTP 400 for invalid/out-of-range coordinates and invalid pincodes", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect((await reverseGeocodeGET(makeReverseReq("lat=95&lng=86.1"))).status).toBe(400);
    expect((await reverseGeocodeGET(makeReverseReq("lat=25.4&lng=200"))).status).toBe(400);
    expect((await reverseGeocodeGET(makeReverseReq("lat=NaN&lng=86.1"))).status).toBe(400);
    expect((await reverseGeocodeGET(makeReverseReq("lat=25.4"))).status).toBe(400);

    const badPin = await pincodeGET(makePincodeReq("code=000123"));
    expect(badPin.status).toBe(400);
    expect(await badPin.json()).toEqual({ error: "Valid 6-digit Indian pincode is required" });

    expect((await pincodeGET(makePincodeReq("code=851101/../../etc"))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("aborts upstream requests after 4,000 ms timeout and returns graceful manual fallback without logging coords", async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const revPromise = reverseGeocodeGET(makeReverseReq("lat=25.418277&lng=86.127288"));
    await vi.advanceTimersByTimeAsync(GEOCODING_TIMEOUT_MS + 50);
    const revRes = await revPromise;
    expect(revRes.status).toBe(200);
    expect(await revRes.json()).toEqual({
      ok: false,
      fallbackToManual: true,
      code: "PROVIDER_UNAVAILABLE",
      address: null,
    });

    const pinPromise = pincodeGET(makePincodeReq("code=851101"));
    await vi.advanceTimersByTimeAsync(GEOCODING_TIMEOUT_MS + 50);
    const pinRes = await pinPromise;
    expect(pinRes.status).toBe(200);
    expect(await pinRes.json()).toEqual({
      ok: false,
      found: false,
      fallbackToManual: true,
      code: "PROVIDER_UNAVAILABLE",
    });

    // Zero raw or rounded GPS coordinates in any console log/error
    const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(" ");
    expect(allLogs).not.toContain("25.4182");
    expect(allLogs).not.toContain("86.1273");
    expect(allLogs).not.toContain("25.418277");
    expect(allLogs).not.toContain("86.127288");
  });

  it("handles non-200 provider responses gracefully and allows independent zone resolution when India Post fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("Upstream error", { status: 500 })) as unknown as typeof fetch;

    const revRes = await reverseGeocodeGET(makeReverseReq("lat=25.4182&lng=86.1272"));
    expect(revRes.status).toBe(200);
    expect(await revRes.json()).toEqual({
      ok: false,
      fallbackToManual: true,
      code: "PROVIDER_UNAVAILABLE",
      address: null,
    });

    const pinRes = await pincodeGET(makePincodeReq("code=851101"));
    expect(pinRes.status).toBe(200);
    expect(await pinRes.json()).toEqual({
      ok: false,
      found: false,
      fallbackToManual: true,
      code: "PROVIDER_UNAVAILABLE",
    });

    // Independent Batch 2 pincode zone resolution still succeeds without India Post
    const zones: DeliveryZoneRecord[] = [
      {
        zoneId: "z-1",
        merchantId: "m-1",
        name: "Begusarai",
        city: "Begusarai",
        isActive: true,
        priority: 100,
        geoFence: null,
        serviceablePincodes: ["851101"],
        configurationStatus: "CONFIGURED",
        source: "admin",
      },
    ];
    const branches = new Map<string, ResolvableBranchMetadata>([
      [
        "m-1",
        {
          merchantId: "m-1",
          branchName: "Gangaram Begusarai",
          slug: "begusarai",
          city: "Begusarai",
          isOnline: true,
          merchantOnboardingStatus: "LIVE",
          storefrontOnboardingStatus: "LIVE",
        },
      ],
    ]);
    const resolved = resolveBranchFromZones({
      zones,
      branchesByMerchantId: branches,
      input: { pincode: "851101" },
    });
    expect(resolved.serviceable).toBe(true);
    expect(resolved.branch?.merchantId).toBe("m-1");

    // Verify no coordinates leaked to error logs
    const allLogs = errSpy.mock.calls.flat().join(" ");
    expect(allLogs).not.toContain("25.4182");
    expect(allLogs).not.toContain("86.1272");
  });

  it("enforces both IP rate limits and returns HTTP 429 when exceeded", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mockCheckRateLimit.mockResolvedValue({ allowed: false, remaining: 0, resetAt: Date.now() + 60_000 });

    const revRes = await reverseGeocodeGET(makeReverseReq("lat=25.4182&lng=86.1272", "198.51.100.7"));
    expect(revRes.status).toBe(429);
    expect(mockCheckRateLimit).toHaveBeenCalledWith("198.51.100.7", "location:reverse-geocode:ip");

    const pinRes = await pincodeGET(makePincodeReq("code=851101", "198.51.100.7"));
    expect(pinRes.status).toBe(429);
    expect(mockCheckRateLimit).toHaveBeenCalledWith("198.51.100.7", "location:pincode:ip");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed with zero Nominatim fetches when readTime is missing or Firestore transaction fails (no in-memory fallback)", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 1. Missing readTime -> CLOCK_SOURCE_UNAVAILABLE -> LIMITER_UNAVAILABLE, 0 fetches
    simDb.omitReadTime = true;
    const slot1 = await acquireGlobalNominatimSlot(simDb as never);
    expect(slot1).toEqual({ acquired: false, code: "CLOCK_SOURCE_UNAVAILABLE" });

    const r1 = await reverseGeocodeGET(makeReverseReq("lat=25.4182&lng=86.1272"));
    expect(await r1.json()).toEqual({
      ok: false,
      fallbackToManual: true,
      code: "LIMITER_UNAVAILABLE",
      address: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Firestore transaction outage -> LIMITER_UNAVAILABLE, 0 fetches, no in-memory throttle fallback
    simDb.omitReadTime = false;
    simDb.failTransactions = true;
    const slot2 = await acquireGlobalNominatimSlot(simDb as never);
    expect(slot2).toEqual({ acquired: false, code: "LIMITER_UNAVAILABLE" });

    const r2 = await reverseGeocodeGET(makeReverseReq("lat=25.5182&lng=86.2272"));
    expect(await r2.json()).toEqual({
      ok: false,
      fallbackToManual: true,
      code: "LIMITER_UNAVAILABLE",
      address: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // =========================================================================
  // B. CRITICAL CLOCK-SKEW & CROSS-INSTANCE CONCURRENCY TESTS
  // =========================================================================
  describe("Clock-Skew-Safe Firestore TrueTime Global Admission (±15s skewed Vercel instances)", () => {
    it("ignores ±15s application Date.now() skew and admits strictly 1 concurrent caller per 1,500 ms of Firestore server time", async () => {
      const T = 1_766_571_000_000;
      simDb.reset(T);

      const dateNowSpy = vi.spyOn(Date, "now");
      // Instance A lags by 15s (T - 15_000); Instance B leads by 15s (T + 15_000)
      let callToggle = 0;
      dateNowSpy.mockImplementation(() => {
        callToggle += 1;
        return callToggle % 2 === 1 ? T - 15_000 : T + 15_000;
      });

      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(SAMPLE_NOMINATIM_PAYLOAD), { status: 200 })
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      // Concurrent Promise.all from skewed instances with distinct coords (both cache misses)
      const [resA, resB] = await Promise.all([
        reverseGeocodeGET(makeReverseReq("lat=25.1000&lng=86.1000", "10.0.0.1")),
        reverseGeocodeGET(makeReverseReq("lat=25.2000&lng=86.2000", "10.0.0.2")),
      ]);
      const [jA, jB] = await Promise.all([resA.json(), resB.json()]);

      const succeeded = [jA, jB].filter((j) => j.ok === true);
      const throttled = [jA, jB].filter((j) => j.ok === false && j.code === "RATE_LIMITED");
      expect(succeeded).toHaveLength(1);
      expect(throttled).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Advance Firestore server clock by 1,499 ms (< 1,500 ms) while Instance B's Date.now() is T + 15,000 ms
      simDb.advanceServerTime(NOMINATIM_MIN_INTERVAL_MS - 1);
      dateNowSpy.mockReturnValue(T + 15_000);
      const stillBlocked = await acquireGlobalNominatimSlot(simDb as never);
      expect(stillBlocked.acquired).toBe(false);
      if (!stillBlocked.acquired) {
        expect(stillBlocked.code).toBe("GLOBAL_THROTTLED");
        expect(stillBlocked.retryAfterMs).toBe(1);
      }

      // Advance Firestore server clock by +1 ms (total 1,500 ms) while Instance A's Date.now() is T - 15,000 ms
      simDb.advanceServerTime(1);
      dateNowSpy.mockReturnValue(T - 15_000);
      const admitted = await acquireGlobalNominatimSlot(simDb as never);
      expect(admitted).toEqual({
        acquired: true,
        serverNowMs: T + NOMINATIM_MIN_INTERVAL_MS,
      });
    });
  });

  // =========================================================================
  // C. CRITICAL FRESH POST-RESPONSE 60-SECOND BACKOFF TESTS (429 & 503)
  // =========================================================================
  describe("Fresh Post-Response 60-Second Shared Backoff (HTTP 429 & 503)", () => {
    for (const statusCode of [429, 503] as const) {
      it(`HTTP ${statusCode} slow upstream response (T + 3,500ms) sets backoffUntil = T + 63,500ms from fresh server readTime`, async () => {
        const T = 1_766_571_000_000;
        simDb.reset(T);
        vi.spyOn(console, "error").mockImplementation(() => {});

        // Skew application Date.now() wildly (+120s ahead) to prove Date.now() is never used
        const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(T + 120_000);

        globalThis.fetch = vi.fn().mockImplementation(async () => {
          // Simulate slow upstream response arriving 3,500 ms after admission
          simDb.advanceServerTime(3_500);
          return new Response("Rate limited / unavailable", { status: statusCode });
        }) as unknown as typeof fetch;

        const res = await reverseGeocodeGET(makeReverseReq("lat=25.4000&lng=86.4000"));
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.ok).toBe(false);
        expect(json.fallbackToManual).toBe(true);
        expect(json.code).toBe("PROVIDER_UNAVAILABLE");

        // Verify exact backoffUntil in Firestore slot document: T + 3,500 + 60,000 = T + 63,500 (NOT T + 60,000!)
        const slotDoc = simDb.docs.get(
          `${NOMINATIM_GLOBAL_SLOT_COLLECTION}/${NOMINATIM_GLOBAL_SLOT_DOC_ID}`
        );
        expect(slotDoc).toBeDefined();
        expect((slotDoc!.backoffUntil as SimTimestamp).toMillis()).toBe(
          T + 3_500 + NOMINATIM_BACKOFF_MS
        );
        // Preserves lastAcquiredAt (T) and minIntervalMs (1500)
        expect((slotDoc!.lastAcquiredAt as SimTimestamp).toMillis()).toBe(T);
        expect(slotDoc!.minIntervalMs).toBe(NOMINATIM_MIN_INTERVAL_MS);

        // At T + 60,500 ms (past admission+60s, but STILL inside response+60s), skewed Instance B CANNOT bypass
        simDb.serverNowMs = T + 60_500;
        dateNowSpy.mockReturnValue(T + 500_000);
        const blocked = await acquireGlobalNominatimSlot(simDb as never);
        expect(blocked).toEqual({
          acquired: false,
          code: "UPSTREAM_BACKOFF",
          retryAfterMs: 3_000,
        });

        // L2 cache hit STILL succeeds during active 60s backoff without touching slot or Nominatim
        const { cacheKey } = buildGeocodeCacheKey(25.9, 86.9);
        simDb.docs.set(`${GEOCODE_CACHE_COLLECTION}/${cacheKey}`, {
          address: { street: "Cached St", city: "Patna", state: "Bihar", pincode: "800001" },
          expiresAt: makeSimTs(T + 86_400_000),
        });
        const cachedRes = await reverseGeocodeGET(makeReverseReq("lat=25.9&lng=86.9"));
        const cachedJson = await cachedRes.json();
        expect(cachedJson.ok).toBe(true);
        expect(cachedJson.cached).toBe(true);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);

        // Once server time reaches T + 63,500 ms, admission opens again
        simDb.serverNowMs = T + 63_500;
        const reopened = await acquireGlobalNominatimSlot(simDb as never);
        expect(reopened.acquired).toBe(true);
      });
    }

    it("concurrent backoff writes never shorten an existing active backoff", async () => {
      const T = 1_766_571_000_000;
      simDb.reset(T);

      // Existing longer backoff at T + 70,000
      simDb.docs.set(`${NOMINATIM_GLOBAL_SLOT_COLLECTION}/${NOMINATIM_GLOBAL_SLOT_DOC_ID}`, {
        lastAcquiredAt: makeSimTs(T),
        backoffUntil: makeSimTs(T + 70_000),
        minIntervalMs: NOMINATIM_MIN_INTERVAL_MS,
      });

      // Earlier response handled at T + 2,000 -> T + 62,000 must NOT shorten T + 70,000
      simDb.serverNowMs = T + 2_000;
      const out = await recordGlobalNominatimBackoff(simDb as never);
      expect(out).toEqual({
        recorded: true,
        backoffUntilMs: T + 70_000,
        responseServerNowMs: T + 2_000,
      });
    });

    it("handles backoff persistence failure honestly: fails closed while down, follows documented transient-recovery behavior, and does not falsely cancel in-flight requests", async () => {
      const T = 1_766_571_000_000;
      simDb.reset(T);
      vi.spyOn(console, "error").mockImplementation(() => {});

      // 1. Backoff write fails while Firestore goes down
      simDb.failNextBackoffWrite = true;
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("429", { status: 429 })) as unknown as typeof fetch;

      const r1 = await reverseGeocodeGET(makeReverseReq("lat=25.5555&lng=86.5555"));
      expect(await r1.json()).toEqual({
        ok: false,
        fallbackToManual: true,
        code: "LIMITER_UNAVAILABLE",
        address: null,
      });

      // While Firestore remains down, all further admissions fail closed with 0 upstream calls
      simDb.failTransactions = true;
      const rWhileDown = await reverseGeocodeGET(makeReverseReq("lat=25.6666&lng=86.6666"));
      expect(await rWhileDown.json()).toEqual({
        ok: false,
        fallbackToManual: true,
        code: "LIMITER_UNAVAILABLE",
        address: null,
      });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);

      // Documented transient-recovery limitation: after Firestore recovers and 1,500ms passes,
      // no local timer exists; next request is gated by 1,500ms TrueTime spacing and persists 60s backoff on 429
      simDb.failTransactions = false;
      simDb.advanceServerTime(NOMINATIM_MIN_INTERVAL_MS);
      const rAfterRecovery = await reverseGeocodeGET(makeReverseReq("lat=25.7777&lng=86.7777"));
      expect((await rAfterRecovery.json()).code).toBe("PROVIDER_UNAVAILABLE");
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);

      // Now the 60s shared backoff IS persisted and blocks subsequent admissions
      const blockedNow = await acquireGlobalNominatimSlot(simDb as never);
      expect(blockedNow.acquired).toBe(false);
      if (!blockedNow.acquired) {
        expect(blockedNow.code).toBe("UPSTREAM_BACKOFF");
      }

      // 2. In-flight honesty: a request already admitted before a backoff commits completes normally (not falsely cancelled)
      simDb.reset(T + 200_000);
      let resolveInFlight!: (res: Response) => void;
      const inFlightFetch = vi.fn().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveInFlight = resolve;
          })
      );
      globalThis.fetch = inFlightFetch as unknown as typeof fetch;

      const inFlightPromise = reverseGeocodeGET(makeReverseReq("lat=25.8888&lng=86.8888"));
      // Wait for admission + fetch start
      await vi.waitFor(() => expect(inFlightFetch).toHaveBeenCalledTimes(1));

      // Another instance records a shared backoff while first request is already in flight
      simDb.advanceServerTime(500);
      const backoffCommitted = await recordGlobalNominatimBackoff(simDb as never);
      expect(backoffCommitted.recorded).toBe(true);

      // Subsequent admission is blocked immediately
      const subsequent = await acquireGlobalNominatimSlot(simDb as never);
      expect(subsequent.acquired).toBe(false);
      if (!subsequent.acquired) {
        expect(subsequent.code).toBe("UPSTREAM_BACKOFF");
      }

      // Already-admitted in-flight request still resolves normally (not falsely cancelled)
      resolveInFlight(new Response(JSON.stringify(SAMPLE_NOMINATIM_PAYLOAD), { status: 200 }));
      const inFlightRes = await inFlightPromise;
      const inFlightJson = await inFlightRes.json();
      expect(inFlightJson.ok).toBe(true);
      expect(inFlightJson.address.pincode).toBe("851101");
    });
  });
});
