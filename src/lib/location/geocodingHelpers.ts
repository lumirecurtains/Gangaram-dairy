// ============================================================
// ₹0 GEOCODING HELPERS, CACHING & FIRESTORE TRUETIME COORDINATION
// Step 2 — Batch 3: Nominatim Reverse-Geocode & India Post Pincode
//
// IMPORTANT ARCHITECTURE LIMITATION (Canonical Design Section 6.1):
// Firestore TrueTime coordination guarantees global ADMISSION spacing
// (<= 1 admission per 1,500 ms of Firestore server time across instances)
// using snap.readTime + FieldValue.serverTimestamp() — never Date.now().
// Independent Vercel serverless instances still use separate outbound
// DNS/TLS/WAN paths, so network jitter can compress actual upstream
// arrival intervals at Nominatim. This ₹0 design is best-effort risk
// reduction, NOT a hard upstream arrival-spacing guarantee.
// ============================================================

import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import { INDIAN_PINCODE_REGEX, normalizeIndianPincode } from "./zoneResolver";

export const NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse";
export const NOMINATIM_USER_AGENT =
  "GangaramDairyApp/1.0 (https://gangaram.in; support@gangaram.in)";
export const INDIA_POST_PINCODE_BASE_URL = "https://api.postalpincode.in/pincode";

export const GEOCODING_TIMEOUT_MS = 4_000;

export const NOMINATIM_GLOBAL_SLOT_COLLECTION = "rateLimitCounters";
export const NOMINATIM_GLOBAL_SLOT_DOC_ID = "nominatim_global_slot";
export const NOMINATIM_MIN_INTERVAL_MS = 1_500;
export const NOMINATIM_BACKOFF_MS = 60_000;

export const GEOCODE_CACHE_COLLECTION = "locationGeocodeCache";
export const GEOCODE_L2_TTL_MS = 24 * 60 * 60 * 1_000; // 24 hours
export const GEOCODE_L1_MAX_ENTRIES = 500;

export const PINCODE_CACHE_MAX_ENTRIES = 1_000;
export const PINCODE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1_000; // 7 days

export interface NormalizedGeocodeAddress {
  street: string;
  city: string;
  state: string;
  pincode: string;
}

export interface NormalizedPincodeResult {
  found: boolean;
  pincode: string;
  city: string;
  district: string;
  state: string;
  localities: string[];
}

export type NominatimSlotOutcome =
  | { acquired: true; serverNowMs: number }
  | {
      acquired: false;
      code:
        | "GLOBAL_THROTTLED"
        | "UPSTREAM_BACKOFF"
        | "CLOCK_SOURCE_UNAVAILABLE"
        | "LIMITER_UNAVAILABLE";
      retryAfterMs?: number;
    };

export type NominatimBackoffOutcome =
  | { recorded: true; backoffUntilMs: number; responseServerNowMs: number }
  | {
      recorded: false;
      code: "CLOCK_SOURCE_UNAVAILABLE" | "LIMITER_UNAVAILABLE";
    };

// ============================================================
// COORDINATE ROUNDING & DETERMINISTIC CACHE KEYS
// ============================================================

export function roundCoordinate4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function buildGeocodeCacheKey(
  lat: number,
  lng: number
): { lat4: number; lng4: number; cacheKey: string } {
  const lat4 = roundCoordinate4(lat);
  const lng4 = roundCoordinate4(lng);
  return {
    lat4,
    lng4,
    cacheKey: `${lat4.toFixed(4)}_${lng4.toFixed(4)}`,
  };
}

// ============================================================
// ADDRESS NORMALIZATION (PURE)
// ============================================================

function firstNonEmptyString(values: ReadonlyArray<unknown>): string {
  for (const v of values) {
    if (typeof v === "string") {
      const trimmed = v.replace(/\s+/g, " ").trim();
      if (trimmed) return trimmed;
    }
  }
  return "";
}

export function normalizeNominatimAddress(
  rawPayload: unknown
): NormalizedGeocodeAddress | null {
  if (!rawPayload || typeof rawPayload !== "object") return null;
  const payload = rawPayload as Record<string, unknown>;
  const addr = payload.address;
  if (!addr || typeof addr !== "object" || Array.isArray(addr)) return null;
  const a = addr as Record<string, unknown>;

  const rawPostcode = typeof a.postcode === "string" || typeof a.postcode === "number"
    ? String(a.postcode)
    : "";
  const pinMatch = rawPostcode.match(/\b([1-9]\d{5})\b/);
  const pincode = pinMatch ? pinMatch[1] : "";

  const city = firstNonEmptyString([
    a.city,
    a.town,
    a.village,
    a.city_district,
    a.state_district,
    a.county,
  ]);

  const roadPart = firstNonEmptyString([
    a.road,
    a.pedestrian,
    a.house_number,
    a.building,
    a.amenity,
  ]);
  const areaPart = firstNonEmptyString([
    a.neighbourhood,
    a.suburb,
    a.residential,
    a.quarter,
    a.hamlet,
  ]);

  const streetParts: string[] = [];
  for (const part of [roadPart, areaPart]) {
    if (!part) continue;
    const dup = streetParts.some((existing) => existing.toLowerCase() === part.toLowerCase());
    if (!dup) streetParts.push(part);
  }
  if (streetParts.length === 0) {
    const localityFallback = firstNonEmptyString([
      a.village,
      a.town,
      a.city_district,
      city,
    ]);
    if (localityFallback) {
      streetParts.push(localityFallback);
    }
  }
  const street = streetParts.join(", ");

  const state = firstNonEmptyString([a.state]);

  return { street, city, state, pincode };
}

