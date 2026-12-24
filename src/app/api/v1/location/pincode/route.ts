// ============================================================
// GET /api/v1/location/pincode?code=851101
// Step 2 — Batch 3: ₹0 India Post Postal Pincode Proxy
//
// - Validates strict 6-digit Indian pincode (/^[1-9]\d{5}$/) -> 400
// - Enforces per-IP rate limit (location:pincode:ip, 60 req / 60m) -> 429
// - In-memory LRU cache (max 1,000 entries, 7-day TTL)
// - Hardcoded HTTPS India Post host + 4,000 ms AbortController timeout
// - Graceful manual fallback on provider failure/timeout
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/security/rateLimiter";
import { INDIAN_PINCODE_REGEX, normalizeIndianPincode } from "@/lib/location/zoneResolver";
import { lookupIndiaPostPincodeServer } from "@/lib/location/geocodingHelpers";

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

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const rawCode = searchParams.get("code");
  const code = normalizeIndianPincode(rawCode);

  if (!code || !INDIAN_PINCODE_REGEX.test(code)) {
    return NextResponse.json(
      { error: "Valid 6-digit Indian pincode is required" },
      { status: 400 }
    );
  }

  const ip = extractClientIp(request);
  const rl = await checkRateLimit(ip, "location:pincode:ip");
  if (!rl.allowed) {
    return NextResponse.json(
      {
        ok: false,
        found: false,
        fallbackToManual: true,
        code: "RATE_LIMITED",
      },
      { status: 429 }
    );
  }

  const lookup = await lookupIndiaPostPincodeServer(code);
  if (!lookup.ok) {
    return NextResponse.json({
      ok: false,
      found: false,
      fallbackToManual: true,
      code: "PROVIDER_UNAVAILABLE",
    });
  }

  return NextResponse.json({
    ok: true,
    found: lookup.result.found,
    cached: lookup.cached,
    pincode: lookup.result.pincode,
    city: lookup.result.city,
    district: lookup.result.district,
    state: lookup.result.state,
    localities: lookup.result.localities,
  });
}
