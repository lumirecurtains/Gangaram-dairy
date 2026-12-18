// ============================================================
// /api/v1/orders/[id]/partner-share — Owner-Only Partner Tracking Token API
// GET: inspect share status & surpriseNote (never returns raw token)
// POST: issue/rotate cryptographically secure token + optional surpriseNote
// DELETE: immediately revoke active partner share token
// ============================================================

import * as crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { verifyAuth, getAuthErrorStatus } from "@/lib/api/verifyAuth";
import { NO_STORE_HEADERS, sha256Hex } from "@/lib/together/roomServer";
import {
  PARTNER_SHARE_TTL_MS,
  sanitizeSurpriseNote,
} from "@/lib/together/trackingMagic";

export function hashPartnerShareSecret(orderId: string, secret: string): string {
  return sha256Hex(`partner-track:${orderId}:${secret}`);
}

function toIso(ts: unknown): string | null {
  if (!ts || typeof ts !== "object") return null;
  const maybe = ts as { toMillis?: () => number; seconds?: number };
  const ms =
    typeof maybe.toMillis === "function"
      ? maybe.toMillis()
      : typeof maybe.seconds === "number"
        ? maybe.seconds * 1000
        : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await verifyAuth(request);
    const { id: orderId } = await context.params;
    if (!orderId || orderId.includes("/")) {
      return NextResponse.json({ error: "Invalid order ID" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const shareRef = orderRef.collection("private").doc("partnerShare");
    const [orderSnap, shareSnap] = await Promise.all([orderRef.get(), shareRef.get()]);

    if (!orderSnap.exists) {
      return NextResponse.json({ error: "Order not found" }, { status: 404, headers: NO_STORE_HEADERS });
    }

    if (orderSnap.data()?.userId !== user.uid) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE_HEADERS });
    }

    if (!shareSnap.exists) {
      return NextResponse.json(
        { active: false, expiresAt: null, revokedAt: null, surpriseNote: null },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const data = shareSnap.data()!;
    const expiresIso = toIso(data.expiresAt);
    const revokedIso = toIso(data.revokedAt);
    const expiresMs = expiresIso ? new Date(expiresIso).getTime() : 0;
    const active = Boolean(data.tokenHash) && !revokedIso && expiresMs > Date.now();

    return NextResponse.json(
      {
        active,
        expiresAt: expiresIso,
        revokedAt: revokedIso,
        surpriseNote: typeof data.surpriseNote === "string" ? data.surpriseNote : null,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    const status = getAuthErrorStatus(err);
    return NextResponse.json(
      { error: status === 500 ? "Failed to read partner share status" : (err as Error).message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await verifyAuth(request);
    const { id: orderId } = await context.params;
    if (!orderId || orderId.includes("/")) {
      return NextResponse.json({ error: "Invalid order ID" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    let body: Record<string, unknown> = {};
    try {
      const text = await request.text();
      if (text.trim()) {
        body = JSON.parse(text) as Record<string, unknown>;
      }
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const hasSurpriseNoteField = Object.prototype.hasOwnProperty.call(body, "surpriseNote");
    let validatedNote: string | null | undefined = undefined;
    if (hasSurpriseNoteField) {
      const check = sanitizeSurpriseNote(body.surpriseNote);
      if (!check.ok) {
        return NextResponse.json({ error: check.error }, { status: 400, headers: NO_STORE_HEADERS });
      }
      validatedNote = check.value;
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const shareRef = orderRef.collection("private").doc("partnerShare");

    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);
    const expiresTs = Timestamp.fromMillis(nowMs + PARTNER_SHARE_TTL_MS);

    const rawSecret = crypto.randomBytes(32).toString("base64url");
    const tokenHash = hashPartnerShareSecret(orderId, rawSecret);
    let finalNote: string | null = null;

    await db.runTransaction(async (tx) => {
      const [orderSnap, shareSnap] = await Promise.all([tx.get(orderRef), tx.get(shareRef)]);
      if (!orderSnap.exists) {
        throw Object.assign(new Error("Order not found"), { status: 404 });
      }
      if (orderSnap.data()?.userId !== user.uid) {
        throw Object.assign(new Error("Forbidden"), { status: 403 });
      }

      const existing = shareSnap.exists ? shareSnap.data()! : null;
      finalNote =
        validatedNote !== undefined
          ? validatedNote
          : typeof existing?.surpriseNote === "string"
            ? existing.surpriseNote
            : null;

      tx.set(
        shareRef,
        {
          userId: user.uid,
          tokenHash,
          surpriseNote: finalNote,
          revokedAt: null,
          createdAt: existing?.createdAt ?? nowTs,
          updatedAt: nowTs,
          expiresAt: expiresTs,
        },
        { merge: true }
      );
    });

    return NextResponse.json(
      {
        shareToken: `${orderId}.${rawSecret}`,
        expiresAt: new Date(nowMs + PARTNER_SHARE_TTL_MS).toISOString(),
        surpriseNote: finalNote,
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    const customStatus = (err as { status?: number })?.status;
    const status = typeof customStatus === "number" ? customStatus : getAuthErrorStatus(err);
    return NextResponse.json(
      { error: status === 500 ? "Failed to create partner share link" : (err as Error).message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await verifyAuth(request);
    const { id: orderId } = await context.params;
    if (!orderId || orderId.includes("/")) {
      return NextResponse.json({ error: "Invalid order ID" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const shareRef = orderRef.collection("private").doc("partnerShare");
    const nowTs = Timestamp.now();

    await db.runTransaction(async (tx) => {
      const [orderSnap, shareSnap] = await Promise.all([tx.get(orderRef), tx.get(shareRef)]);
      if (!orderSnap.exists) {
        throw Object.assign(new Error("Order not found"), { status: 404 });
      }
      if (orderSnap.data()?.userId !== user.uid) {
        throw Object.assign(new Error("Forbidden"), { status: 403 });
      }
      if (!shareSnap.exists) return;

      tx.update(shareRef, {
        tokenHash: null,
        revokedAt: nowTs,
        updatedAt: nowTs,
      });
    });

    return NextResponse.json({ revoked: true }, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    const customStatus = (err as { status?: number })?.status;
    const status = typeof customStatus === "number" ? customStatus : getAuthErrorStatus(err);
    return NextResponse.json(
      { error: status === 500 ? "Failed to revoke partner share link" : (err as Error).message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}
