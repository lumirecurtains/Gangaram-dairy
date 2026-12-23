// ============================================================
// GET & POST /api/v1/hotel/menu
// Module 3B — Menu Management Foundation
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import {
  generateSafeMenuItemSlug,
  validateCreateMenuItem,
  validateUpdateMenuItem,
} from "@/lib/hotel/menuValidation";

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json({ error: "Forbidden: Access denied" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const targetMerchantId = searchParams.get("merchantId") || user.merchantId;

    if (!targetMerchantId) {
      return NextResponse.json({ error: "merchantId is required" }, { status: 400 });
    }

    if (!user.isSuperAdmin && user.merchantId !== targetMerchantId) {
      return NextResponse.json({ error: "Forbidden: Cross-branch access denied" }, { status: 403 });
    }

    getAdminApp();
    const db = getFirestore();

    const snapshot = await db.collection(`merchants/${targetMerchantId}/menus`).get();
    const items = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));

    return NextResponse.json({ items });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json({ error: "Forbidden: Access denied" }, { status: 403 });
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }

    const body = rawBody as Record<string, unknown>;
    const targetMerchantId =
      typeof body.merchantId === "string" && body.merchantId.trim()
        ? body.merchantId.trim()
        : user.merchantId;

    if (!targetMerchantId) {
      return NextResponse.json({ error: "merchantId is required" }, { status: 400 });
    }

    if (!user.isSuperAdmin && user.merchantId !== targetMerchantId) {
      return NextResponse.json(
        { error: "Forbidden: Cross-branch modification denied" },
        { status: 403 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const menuRef = db.collection(`merchants/${targetMerchantId}/menus`);

    const action = body.action;

    if (action === "create_item") {
      const validation = validateCreateMenuItem(body.item);
      if (!validation.ok) {
        return NextResponse.json({ error: validation.error }, { status: 400 });
      }

      const slugId = generateSafeMenuItemSlug(validation.data.name);

      const existing = await menuRef.doc(slugId).get();
      if (existing.exists) {
        return NextResponse.json(
          { error: "An item with this name already exists" },
          { status: 400 }
        );
      }

      const now = Timestamp.now();
      await menuRef.doc(slugId).set(
        {
          ...validation.data,
          createdAt: now,
          updatedAt: now,
        },
        { merge: true }
      );

      return NextResponse.json({ success: true, itemId: slugId });
    }

    if (action === "update_item") {
      const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
      if (!itemId || itemId.includes("/")) {
        return NextResponse.json({ error: "itemId and item data required" }, { status: 400 });
      }

      const validation = validateUpdateMenuItem(body.item);
      if (!validation.ok) {
        return NextResponse.json({ error: validation.error }, { status: 400 });
      }

      await menuRef.doc(itemId).set(
        {
          ...validation.data,
          updatedAt: Timestamp.now(),
        },
        { merge: true }
      );

      return NextResponse.json({ success: true });
    }

    if (action === "delete_item") {
      const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
      if (!itemId || itemId.includes("/")) {
        return NextResponse.json({ error: "itemId required" }, { status: 400 });
      }

      await menuRef.doc(itemId).delete();
      return NextResponse.json({ success: true });
    }

    if (action === "rename_category") {
      const oldName = typeof body.oldName === "string" ? body.oldName : "";
      const newName = typeof body.newName === "string" ? body.newName.trim() : "";
      if (!oldName || !newName) {
        return NextResponse.json({ error: "oldName and newName required" }, { status: 400 });
      }

      const snap = await menuRef.where("category", "==", oldName).get();
      if (snap.empty) return NextResponse.json({ success: true });

      const batch = db.batch();
      snap.docs.forEach((doc) => {
        batch.update(doc.ref, { category: newName, updatedAt: Timestamp.now() });
      });
      await batch.commit();

      return NextResponse.json({ success: true });
    }

    if (action === "delete_category") {
      const categoryName = typeof body.categoryName === "string" ? body.categoryName : "";
      if (!categoryName) {
        return NextResponse.json({ error: "categoryName required" }, { status: 400 });
      }

      const snap = await menuRef.where("category", "==", categoryName).get();
      if (snap.empty) return NextResponse.json({ success: true });

      const batch = db.batch();
      snap.docs.forEach((doc) => {
        batch.delete(doc.ref);
      });
      await batch.commit();

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Menu API error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
