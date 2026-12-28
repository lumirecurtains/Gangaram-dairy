// ============================================================
// GET & POST /api/v1/promotions/coupons — Coupon CRUD (Admin)
// Module 14 + Batch 4 F-015 / AUD-16c / AUD-17b / RT-NEW-04
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { FieldPath, getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { upsertCoupon, deleteCoupon, getCoupon } from "@/lib/promotions/CouponRepository";
import { writeAuditLog } from "@/lib/admin/auditLogger";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

const COUPON_CODE_REGEX = /^[A-Z0-9_-]{2,64}$/;
const DEFAULT_PAGE_SIZE = 25;
const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 100;
const MAX_USES_LIMIT = 1_000_000;

export const COUPON_ADMIN_DTO_FIELDS = [
  "couponCode",
  "merchantId",
  "discountPercent",
  "maxUsesTotal",
  "maxUsesPerUser",
  "usesCount",
  "expiresAt",
  "isActive",
  "scope",
  "timeWindowStart",
  "timeWindowEnd",
  "updatedAt",
] as const;

export interface CouponAdminDTO {
  couponCode: string;
  merchantId: string | null;
  discountPercent: number;
  maxUsesTotal: number;
  maxUsesPerUser: number;
  usesCount: number;
  expiresAt: number | null;
  isActive: boolean;
  scope: string;
  timeWindowStart: string | null;
  timeWindowEnd: string | null;
  updatedAt: number | null;
}

function jsonNoStore(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function toEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object") {
    const ts = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof ts.toMillis === "function") {
      const ms = ts.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof ts.seconds === "number" && Number.isFinite(ts.seconds)) {
      return ts.seconds * 1000;
    }
    if (typeof ts._seconds === "number" && Number.isFinite(ts._seconds)) {
      return ts._seconds * 1000;
    }
  }
  return null;
}

/**
 * Strictly projects a Firestore coupon document onto the explicit 12-field
 * allowlisted Admin DTO, stripping any unknown or internal fields (AUD-17b).
 */
export function projectCouponAdminDto(
  couponCode: string,
  raw: Record<string, unknown>
): CouponAdminDTO {
  const merchantId =
    typeof raw.merchantId === "string" && raw.merchantId.trim().length > 0
      ? raw.merchantId.trim()
      : null;
  const discountPercent =
    typeof raw.discountPercent === "number" && Number.isFinite(raw.discountPercent)
      ? raw.discountPercent
      : 0;
  const maxUsesTotal =
    typeof raw.maxUsesTotal === "number" && Number.isFinite(raw.maxUsesTotal)
      ? Math.floor(raw.maxUsesTotal)
      : 0;
  const maxUsesPerUser =
    typeof raw.maxUsesPerUser === "number" && Number.isFinite(raw.maxUsesPerUser)
      ? Math.floor(raw.maxUsesPerUser)
      : 0;
  const usesCount =
    typeof raw.usesCount === "number" && Number.isFinite(raw.usesCount) && raw.usesCount >= 0
      ? Math.floor(raw.usesCount)
      : 0;
  const scope =
    typeof raw.scope === "string" && raw.scope.trim().length > 0
      ? raw.scope.trim()
      : merchantId
        ? "merchant"
        : "global";
  const timeWindowStart =
    typeof raw.timeWindowStart === "string" && raw.timeWindowStart.trim().length > 0
      ? raw.timeWindowStart.trim()
      : null;
  const timeWindowEnd =
    typeof raw.timeWindowEnd === "string" && raw.timeWindowEnd.trim().length > 0
      ? raw.timeWindowEnd.trim()
      : null;

  return {
    couponCode,
    merchantId,
    discountPercent,
    maxUsesTotal,
    maxUsesPerUser,
    usesCount,
    expiresAt: toEpochMs(raw.expiresAt),
    isActive: raw.isActive === true,
    scope,
    timeWindowStart,
    timeWindowEnd,
    updatedAt: toEpochMs(raw.updatedAt),
  };
}