export function normalizeIndiaPostResponse(
  pincode: string,
  rawPayload: unknown
): NormalizedPincodeResult {
  const empty: NormalizedPincodeResult = {
    found: false,
    pincode,
    city: "",
    district: "",
    state: "",
    localities: [],
  };

  if (!Array.isArray(rawPayload) || rawPayload.length === 0) {
    return empty;
  }

  const first = rawPayload[0] as Record<string, unknown> | null | undefined;
  if (!first || first.Status !== "Success" || !Array.isArray(first.PostOffice)) {
    return empty;
  }

  const offices = first.PostOffice.filter(
    (po): po is Record<string, unknown> => Boolean(po && typeof po === "object")
  );
  if (offices.length === 0) {
    return empty;
  }

  const district = firstNonEmptyString(offices.map((o) => o.District));
  const state = firstNonEmptyString(offices.map((o) => o.State));
  const city =
    district ||
    firstNonEmptyString(offices.map((o) => o.Block)) ||
    firstNonEmptyString(offices.map((o) => o.Division)) ||
    firstNonEmptyString(offices.map((o) => o.Name));

  const seen = new Set<string>();
  const localities: string[] = [];
  for (const o of offices) {
    const name = firstNonEmptyString([o.Name]);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    localities.push(name);
    if (localities.length >= 20) break;
  }

  return {
    found: true,
    pincode,
    city,
    district,
    state,
    localities,
  };
}

// ============================================================
// L1 WARM-INSTANCE GEOCODE CACHE (READ CACHE ONLY — NOT A THROTTLE)
// ============================================================

interface L1GeocodeEntry {
  address: NormalizedGeocodeAddress;
  expiresAtMs: number;
}

const l1GeocodeCache = new Map<string, L1GeocodeEntry>();

export function getL1GeocodeCache(
  cacheKey: string,
  nowMs: number = Date.now()
): NormalizedGeocodeAddress | null {
  const entry = l1GeocodeCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    l1GeocodeCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU order
  l1GeocodeCache.delete(cacheKey);
  l1GeocodeCache.set(cacheKey, entry);
  return { ...entry.address };
}

export function setL1GeocodeCache(
  cacheKey: string,
  address: NormalizedGeocodeAddress,
  nowMs: number = Date.now()
): void {
  if (l1GeocodeCache.has(cacheKey)) {
    l1GeocodeCache.delete(cacheKey);
  } else if (l1GeocodeCache.size >= GEOCODE_L1_MAX_ENTRIES) {
    const oldestKey = l1GeocodeCache.keys().next().value;
    if (oldestKey !== undefined) {
      l1GeocodeCache.delete(oldestKey);
    }
  }
  l1GeocodeCache.set(cacheKey, {
    address: { ...address },
    expiresAtMs: nowMs + GEOCODE_L2_TTL_MS,
  });
}

export function clearL1GeocodeCache(): void {
  l1GeocodeCache.clear();
}

// ============================================================
// L2 SHARED FIRESTORE GEOCODE CACHE (24h TTL, SERVER readTime CHECK)
// ============================================================

export function extractFirestoreReadTimeMs(snap: unknown): number | null {
  if (!snap || typeof snap !== "object") return null;
  const readTime = (snap as { readTime?: unknown }).readTime;
  return extractTimestampMs(readTime);
}

export function extractTimestampMs(ts: unknown): number | null {
  if (!ts || typeof ts !== "object") return null;
  const maybe = ts as { toMillis?: unknown };
  if (typeof maybe.toMillis !== "function") return null;
  const ms = maybe.toMillis();
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  return ms;
}

