// ============================================================
// GET /api/v1/storefronts/[merchantId]/menu — Public Menu API
// Security Pre-Gate (SPG-1): Server-side Firebase Admin SDK reader
// returning strictly allowlisted PublicMenuItemDTO[] for LIVE,
// non-frozen, non-deleted storefronts. Never exposes baseCost,
// hotelProfit, margin, costPrice, or raw Firestore documents.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { isMerchantPubliclyVisible } from "@/lib/seo/sitemapHelper";
import { sortMenuItemsByOrder } from "@/lib/storefront/storefrontHelpers";
import {
  toPublicMenuItemDTO,
  type PublicMenuItemDTO,
} from "@/lib/storefront/serverStorefrontLoader";

export const dynamic = "force-dynamic";

/** Maximum menu documents queried per branch, aligned with serverStorefrontLoader. */
export const PUBLIC_MENU_QUERY_LIMIT = 500;
const MAX_MERCHANT_ID_LENGTH = 128;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

interface RouteParams {
  params: Promise<{ merchantId: string }>;
}

function jsonNoStore(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function isSafeRouteMerchantId(value: unknown): value is string {
  return (
    isValidMerchantId(value) &&
    value.length <= MAX_MERCHANT_ID_LENGTH &&
    !value.includes("\\") &&
    !/[\r\n\0]/.test(value)
  );
}

export async function GET(
  _request: NextRequest,
  context: RouteParams
): Promise<NextResponse> {
  try {
    const { merchantId: rawMerchantId } = await context.params;
    if (!isSafeRouteMerchantId(rawMerchantId)) {
      return jsonNoStore(
        { error: "Invalid merchantId", code: "INVALID_MERCHANT_ID" },
        400
      );
    }
    const merchantId = rawMerchantId;

    getAdminApp();
    const db = getFirestore();

    const [storefrontSnap, merchantSnap] = await Promise.all([
      db.collection("storefronts").doc(merchantId).get(),
      db.collection("merchants").doc(merchantId).get(),
    ]);

    const storefrontData = storefrontSnap.exists
      ? ((storefrontSnap.data() ?? null) as Record<string, unknown> | null)
      : null;
    const merchantData = merchantSnap.exists
      ? ((merchantSnap.data() ?? null) as Record<string, unknown> | null)
      : null;

    if (!isMerchantPubliclyVisible(storefrontData, merchantData)) {
      return jsonNoStore(
        { error: "Storefront menu not available", code: "STOREFRONT_UNAVAILABLE" },
        404
      );
    }

    // Fail closed if a storefront document declares a mismatched tenant merchantId
    const declaredMerchantId =
      typeof storefrontData?.merchantId === "string"
        ? storefrontData.merchantId.trim()
        : "";
    if (declaredMerchantId && declaredMerchantId !== merchantId) {
      return jsonNoStore(
        { error: "Storefront menu not available", code: "STOREFRONT_UNAVAILABLE" },
        404
      );
    }

    const menuSnap = await db
      .collection(`merchants/${merchantId}/menus`)
      .limit(PUBLIC_MENU_QUERY_LIMIT)
      .get();

    if (menuSnap.docs.length >= PUBLIC_MENU_QUERY_LIMIT) {
      console.warn(
        `Public menu query for merchant "${merchantId}" reached the ${PUBLIC_MENU_QUERY_LIMIT}-item limit.`
      );
    }

    const items: PublicMenuItemDTO[] = sortMenuItemsByOrder(
      menuSnap.docs.map((docSnap) =>
        toPublicMenuItemDTO(
          docSnap.id,
          (docSnap.data() ?? {}) as Record<string, unknown>
        )
      )
    );

    return jsonNoStore({ merchantId, items }, 200);
  } catch (err: unknown) {
    console.error("Public menu fetch error:", err);
    return jsonNoStore(
      { error: "Unable to load menu right now", code: "INTERNAL_ERROR" },
      500
    );
  }
}
