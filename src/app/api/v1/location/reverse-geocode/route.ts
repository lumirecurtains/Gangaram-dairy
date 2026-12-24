// ============================================================
// GET /api/v1/location/reverse-geocode?lat=&lng=
// Step 2 — Batch 3: ₹0 OpenStreetMap Nominatim Proxy
//
// Request flow:
//   1. Validate lat/lng -> 400 on invalid
//   2. Round to 4 decimals (~11m)
//   3. L1 warm-instance cache hit -> bypass slot & fetch
//   4. L2 shared Firestore cache hit (readTime vs expiresAt) -> bypass slot & fetch
//   5. Per-IP rate limit (location:reverse-geocode:ip, 30 req / 60m) -> 429
//   6. Firestore TrueTime global admission slot (1,500 ms spacing, fail closed)
//   7. Hardcoded HTTPS Nominatim fetch with 4,000 ms AbortController timeout
//   8. 429/503 -> fresh post-response server-time 60s shared backoff
//   9. Normalize Indian address (+ optional India Post city enrich if city empty)
//  10. Persist L1/L2 cache and return public-safe response
//
// Privacy: NEVER logs raw or rounded GPS coordinates.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { checkRateLimit } from "@/lib/security/rateLimiter";
import { isValidCoordinatePair } from "@/lib/location/zoneResolver";
import {
  acquireGlobalNominatimSlot,
  buildGeocodeCacheKey,
  GEOCODING_TIMEOUT_MS,
  getL1GeocodeCache,
  lookupIndiaPostPincodeServer,
  NOMINATIM_BACKOFF_MS,
  NOMINATIM_REVERSE_URL,
  NOMINATIM_USER_AGENT,
  normalizeNominatimAddress,
  readL2GeocodeCache,
  recordGlobalNominatimBackoff,
  setL1GeocodeCache,
  writeL2GeocodeCache,
} from "@/lib/location/geocodingHelpers";

export const dynamic = "force-dynamic";

function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 128);
  return "unknown";
}