export async function readL2GeocodeCache(
  db: Firestore,
  cacheKey: string
): Promise<NormalizedGeocodeAddress | null> {
  try {
    const snap = await db.collection(GEOCODE_CACHE_COLLECTION).doc(cacheKey).get();
    if (!snap.exists) return null;
    const serverNowMs = extractFirestoreReadTimeMs(snap);
    if (serverNowMs === null) return null;

    const data = (snap.data() ?? {}) as Record<string, unknown>;
    const expiresAtMs = extractTimestampMs(data.expiresAt);
    if (expiresAtMs === null || expiresAtMs <= serverNowMs) {
      return null;
    }

    const addr = data.address;
    if (!addr || typeof addr !== "object" || Array.isArray(addr)) return null;
    const record = addr as Record<string, unknown>;
    return {
      street: typeof record.street === "string" ? record.street : "",
      city: typeof record.city === "string" ? record.city : "",
      state: typeof record.state === "string" ? record.state : "",
      pincode: typeof record.pincode === "string" ? record.pincode : "",
    };
  } catch {
    return null;
  }
}

export async function writeL2GeocodeCache(
  db: Firestore,
  cacheKey: string,
  address: NormalizedGeocodeAddress,
  serverNowMs: number
): Promise<void> {
  try {
    await db
      .collection(GEOCODE_CACHE_COLLECTION)
      .doc(cacheKey)
      .set({
        address: {
          street: address.street,
          city: address.city,
          state: address.state,
          pincode: address.pincode,
        },
        expiresAt: Timestamp.fromMillis(serverNowMs + GEOCODE_L2_TTL_MS),
        updatedAt: FieldValue.serverTimestamp(),
      });
  } catch {
    // Non-fatal: cache write errors must never fail a successful response or log coordinates
  }
}

// ============================================================
// INDIA POST PINCODE LRU CACHE (MAX 1,000 ENTRIES, 7-DAY TTL)
// ============================================================

interface PincodeCacheEntry {
  result: NormalizedPincodeResult;
  expiresAtMs: number;
}

const pincodeLruCache = new Map<string, PincodeCacheEntry>();

export function getPincodeCache(
  pincode: string,
  nowMs: number = Date.now()
): NormalizedPincodeResult | null {
  const entry = pincodeLruCache.get(pincode);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    pincodeLruCache.delete(pincode);
    return null;
  }
  // LRU refresh
  pincodeLruCache.delete(pincode);
  pincodeLruCache.set(pincode, entry);
  return {
    ...entry.result,
    localities: [...entry.result.localities],
  };
}

export function setPincodeCache(
  pincode: string,
  result: NormalizedPincodeResult,
  nowMs: number = Date.now()
): void {
  if (pincodeLruCache.has(pincode)) {
    pincodeLruCache.delete(pincode);
  } else if (pincodeLruCache.size >= PINCODE_CACHE_MAX_ENTRIES) {
    const oldestKey = pincodeLruCache.keys().next().value;
    if (oldestKey !== undefined) {
      pincodeLruCache.delete(oldestKey);
    }
  }
  pincodeLruCache.set(pincode, {
    result: {
      ...result,
      localities: [...result.localities],
    },
    expiresAtMs: nowMs + PINCODE_CACHE_TTL_MS,
  });
}

export function clearPincodeCache(): void {
  pincodeLruCache.clear();
}

export function getPincodeCacheSize(): number {
  return pincodeLruCache.size;
}

export async function lookupIndiaPostPincodeServer(
  rawCode: string,
  fetchImpl: typeof fetch = fetch
): Promise<
  | { ok: true; cached: boolean; result: NormalizedPincodeResult }
  | { ok: false; code: "INVALID_PINCODE" | "PROVIDER_UNAVAILABLE" }
> {
  const code = normalizeIndianPincode(rawCode);
  if (!code || !INDIAN_PINCODE_REGEX.test(code)) {
    return { ok: false, code: "INVALID_PINCODE" };
  }

  const cached = getPincodeCache(code);
  if (cached) {
    return { ok: true, cached: true, result: cached };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GEOCODING_TIMEOUT_MS);

  try {
    // Hardcoded HTTPS upstream host + safely encoded pincode (SSRF-safe)
    const url = `${INDIA_POST_PINCODE_BASE_URL}/${encodeURIComponent(code)}`;
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      console.error(`India Post lookup non-200 status: ${response.status}`);
      return { ok: false, code: "PROVIDER_UNAVAILABLE" };
    }

    const payload = (await response.json()) as unknown;
    const normalized = normalizeIndiaPostResponse(code, payload);
    setPincodeCache(code, normalized);
    return { ok: true, cached: false, result: normalized };
  } catch (err: unknown) {
    const errName = err instanceof Error ? err.name : "Error";
    console.error(`India Post lookup failed: ${errName}`);
    return { ok: false, code: "PROVIDER_UNAVAILABLE" };
  } finally {
    clearTimeout(timeoutId);
  }
}

// ============================================================
// FIRESTORE TRUETIME CLOCK-SKEW-SAFE GLOBAL NOMINATIM COORDINATION
// ============================================================

