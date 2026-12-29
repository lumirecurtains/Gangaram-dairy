// ============================================================
// GET/PUT /api/v1/notifications/preferences
// Module 12 — Self-scoped user notification preferences
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { getUserPreferences } from "@/lib/dispatch/preferenceGate";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    const prefs = await getUserPreferences(user.uid);
    return NextResponse.json(
      { userId: user.uid, preferences: prefs },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json(
      { error: message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (rawBody === null || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const body = rawBody as Record<string, unknown>;
    const allowedFields = [
      "whatsappEnabled",
      "smsEnabled",
      "pushEnabled",
      "marketingOptIn",
    ] as const;
    const allowedSet = new Set<string>(allowedFields);
    const keys = Object.keys(body);

    if (keys.length === 0) {
      return NextResponse.json(
        { error: "No valid preference fields provided" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const unknownKeys = keys.filter((key) => !allowedSet.has(key));
    if (unknownKeys.length > 0) {
      return NextResponse.json(
        { error: `Unknown preference field(s): ${unknownKeys.join(", ")}` },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const updateData: Record<string, unknown> = { updatedAt: Timestamp.now() };

    for (const key of keys) {
      if (typeof body[key] !== "boolean") {
        return NextResponse.json(
          { error: `Preference field '${key}' must be a boolean` },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      updateData[key] = body[key];
    }

    getAdminApp();
    const db = getFirestore();
    await db
      .collection("notificationPreferences")
      .doc(user.uid)
      .set(updateData, { merge: true });

    const updatedPrefs = await getUserPreferences(user.uid);

    return NextResponse.json(
      {
        success: true,
        userId: user.uid,
        preferences: updatedPrefs,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json(
      { error: message },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}
