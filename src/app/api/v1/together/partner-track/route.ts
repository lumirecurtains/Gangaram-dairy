// ============================================================
// POST /api/v1/together/partner-track — Safe Read-Only Partner Tracking View
// Strictly verifies opaque share token hash, expiry, and revocation.
// Returns ONLY public status, sanitized Digital Surprise Note, and static trivia metadata.
// NEVER returns delivery PIN, phone, address, customer/rider PII, or internal IDs.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import {
  NO_STORE_HEADERS,
  sha256Hex,
  timingSafeHashEquals,
} from "@/lib/together/roomServer";
import {
  enforceAtomicRateLimit,
  MAX_JSON_BODY_BYTES,
  readBoundedJsonBody,
} from "@/lib/security/rateLimiter";
import {
  COUPLE_TRIVIA_CARDS,
  parsePartnerTrackToken,
  projectPublicPartnerStatus,
  sanitizeSurpriseNote,
} from "@/lib/together/trackingMagic";

function toMillis(ts: unknown): number {
  if (!ts || typeof ts !== "object") return 0;
  const maybe = ts as { toMillis?: () => number; seconds?: number };
  if (typeof maybe.toMillis === "function") return maybe.toMillis();
  if (typeof maybe.seconds === "number") return maybe.seconds * 1000;
  return 0;
}

export async function POST(request: NextRequest) {
  try {
    // 1. Bounded 16 KiB JSON body guard BEFORE any Firestore reads (AUD-18b)
    const parsedBody = await readBoundedJsonBody(request, MAX_JSON_BODY_BYTES, {
      allowEmpty: true,
    });
    if (!parsedBody.ok) {
      if (parsedBody.status === 413) {
        return NextResponse.json(
          { error: parsedBody.error, code: parsedBody.code },
          { status: 413, headers: NO_STORE_HEADERS }
        );
      }
      // If malformed JSON AND no header token, still reject cleanly after rate limit or immediately
      if (!request.headers.get("x-partner-track-token")?.trim()) {
        return NextResponse.json(
          { error: parsedBody.error, code: parsedBody.code },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
    }

    // 2. Globally authoritative atomic rate limit BEFORE any orders/partnerShare reads (TWP-005)
    const rl = await enforceAtomicRateLimit({
      request,
      scope: "together:partner-track:ip",
    });
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: rl.error,
          code: rl.code,
          ...(rl.retryAfterSeconds !== null ? { retryAfterSeconds: rl.retryAfterSeconds } : {}),
        },
        { status: rl.status, headers: { ...NO_STORE_HEADERS, ...rl.headers } }
      );
    }

    // Token accepted via header or JSON body only — never query string
    let rawToken = request.headers.get("x-partner-track-token")?.trim() ?? "";
    if (!rawToken && parsedBody.ok && typeof parsedBody.body.token === "string") {
      rawToken = parsedBody.body.token.trim();
    }

    const parsed = parsePartnerTrackToken(rawToken);
    if (!parsed) {
      return NextResponse.json(
        { error: "Invalid or expired partner tracking link.", code: "INVALID_PARTNER_TOKEN" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(parsed.orderId);
    const shareRef = orderRef.collection("private").doc("partnerShare");

    const [shareSnap, orderSnap] = await Promise.all([shareRef.get(), orderRef.get()]);
    if (!shareSnap.exists || !orderSnap.exists) {
      return NextResponse.json(
        { error: "Invalid or expired partner tracking link.", code: "INVALID_PARTNER_TOKEN" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const share = shareSnap.data()!;
    const storedHash = typeof share.tokenHash === "string" ? share.tokenHash : "";
    const candidateHash = sha256Hex(`partner-track:${parsed.orderId}:${parsed.secret}`);

    if (!storedHash || !timingSafeHashEquals(candidateHash, storedHash)) {
      return NextResponse.json(
        { error: "Invalid or expired partner tracking link.", code: "INVALID_PARTNER_TOKEN" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    if (share.revokedAt) {
      return NextResponse.json(
        { error: "This partner tracking link has been revoked.", code: "PARTNER_TOKEN_REVOKED" },
        { status: 410, headers: NO_STORE_HEADERS }
      );
    }

    const expiresMs = toMillis(share.expiresAt);
    if (!expiresMs || expiresMs <= Date.now()) {
      return NextResponse.json(
        { error: "This partner tracking link has expired.", code: "PARTNER_TOKEN_EXPIRED" },
        { status: 410, headers: NO_STORE_HEADERS }
      );
    }

    const order = orderSnap.data()!;
    const { status, statusLabel } = projectPublicPartnerStatus(order.status);
    const sanitized = sanitizeSurpriseNote(share.surpriseNote);
    const safeSurpriseNote = sanitized.ok ? sanitized.value : null;
    const updatedAtMs = toMillis(order.updatedAt) || Date.now();

    // STRICT ALLOWLIST — zero PII, zero PIN, zero address, zero phone, zero internal IDs
    return NextResponse.json(
      {
        status,
        statusLabel,
        updatedAt: new Date(updatedAtMs).toISOString(),
        expiresAt: new Date(expiresMs).toISOString(),
        surpriseNote: safeSurpriseNote,
        trivia: COUPLE_TRIVIA_CARDS,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error("Partner tracking read error:", err);
    return NextResponse.json(
      { error: "Unable to load partner tracking status." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