function parseFiniteCoord(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export async function GET(request: NextRequest) {
  // 1. Validate coordinates strictly
  const { searchParams } = new URL(request.url);
  const lat = parseFiniteCoord(searchParams.get("lat"));
  const lng = parseFiniteCoord(searchParams.get("lng"));

  if (lat === null || lng === null || !isValidCoordinatePair(lat, lng)) {
    return NextResponse.json(
      {
        error: "Valid latitude (-90..90) and longitude (-180..180) are required",
        code: "INVALID_COORDINATES",
      },
      { status: 400 }
    );
  }

  // 2. Round to 4 decimals before cache lookup, upstream request, or response
  const { lat4, lng4, cacheKey } = buildGeocodeCacheKey(lat, lng);

  // 3. L1 warm-instance cache hit (zero slot writes, zero Nominatim calls)
  const l1Hit = getL1GeocodeCache(cacheKey);
  if (l1Hit) {
    return NextResponse.json({
      ok: true,
      provider: "nominatim",
      cached: true,
      address: l1Hit,
    });
  }

  getAdminApp();
  const db = getFirestore();

  // 4. Shared L2 Firestore cache hit (zero slot writes, zero Nominatim calls)
  const l2Hit = await readL2GeocodeCache(db, cacheKey);
  if (l2Hit) {
    setL1GeocodeCache(cacheKey, l2Hit);
    return NextResponse.json({
      ok: true,
      provider: "nominatim",
      cached: true,
      address: l2Hit,
    });
  }

  // 5. Per-IP rate limit on cache miss
  const ip = extractClientIp(request);
  const rl = await checkRateLimit(ip, "location:reverse-geocode:ip");
  if (!rl.allowed) {
    return NextResponse.json(
      {
        ok: false,
        fallbackToManual: true,
        code: "RATE_LIMITED",
        address: null,
      },
      { status: 429 }
    );
  }

  // 6. Firestore TrueTime clock-skew-safe global admission slot (fail closed)
  const slot = await acquireGlobalNominatimSlot(db);
  if (!slot.acquired) {
    const publicCode =
      slot.code === "GLOBAL_THROTTLED" || slot.code === "UPSTREAM_BACKOFF"
        ? "RATE_LIMITED"
        : "LIMITER_UNAVAILABLE";

    return NextResponse.json({
      ok: false,
      fallbackToManual: true,
      code: publicCode,
      ...(slot.retryAfterMs !== undefined ? { retryAfterMs: slot.retryAfterMs } : {}),
      address: null,
    });
  }

  // 7. Hardcoded HTTPS Nominatim request with 4,000 ms timeout (SSRF-safe)
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GEOCODING_TIMEOUT_MS);

  try {
    const upstreamUrl = new URL(NOMINATIM_REVERSE_URL);
    upstreamUrl.searchParams.set("format", "jsonv2");
    upstreamUrl.searchParams.set("lat", lat4.toFixed(4));
    upstreamUrl.searchParams.set("lon", lng4.toFixed(4));
    upstreamUrl.searchParams.set("addressdetails", "1");
    upstreamUrl.searchParams.set("zoom", "18");
    upstreamUrl.searchParams.set("accept-language", "en");

    const upstreamResponse = await fetch(upstreamUrl.toString(), {
      method: "GET",
      headers: {
        "User-Agent": NOMINATIM_USER_AGENT,
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    // 8. Upstream 429/503 -> fresh post-response Firestore TrueTime 60s backoff
    if (upstreamResponse.status === 429 || upstreamResponse.status === 503) {
      console.error(`Nominatim upstream status: ${upstreamResponse.status}`);
      const backoff = await recordGlobalNominatimBackoff(db);
      if (!backoff.recorded) {
        return NextResponse.json({
          ok: false,
          fallbackToManual: true,
          code: "LIMITER_UNAVAILABLE",
          address: null,
        });
      }
      return NextResponse.json({
        ok: false,
        fallbackToManual: true,
        code: "PROVIDER_UNAVAILABLE",
        retryAfterMs: NOMINATIM_BACKOFF_MS,
        address: null,
      });
    }

    if (!upstreamResponse.ok) {
      console.error(`Nominatim upstream status: ${upstreamResponse.status}`);
      return NextResponse.json({
        ok: false,
        fallbackToManual: true,
        code: "PROVIDER_UNAVAILABLE",
        address: null,
      });
    }

    const rawData = (await upstreamResponse.json()) as unknown;
    const normalized = normalizeNominatimAddress(rawData);
    if (!normalized) {
      return NextResponse.json({
        ok: false,
        fallbackToManual: true,
        code: "PROVIDER_UNAVAILABLE",
        address: null,
      });
    }

    // Optional city enrichment via India Post helper when Nominatim returned pincode but no city
    if (!normalized.city && normalized.pincode) {
      const enriched = await lookupIndiaPostPincodeServer(normalized.pincode);
      if (enriched.ok && enriched.result.found && enriched.result.city) {
        normalized.city = enriched.result.city;
        if (!normalized.state && enriched.result.state) {
          normalized.state = enriched.result.state;
        }
      }
    }

    // 9. Persist into L1 & L2 caches
    setL1GeocodeCache(cacheKey, normalized);
    await writeL2GeocodeCache(db, cacheKey, normalized, slot.serverNowMs);

    return NextResponse.json({
      ok: true,
      provider: "nominatim",
      cached: false,
      address: normalized,
    });
  } catch (err: unknown) {
    // Privacy guard: NEVER log coordinates or URL query string
    const errName = err instanceof Error ? err.name : "Error";
    console.error(`Nominatim reverse-geocode failed: ${errName}`);
    return NextResponse.json({
      ok: false,
      fallbackToManual: true,
      code: "PROVIDER_UNAVAILABLE",
      address: null,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}
