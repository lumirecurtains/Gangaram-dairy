// ============================================================
// POST /api/v1/location/resolve — Public Branch Resolution API
// Step 2 — Batch 2: Server-Side Zone-to-Branch Resolution
// Uses Batch 1 shared resolveBranchFromZones() + evaluateZoneCoverageForAddress().
// Strictly returns public-safe BranchResolutionResponse only.
// Never logs raw GPS coordinates.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/security/rateLimiter";
import { getActiveZonesSnapshot } from "@/lib/location/zoneServer";
import {
  hasMalformedNonEmptyPincode,
  isValidCoordinatePair,
  normalizeIndianPincode,
  resolveBranchFromZones,
} from "@/lib/location/zoneResolver";
import type { LocationSource } from "@/lib/location/types";

export const dynamic = "force-dynamic";

const ALLOWED_SOURCES = new Set<LocationSource>(["gps", "pincode", "saved_address"]);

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

export async function POST(request: NextRequest) {
  try {
    const ip = extractClientIp(request);
    const rl = await checkRateLimit(ip, "location:resolve:ip");
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: "Too many location resolution requests. Please try again shortly.",
          code: "RATE_LIMITED",
        },
        { status: 429 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body", code: "INVALID_PAYLOAD" },
        { status: 400 }
      );
    }

    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object", code: "INVALID_PAYLOAD" },
        { status: 400 }
      );
    }

    const body = rawBody as Record<string, unknown>;

    if (
      body.source !== undefined &&
      body.source !== null &&
      (typeof body.source !== "string" || !ALLOWED_SOURCES.has(body.source as LocationSource))
    ) {
      return NextResponse.json(
        { error: "Invalid location source", code: "INVALID_SOURCE" },
        { status: 400 }
      );
    }

    if (hasMalformedNonEmptyPincode(body.pincode)) {
      return NextResponse.json(
        { error: "A valid 6-digit Indian pincode is required", code: "INVALID_PINCODE" },
        { status: 400 }
      );
    }
    const normalizedPincode = normalizeIndianPincode(body.pincode);

    const hasRawLat = body.lat !== undefined && body.lat !== null;
    const hasRawLng = body.lng !== undefined && body.lng !== null;
    let validLat: number | null = null;
    let validLng: number | null = null;

    if (hasRawLat || hasRawLng) {
      if (!isValidCoordinatePair(body.lat, body.lng)) {
        return NextResponse.json(
          {
            error: "Valid numeric latitude and longitude coordinates are required",
            code: "INVALID_COORDINATES",
          },
          { status: 400 }
        );
      }
      validLat = body.lat as number;
      validLng = body.lng as number;
    }

    if (normalizedPincode === null && (validLat === null || validLng === null)) {
      return NextResponse.json(
        {
          error: "Provide valid coordinates or a 6-digit Indian pincode",
          code: "LOCATION_INPUT_REQUIRED",
        },
        { status: 400 }
      );
    }

    const snapshot = await getActiveZonesSnapshot();
    const resolution = resolveBranchFromZones({
      zones: snapshot.zones,
      branchesByMerchantId: snapshot.branchesByMerchantId,
      input: {
        lat: validLat,
        lng: validLng,
        pincode: normalizedPincode,
      },
    });

    return NextResponse.json(resolution);
  } catch (err: unknown) {
    // Privacy guard: never log request body or raw GPS coordinates
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("Location resolution error:", message);
    return NextResponse.json(
      { error: "Unable to resolve delivery location right now", code: "INTERNAL_ERROR" },
      { status: 500 }
    );
  }
}
