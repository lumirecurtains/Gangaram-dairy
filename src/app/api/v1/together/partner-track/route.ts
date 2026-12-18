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
    // Token accepted via header or JSON body only — never query string
    let rawToken = request.headers.get("x-partner-track-token")?.trim() ?? "";
    if (!rawToken) {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        if (typeof body?.token === "string") {
          rawToken = body.token.trim();
        }
      } catch {
        // Ignore parse error; invalid token handled below
      }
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