/**
 * Atomically acquires the global Nominatim admission slot on
 * `rateLimitCounters/nominatim_global_slot` using ONLY Firestore server time
 * (`snap.readTime` + `FieldValue.serverTimestamp()`).
 *
 * - NEVER reads or writes application `Date.now()`.
 * - NEVER falls back to an instance-local in-memory throttle.
 * - Fails closed on missing/invalid `readTime` (`CLOCK_SOURCE_UNAVAILABLE`)
 *   or Firestore transaction errors (`LIMITER_UNAVAILABLE`).
 */
export async function acquireGlobalNominatimSlot(
  db: Firestore
): Promise<NominatimSlotOutcome> {
  const slotRef = db
    .collection(NOMINATIM_GLOBAL_SLOT_COLLECTION)
    .doc(NOMINATIM_GLOBAL_SLOT_DOC_ID);

  try {
    return await db.runTransaction<NominatimSlotOutcome>(async (tx) => {
      const snap = await tx.get(slotRef);
      const serverNowMs = extractFirestoreReadTimeMs(snap);
      if (serverNowMs === null) {
        return { acquired: false, code: "CLOCK_SOURCE_UNAVAILABLE" };
      }

      if (snap.exists) {
        const data = (snap.data() ?? {}) as Record<string, unknown>;

        const backoffUntilMs = extractTimestampMs(data.backoffUntil);
        if (backoffUntilMs !== null && backoffUntilMs > serverNowMs) {
          return {
            acquired: false,
            code: "UPSTREAM_BACKOFF",
            retryAfterMs: backoffUntilMs - serverNowMs,
          };
        }

        const lastAcquiredAtMs = extractTimestampMs(data.lastAcquiredAt);
        if (
          lastAcquiredAtMs !== null &&
          serverNowMs - lastAcquiredAtMs < NOMINATIM_MIN_INTERVAL_MS
        ) {
          return {
            acquired: false,
            code: "GLOBAL_THROTTLED",
            retryAfterMs: NOMINATIM_MIN_INTERVAL_MS - (serverNowMs - lastAcquiredAtMs),
          };
        }
      }

      tx.set(slotRef, {
        lastAcquiredAt: FieldValue.serverTimestamp(),
        backoffUntil: null,
        minIntervalMs: NOMINATIM_MIN_INTERVAL_MS,
        updatedAt: FieldValue.serverTimestamp(),
      });

      return { acquired: true, serverNowMs };
    });
  } catch {
    // Fail closed — ZERO instance-local throttle fallback
    return { acquired: false, code: "LIMITER_UNAVAILABLE" };
  }
}

/**
 * Records a shared 60-second Nominatim circuit backoff after HTTP 429 or 503
 * in a FRESH Firestore transaction, anchored strictly to post-response
 * `responseSnap.readTime` (never admission time and never application `Date.now()`).
 *
 * - Monotonic: concurrent backoff writes never shorten an active backoff.
 * - Preserves `lastAcquiredAt` and `minIntervalMs` via `{ merge: true }`.
 * - In-flight requests already admitted cannot be recalled; blocks future admissions.
 * - Fail-closed without local timers: if persistence fails while Firestore stays down,
 *   subsequent `acquireGlobalNominatimSlot` calls fail closed. (Explicit ₹0 limitation:
 *   if Firestore recovers transiently after a failed backoff write, a durable 60s backoff
 *   is not guaranteed until a subsequent 429/503 is persisted; 1,500ms admission still applies.)
 */
export async function recordGlobalNominatimBackoff(
  db: Firestore
): Promise<NominatimBackoffOutcome> {
  const slotRef = db
    .collection(NOMINATIM_GLOBAL_SLOT_COLLECTION)
    .doc(NOMINATIM_GLOBAL_SLOT_DOC_ID);

  try {
    return await db.runTransaction<NominatimBackoffOutcome>(async (tx) => {
      const responseSnap = await tx.get(slotRef);
      const responseServerNowMs = extractFirestoreReadTimeMs(responseSnap);
      if (responseServerNowMs === null) {
        return { recorded: false, code: "CLOCK_SOURCE_UNAVAILABLE" };
      }

      const existingData = responseSnap.exists
        ? ((responseSnap.data() ?? {}) as Record<string, unknown>)
        : {};
      const existingBackoffUntilMs = extractTimestampMs(existingData.backoffUntil) ?? 0;

      const nextBackoffUntilMs = Math.max(
        existingBackoffUntilMs,
        responseServerNowMs + NOMINATIM_BACKOFF_MS
      );

      tx.set(
        slotRef,
        {
          backoffUntil: Timestamp.fromMillis(nextBackoffUntilMs),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      return {
        recorded: true,
        backoffUntilMs: nextBackoffUntilMs,
        responseServerNowMs,
      };
    });
  } catch {
    return { recorded: false, code: "LIMITER_UNAVAILABLE" };
  }
}
