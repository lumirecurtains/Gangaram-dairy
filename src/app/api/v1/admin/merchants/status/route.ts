// ============================================================
// POST /api/v1/admin/merchants/status — Merchant lifecycle
// Module 7 — Merchant Onboarding
// Actions: suspend | activate | freeze | unfreeze | delete (soft-delete)
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: NO_STORE_HEADERS,
  });
}

type StatusAction = "suspend" | "activate" | "freeze" | "unfreeze" | "delete";

const ACTION_MAP: Record<StatusAction, { onboardingStatus: string; extraFields: Record<string, unknown> }> = {
  suspend: {
    onboardingStatus: "SUSPENDED",
    extraFields: {},
  },
  activate: {
    onboardingStatus: "LIVE",
    extraFields: {},
  },
  freeze: {
    onboardingStatus: "FROZEN",
    extraFields: { isFrozen: true },
  },
  unfreeze: {
    onboardingStatus: "LIVE",
    extraFields: { isFrozen: false },
  },
  delete: {
    onboardingStatus: "DELETED",
    extraFields: {},
  },
};

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    const { merchantId, action } = await request.json();

    if (!merchantId || !action) {
      return jsonNoStore({ error: "merchantId and action are required" }, { status: 400 });
    }

    if (!ACTION_MAP[action as StatusAction]) {
      return jsonNoStore(
        {
          error: `Invalid action: ${action}. Must be one of: ${Object.keys(ACTION_MAP).join(", ")}`,
        },
        { status: 400 }
      );
    }

    const statusAction = action as StatusAction;

    getAdminApp();
    const db = getFirestore();
    const merchantRef = db.collection("merchants").doc(merchantId);
    const storefrontRef = db.collection("storefronts").doc(merchantId);
    const [merchantSnap, storefrontSnap] = await Promise.all([
      merchantRef.get(),
      storefrontRef.get(),
    ]);

    if (!merchantSnap.exists) {
      return jsonNoStore({ error: "Merchant not found" }, { status: 404 });
    }

    const merchantData = merchantSnap.data()!;
    const storefrontData = storefrontSnap.exists ? storefrontSnap.data() || {} : {};
    const config = ACTION_MAP[statusAction];
    const beforeStatus = merchantData.onboardingStatus;
    const nowTs = Timestamp.now();

    const extraFields: Record<string, unknown> =
      statusAction === "delete" ? { deletedAt: nowTs } : { ...config.extraFields };

    const updateData: Record<string, unknown> = {
      onboardingStatus: config.onboardingStatus,
      updatedAt: nowTs,
      ...extraFields,
    };

    await merchantRef.update(updateData);

    // Update storefront status and force offline on suspend, freeze, or delete (AUD-16a/c)
    if (storefrontSnap.exists) {
      if (statusAction === "freeze") {
        await storefrontRef.update({
          isOnline: false,
          updatedAt: nowTs,
        });
      } else if (statusAction !== "unfreeze") {
        const storefrontUpdate: Record<string, unknown> = {
          onboardingStatus: config.onboardingStatus,
          updatedAt: nowTs,
        };
        if (statusAction === "suspend" || statusAction === "delete") {
          storefrontUpdate.isOnline = false;
        }
        await storefrontRef.update(storefrontUpdate);
      }
    }

    await writeAuditLog({
      actorUid: admin.uid,
      action: `merchant.${statusAction}`,
      targetPath: `merchants/${merchantId}`,
      beforeState: { onboardingStatus: beforeStatus },
      afterState: { onboardingStatus: config.onboardingStatus, ...extraFields },
    });

    // Invalidate sitemap cache & revalidate public SEO routes (F-002 — never silently swallowed)
    const warnings: string[] = [];
    const slug =
      typeof storefrontData.slug === "string" && storefrontData.slug.trim()
        ? storefrontData.slug.trim()
        : typeof merchantData.slug === "string" && merchantData.slug.trim()
          ? merchantData.slug.trim()
          : null;

    try {
      await db.collection("systemMeta").doc("sitemapCache").delete();
    } catch (cacheErr: unknown) {
      const detail = cacheErr instanceof Error ? cacheErr.message : String(cacheErr);
      console.warn("[admin/merchants/status] Failed to delete systemMeta/sitemapCache:", {
        merchantId,
        action: statusAction,
        error: detail,
      });
      warnings.push("Failed to invalidate sitemapCache");
    }

    const pathsToRevalidate = ["/sitemap.xml", ...(slug ? [`/h/${slug}`] : [])];
    for (const targetPath of pathsToRevalidate) {
      try {
        revalidatePath(targetPath);
      } catch (revalErr: unknown) {
        const detail = revalErr instanceof Error ? revalErr.message : String(revalErr);
        console.warn("[admin/merchants/status] revalidatePath failed:", {
          merchantId,
          action: statusAction,
          targetPath,
          error: detail,
        });
        warnings.push(`Failed to revalidate ${targetPath}`);
      }
    }

    if (warnings.length > 0) {
      try {
        await writeAuditLog({
          actorUid: admin.uid,
          action: "merchant.revalidation_warning",
          targetPath: `merchants/${merchantId}`,
          beforeState: null,
          afterState: { statusAction, slug, warnings },
        });
      } catch (auditErr: unknown) {
        console.warn("[admin/merchants/status] Failed to write revalidation warning audit log:", auditErr);
      }
    }

    return jsonNoStore({
      success: true,
      merchantId,
      previousStatus: beforeStatus,
      currentStatus: config.onboardingStatus,
      action: statusAction,
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message =
      status === 500
        ? "Internal server error"
        : err instanceof Error
          ? err.message
          : "Unauthorized";
    if (status === 500) {
      console.error("Merchant status error:", err);
    }
    return jsonNoStore({ error: message }, { status });
  }
}