function parsePageSize(rawLimit: string | null): number {
  if (rawLimit === null || rawLimit.trim() === "") return DEFAULT_PAGE_SIZE;
  const parsed = Number(rawLimit);
  if (!Number.isFinite(parsed)) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(Math.floor(parsed), MIN_PAGE_SIZE), MAX_PAGE_SIZE);
}

function handleRouteError(err: unknown): NextResponse {
  const status = getAuthErrorStatus(err);
  if (status === 401 || status === 403) {
    const message = err instanceof Error ? err.message : status === 401 ? "Unauthorized" : "Forbidden";
    return jsonNoStore({ error: message }, status);
  }
  console.error("[api/v1/promotions/coupons] unexpected error:", err);
  return jsonNoStore({ error: "Internal server error" }, 500);
}

export async function GET(request: NextRequest) {
  try {
    await requireSuperAdmin(request);

    const searchParams = request.nextUrl.searchParams;
    const pageSize = parsePageSize(searchParams.get("limit"));
    const rawCursor = searchParams.get("cursor");
    const cursor = rawCursor ? rawCursor.trim().toUpperCase() : "";

    if (cursor && !COUPON_CODE_REGEX.test(cursor)) {
      return jsonNoStore({ error: "Invalid cursor" }, 400);
    }

    getAdminApp();
    const db = getFirestore();

    let query: FirebaseFirestore.Query = db
      .collection("coupons")
      .orderBy(FieldPath.documentId(), "asc");

    if (cursor) {
      query = query.startAfter(cursor);
    }

    const snap = await query.limit(pageSize + 1).get();
    const docs = snap.docs;
    const hasMore = docs.length > pageSize;
    const pageDocs = docs.slice(0, pageSize);

    const coupons: CouponAdminDTO[] = pageDocs.map((docSnap) =>
      projectCouponAdminDto(docSnap.id, (docSnap.data() ?? {}) as Record<string, unknown>)
    );
    const nextCursor = hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1].id : null;

    return jsonNoStore({ coupons, nextCursor, hasMore, pageSize }, 200);
  } catch (err: unknown) {
    return handleRouteError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);

    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonNoStore({ error: "Invalid JSON body" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return jsonNoStore({ error: "Invalid JSON body" }, 400);
    }

    const action = body.action;
    if (action !== "create" && action !== "update" && action !== "delete") {
      return jsonNoStore({ error: "action must be create, update, or delete" }, 400);
    }

    const rawCode = typeof body.couponCode === "string" ? body.couponCode : "";
    const couponCode = rawCode.trim().toUpperCase();
    if (!couponCode || !COUPON_CODE_REGEX.test(couponCode)) {
      return jsonNoStore(
        { error: "couponCode must be 2–64 uppercase alphanumeric, hyphen, or underscore characters" },
        400
      );
    }

    if (action === "delete") {
      const existing = await getCoupon(couponCode);
      if (!existing) {
        return jsonNoStore({ error: "Coupon not found" }, 404);
      }

      await deleteCoupon(couponCode);

      await writeAuditLog({
        actorUid: admin.uid,
        action: "coupon.delete",
        targetPath: `coupons/${couponCode}`,
        beforeState: { discountPercent: existing.discountPercent },
        afterState: null,
      });

      return jsonNoStore({ success: true, action: "delete", couponCode }, 200);
    }

    // Create or update validation
    const discountPercent = body.discountPercent;
    const maxUsesTotal = body.maxUsesTotal;
    const maxUsesPerUser = body.maxUsesPerUser;
    const expiresAt = body.expiresAt;

    if (
      discountPercent === undefined ||
      maxUsesTotal === undefined ||
      maxUsesPerUser === undefined ||
      expiresAt === undefined
    ) {
      return jsonNoStore(
        { error: "discountPercent, maxUsesTotal, maxUsesPerUser, and expiresAt are required for create/update" },
        400
      );
    }

    if (
      typeof discountPercent !== "number" ||
      !Number.isFinite(discountPercent) ||
      discountPercent < 1 ||
      discountPercent > 100
    ) {
      return jsonNoStore({ error: "discountPercent must be a number between 1 and 100" }, 400);
    }

    if (
      typeof maxUsesTotal !== "number" ||
      !Number.isInteger(maxUsesTotal) ||
      maxUsesTotal < 1 ||
      maxUsesTotal > MAX_USES_LIMIT
    ) {
      return jsonNoStore(
        { error: `maxUsesTotal must be an integer between 1 and ${MAX_USES_LIMIT}` },
        400
      );
    }

    if (
      typeof maxUsesPerUser !== "number" ||
      !Number.isInteger(maxUsesPerUser) ||
      maxUsesPerUser < 1 ||
      maxUsesPerUser > MAX_USES_LIMIT
    ) {
      return jsonNoStore(
        { error: `maxUsesPerUser must be an integer between 1 and ${MAX_USES_LIMIT}` },
        400
      );
    }

    if (maxUsesPerUser > maxUsesTotal) {
      return jsonNoStore(
        { error: "maxUsesPerUser cannot exceed maxUsesTotal" },
        400
      );
    }

    if (
      typeof expiresAt !== "number" ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now()
    ) {
      return jsonNoStore({ error: "expiresAt must be a valid future timestamp" }, 400);
    }

    let normalizedMerchantId: string | null = null;
    if (body.merchantId !== undefined && body.merchantId !== null) {
      if (typeof body.merchantId !== "string") {
        return jsonNoStore({ error: "merchantId must be a string or null" }, 400);
      }
      const trimmed = body.merchantId.trim();
      normalizedMerchantId = trimmed.length > 0 ? trimmed : null;
    }

    if (body.isActive !== undefined && typeof body.isActive !== "boolean") {
      return jsonNoStore({ error: "isActive must be a boolean" }, 400);
    }
    const isActive = body.isActive ?? true;

    getAdminApp();
    const db = getFirestore();
    const nowTs = Timestamp.now();
    const expiresAtTs = Timestamp.fromMillis(expiresAt);

    if (action === "create") {
      const couponRef = db.collection("coupons").doc(couponCode);
      const createOutcome = await db.runTransaction(async (tx) => {
        const snap = await tx.get(couponRef);
        if (snap.exists) {
          return { conflict: true as const };
        }
        tx.set(couponRef, {
          merchantId: normalizedMerchantId,
          scope: normalizedMerchantId ? "merchant" : "global",
          discountPercent,
          maxUsesTotal,
          maxUsesPerUser,
          usesCount: 0,
          isActive,
          expiresAt: expiresAtTs,
          createdAt: nowTs,
          updatedAt: nowTs,
        });
        return { conflict: false as const };
      });

      if (createOutcome.conflict) {
        return jsonNoStore({ error: `Coupon ${couponCode} already exists` }, 409);
      }

      await writeAuditLog({
        actorUid: admin.uid,
        action: "coupon.create",
        targetPath: `coupons/${couponCode}`,
        beforeState: null,
        afterState: {
          merchantId: normalizedMerchantId,
          discountPercent,
          maxUsesTotal,
          maxUsesPerUser,
          usesCount: 0,
          isActive,
        },
      });

      return jsonNoStore({ success: true, action: "create", couponCode }, 201);
    }

    // action === "update": never allow client to overwrite usesCount or inject unknown fields
    await upsertCoupon(couponCode, {
      merchantId: normalizedMerchantId,
      discountPercent,
      maxUsesTotal,
      maxUsesPerUser,
      isActive,
      expiresAt: expiresAtTs,
    });

    await writeAuditLog({
      actorUid: admin.uid,
      action: "coupon.update",
      targetPath: `coupons/${couponCode}`,
      beforeState: null,
      afterState: {
        merchantId: normalizedMerchantId,
        discountPercent,
        maxUsesTotal,
        maxUsesPerUser,
        isActive,
      },
    });

    return jsonNoStore({ success: true, action: "update", couponCode }, 200);
  } catch (err: unknown) {
    return handleRouteError(err);
  }
}
