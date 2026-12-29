// ============================================================
// POST /api/v1/admin/merchants/seo-settings — SEO config
// Module 11 — SEO & Discovery
// Super_admin can update seoIndexable, metaTitleOverride,
// metaDescriptionOverride, and ogImageUrl on merchant/storefront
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

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    const {
      merchantId,
      seoIndexable,
      metaTitleOverride,
      metaDescriptionOverride,
      ogImageUrl,
    } = await request.json();

    if (!merchantId) {
      return jsonNoStore({ error: "merchantId is required" }, { status: 400 });
    }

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

    const merchantData = merchantSnap.data() || {};
    const storefrontData = storefrontSnap.exists ? storefrontSnap.data() || {} : {};

    const beforeState = {
      seoIndexable: merchantData.seoIndexable,
      metaTitleOverride: merchantData.metaTitleOverride,
      metaDescriptionOverride: merchantData.metaDescriptionOverride,
    };

    const updateData: Record<string, unknown> = { updatedAt: Timestamp.now() };

    if (seoIndexable !== undefined) updateData.seoIndexable = seoIndexable;
    if (metaTitleOverride !== undefined) updateData.metaTitleOverride = metaTitleOverride || null;
    if (metaDescriptionOverride !== undefined) updateData.metaDescriptionOverride = metaDescriptionOverride || null;

    await merchantRef.update(updateData);

    // Update ogImageUrl on the storefront doc if provided
    if (ogImageUrl !== undefined) {
      await storefrontRef.update({
        ogImageUrl: ogImageUrl || null,
        updatedAt: Timestamp.now(),
      });
    }

    await writeAuditLog({
      actorUid: admin.uid,
      action: "merchant.seo-settings",
      targetPath: `merchants/${merchantId}`,
      beforeState,
      afterState: updateData,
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
      console.warn("[admin/merchants/seo-settings] Failed to delete systemMeta/sitemapCache:", {
        merchantId,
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
        console.warn("[admin/merchants/seo-settings] revalidatePath failed:", {
          merchantId,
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
          action: "merchant.seo_revalidation_warning",
          targetPath: `merchants/${merchantId}`,
          beforeState: null,
          afterState: { slug, warnings },
        });
      } catch (auditErr: unknown) {
        console.warn("[admin/merchants/seo-settings] Failed to write revalidation warning audit log:", auditErr);
      }
    }

    return jsonNoStore({
      success: true,
      merchantId,
      updated: updateData,
      ogImageUrl: ogImageUrl || null,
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
      console.error("SEO settings error:", err);
    }
    return jsonNoStore({ error: message }, { status });
  }
}
