// ============================================================
// GET & POST /api/v1/admin/delivery-zones
// Step 2 — Batch 1: Delivery Zone Foundation & Safe Legacy Migration
// Strictly Super Admin authorized via requireSuperAdmin().
// All mutations go through Admin SDK and write auditLogs.
// Strictly separate from dispatchGroups (rider pooling).
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId, timestampToIso } from "@/lib/dispatch/presence";
import type {
  DeliveryZoneRecord,
  LegacyMigrationMerchantOutcome,
  ZoneBranchSummaryDTO,
} from "@/lib/location/types";
import {
  DEFAULT_ZONE_PRIORITY,
  deriveConfigurationStatus,
  hasUsableCoverage,
  isValidIndianPincode,
  isValidZoneId,
  validateDeliveryZonePayload,
  validateGeoFence,
} from "@/lib/location/zoneResolver";
import {
  planLegacyZoneMigrationForMerchant,
  type LegacyMerchantInput,
  type LegacyStorefrontInput,
} from "@/lib/location/zoneMigration";
import { invalidateZoneCache } from "@/lib/location/zoneServer";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function jsonNoStore(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: NO_STORE_HEADERS,
  });
}

function toMillisSafe(ts: unknown): number {
  if (!ts || typeof ts !== "object") return 0;
  const record = ts as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof record.toMillis === "function") return record.toMillis();
  if (typeof record.seconds === "number") return record.seconds * 1000;
  if (typeof record._seconds === "number") return record._seconds * 1000;
  return 0;
}

function serializeZoneDoc(id: string, data: Record<string, unknown>): DeliveryZoneRecord {
  const geoCheck = data.geoFence != null ? validateGeoFence(data.geoFence) : null;
  const geoFence = geoCheck && geoCheck.ok ? geoCheck.value : null;
  const pincodes = Array.isArray(data.serviceablePincodes)
    ? data.serviceablePincodes.filter((p): p is string => typeof p === "string")
    : [];
  const configStatus =
    data.configurationStatus === "CONFIGURED" || data.configurationStatus === "NEEDS_CONFIGURATION"
      ? data.configurationStatus
      : deriveConfigurationStatus(geoFence, pincodes);
  const source =
    data.source === "admin" || data.source === "legacy_migration" || data.source === "seed"
      ? data.source
      : "admin";

  return {
    zoneId: typeof data.zoneId === "string" && data.zoneId.trim() ? data.zoneId : id,
    merchantId: typeof data.merchantId === "string" ? data.merchantId : "",
    name: typeof data.name === "string" ? data.name : id,
    city: typeof data.city === "string" ? data.city : "",
    isActive: data.isActive === true,
    priority:
      typeof data.priority === "number" && Number.isFinite(data.priority)
        ? data.priority
        : DEFAULT_ZONE_PRIORITY,
    geoFence,
    serviceablePincodes: pincodes,
    configurationStatus: configStatus,
    source,
    migrationNotes: Array.isArray(data.migrationNotes)
      ? data.migrationNotes.filter((n): n is string => typeof n === "string")
      : undefined,
    createdAt: timestampToIso(data.createdAt),
    createdBy: typeof data.createdBy === "string" ? data.createdBy : null,
    updatedAt: timestampToIso(data.updatedAt),
    updatedBy: typeof data.updatedBy === "string" ? data.updatedBy : null,
  };
}

export async function GET(request: NextRequest) {
  try {
    await requireSuperAdmin(request);
    getAdminApp();
    const db = getFirestore();

    const { searchParams } = new URL(request.url);
    const filterMerchantId = searchParams.get("merchantId")?.trim() || null;

    if (filterMerchantId !== null && !isValidMerchantId(filterMerchantId)) {
      return jsonNoStore({ error: "Invalid merchantId filter" }, { status: 400 });
    }

    const zonesQuery = filterMerchantId
      ? db.collection("deliveryZones").where("merchantId", "==", filterMerchantId).limit(200)
      : db.collection("deliveryZones").limit(500);

    const [zonesSnap, merchantsSnap, storefrontsSnap] = await Promise.all([
      zonesQuery.get(),
      db.collection("merchants").limit(200).get(),
      db.collection("storefronts").limit(200).get(),
    ]);

    const rawZones = zonesSnap.docs.map((d) => ({
      id: d.id,
      raw: d.data() as Record<string, unknown>,
    }));

    // Sort in memory by updatedAt DESC (avoids unapproved merchantId+updatedAt composite index)
    rawZones.sort((a, b) => toMillisSafe(b.raw.updatedAt) - toMillisSafe(a.raw.updatedAt));
    const zones: DeliveryZoneRecord[] = rawZones.map((z) => serializeZoneDoc(z.id, z.raw));

    const storefrontById = new Map<string, Record<string, unknown>>();
    for (const d of storefrontsSnap.docs) {
      storefrontById.set(d.id, d.data() as Record<string, unknown>);
    }

    const zoneStatsByMerchant = new Map<
      string,
      { total: number; active: number; needsConfig: number }
    >();
    for (const z of zones) {
      const stats = zoneStatsByMerchant.get(z.merchantId) ?? {
        total: 0,
        active: 0,
        needsConfig: 0,
      };
      stats.total += 1;
      if (z.isActive && z.configurationStatus === "CONFIGURED") {
        stats.active += 1;
      }
      if (z.configurationStatus === "NEEDS_CONFIGURATION") {
        stats.needsConfig += 1;
      }
      zoneStatsByMerchant.set(z.merchantId, stats);
    }

    const branches: ZoneBranchSummaryDTO[] = merchantsSnap.docs
      .filter((d) => !filterMerchantId || d.id === filterMerchantId)
      .map((d) => {
        const m = d.data() as Record<string, unknown>;
        const sf = storefrontById.get(d.id);
        const stats = zoneStatsByMerchant.get(d.id) ?? {
          total: 0,
          active: 0,
          needsConfig: 0,
        };
        const onboardingStatus =
          typeof m.onboardingStatus === "string" ? m.onboardingStatus : "UNKNOWN";
        const geoCheck = m.geoFence != null ? validateGeoFence(m.geoFence) : null;
        const hasLegacyGeoFence = Boolean(geoCheck && geoCheck.ok && geoCheck.value);
        const hasDesignatedLegacyPincodes =
          Array.isArray(m.serviceablePincodes) &&
          m.serviceablePincodes.some((p) => isValidIndianPincode(p));

        return {
          merchantId: d.id,
          name: typeof sf?.name === "string" && sf.name.trim() ? sf.name.trim() : d.id,
          city: typeof sf?.city === "string" ? sf.city : "",
          slug: typeof sf?.slug === "string" ? sf.slug : "",
          onboardingStatus,
          isOnline: sf?.isOnline === true,
          isFrozen: m.isFrozen === true,
          totalZones: stats.total,
          activeZones: stats.active,
          needsConfigurationZones: stats.needsConfig,
          requiresConfiguration:
            (onboardingStatus === "LIVE" && stats.active === 0) || stats.needsConfig > 0,
          hasLegacyGeoFence,
          hasDesignatedLegacyPincodes,
        };
      })
      .sort((a, b) => {
        // Surface unconfigured LIVE branches first
        const aUrgent = a.onboardingStatus === "LIVE" && a.activeZones === 0 ? 1 : 0;
        const bUrgent = b.onboardingStatus === "LIVE" && b.activeZones === 0 ? 1 : 0;
        if (bUrgent !== aUrgent) return bUrgent - aUrgent;
        return a.name.localeCompare(b.name);
      });

    return jsonNoStore({ success: true, zones, branches });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return jsonNoStore({ error: message }, { status });
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonNoStore({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return jsonNoStore({ error: "Request body must be a JSON object" }, { status: 400 });
    }

    const body = rawBody as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action.trim() : "";

    getAdminApp();
    const db = getFirestore();

    // --------------------------------------------------------
    // Action 1: upsert_zone
    // --------------------------------------------------------
    if (action === "upsert_zone") {
      const zoneInput =
        body.zone && typeof body.zone === "object" && !Array.isArray(body.zone)
          ? (body.zone as Record<string, unknown>)
          : body;

      const validated = validateDeliveryZonePayload(zoneInput);
      if (!validated.ok) {
        return jsonNoStore(
          { error: validated.error, code: validated.code },
          { status: 400 }
        );
      }

      const payload = validated.value;
      if (!isValidMerchantId(payload.merchantId)) {
        return jsonNoStore(
          { error: "Valid merchantId is required", code: "INVALID_MERCHANT_ID" },
          { status: 400 }
        );
      }

      const merchantRef = db.collection("merchants").doc(payload.merchantId);
      const storefrontRef = db.collection("storefronts").doc(payload.merchantId);
      const zoneRef = db.collection("deliveryZones").doc(payload.zoneId);

      const txResult = await db.runTransaction(async (tx) => {
        const [merchantSnap, storefrontSnap, existingZoneSnap] = await Promise.all([
          tx.get(merchantRef),
          tx.get(storefrontRef),
          tx.get(zoneRef),
        ]);

        if (!merchantSnap.exists || !storefrontSnap.exists) {
          return { kind: "merchant_not_found" as const };
        }

        const existingData = existingZoneSnap.exists
          ? (existingZoneSnap.data() as Record<string, unknown>)
          : null;

        if (
          existingData &&
          typeof existingData.merchantId === "string" &&
          existingData.merchantId !== payload.merchantId
        ) {
          return {
            kind: "ownership_conflict" as const,
            existingMerchantId: existingData.merchantId,
          };
        }

        const docToWrite: Record<string, unknown> = {
          zoneId: payload.zoneId,
          merchantId: payload.merchantId,
          name: payload.name,
          city: payload.city,
          isActive: payload.isActive,
          priority: payload.priority,
          geoFence: payload.geoFence,
          serviceablePincodes: payload.serviceablePincodes,
          configurationStatus: payload.configurationStatus,
          source: "admin",
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: admin.uid,
        };

        if (!existingZoneSnap.exists) {
          docToWrite.createdAt = FieldValue.serverTimestamp();
          docToWrite.createdBy = admin.uid;
          tx.set(zoneRef, docToWrite);
        } else {
          tx.set(zoneRef, docToWrite, { merge: true });
        }

        return {
          kind: "saved" as const,
          created: !existingZoneSnap.exists,
          beforeState: existingData,
        };
      });

      if (txResult.kind === "merchant_not_found") {
        return jsonNoStore(
          { error: "Target merchant branch or storefront does not exist" },
          { status: 404 }
        );
      }

      if (txResult.kind === "ownership_conflict") {
        return jsonNoStore(
          {
            error: `Zone ID '${payload.zoneId}' already belongs to merchant '${txResult.existingMerchantId}'`,
            code: "ZONE_OWNERSHIP_CONFLICT",
          },
          { status: 409 }
        );
      }

      invalidateZoneCache();

      await writeAuditLog({
        actorUid: admin.uid,
        action: txResult.created ? "admin.delivery-zones.create" : "admin.delivery-zones.update",
        targetPath: `deliveryZones/${payload.zoneId}`,
        beforeState: txResult.beforeState,
        afterState: {
          zoneId: payload.zoneId,
          merchantId: payload.merchantId,
          name: payload.name,
          city: payload.city,
          isActive: payload.isActive,
          priority: payload.priority,
          geoFence: payload.geoFence,
          serviceablePincodes: payload.serviceablePincodes,
          configurationStatus: payload.configurationStatus,
        },
      });

      return jsonNoStore({
        success: true,
        created: txResult.created,
        zone: payload,
      });
    }

    // --------------------------------------------------------
    // Action 2: toggle_active
    // --------------------------------------------------------
    if (action === "toggle_active") {
      const zoneId = typeof body.zoneId === "string" ? body.zoneId.trim() : "";
      const isActive = body.isActive;

      if (!isValidZoneId(zoneId)) {
        return jsonNoStore({ error: "Valid zoneId is required" }, { status: 400 });
      }
      if (typeof isActive !== "boolean") {
        return jsonNoStore({ error: "isActive must be a boolean" }, { status: 400 });
      }

      const zoneRef = db.collection("deliveryZones").doc(zoneId);
      const txResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(zoneRef);
        if (!snap.exists) {
          return { kind: "not_found" as const };
        }
        const data = snap.data() as Record<string, unknown>;
        const geoCheck = data.geoFence != null ? validateGeoFence(data.geoFence) : null;
        const geoFence = geoCheck && geoCheck.ok ? geoCheck.value : null;
        const pincodes = Array.isArray(data.serviceablePincodes)
          ? data.serviceablePincodes.filter((p): p is string => typeof p === "string")
          : [];
        const usable = hasUsableCoverage(geoFence, pincodes);

        if (isActive && !usable) {
          return { kind: "coverage_required" as const };
        }

        const configurationStatus = deriveConfigurationStatus(geoFence, pincodes);
        tx.update(zoneRef, {
          isActive,
          configurationStatus,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: admin.uid,
        });

        return {
          kind: "updated" as const,
          merchantId: typeof data.merchantId === "string" ? data.merchantId : "",
          previousIsActive: data.isActive === true,
          configurationStatus,
        };
      });

      if (txResult.kind === "not_found") {
        return jsonNoStore({ error: "Delivery zone not found" }, { status: 404 });
      }
      if (txResult.kind === "coverage_required") {
        return jsonNoStore(
          {
            error:
              "Cannot activate zone without valid coverage: add at least one valid 6-digit pincode or valid GeoFence first",
            code: "COVERAGE_REQUIRED_FOR_ACTIVE",
          },
          { status: 400 }
        );
      }

      invalidateZoneCache();

      await writeAuditLog({
        actorUid: admin.uid,
        action: "admin.delivery-zones.toggle-active",
        targetPath: `deliveryZones/${zoneId}`,
        beforeState: { isActive: txResult.previousIsActive },
        afterState: {
          isActive,
          merchantId: txResult.merchantId,
          configurationStatus: txResult.configurationStatus,
        },
      });

      return jsonNoStore({
        success: true,
        zoneId,
        isActive,
        configurationStatus: txResult.configurationStatus,
      });
    }

    // --------------------------------------------------------
    // Action 3: delete_zone
    // --------------------------------------------------------
    if (action === "delete_zone") {
      const zoneId = typeof body.zoneId === "string" ? body.zoneId.trim() : "";
      if (!isValidZoneId(zoneId)) {
        return jsonNoStore({ error: "Valid zoneId is required" }, { status: 400 });
      }

      const zoneRef = db.collection("deliveryZones").doc(zoneId);
      const txResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(zoneRef);
        if (!snap.exists) {
          return { kind: "not_found" as const };
        }
        const beforeState = snap.data() as Record<string, unknown>;
        tx.delete(zoneRef);
        return { kind: "deleted" as const, beforeState };
      });

      if (txResult.kind === "not_found") {
        return jsonNoStore({ error: "Delivery zone not found" }, { status: 404 });
      }

      invalidateZoneCache();

      await writeAuditLog({
        actorUid: admin.uid,
        action: "admin.delivery-zones.delete",
        targetPath: `deliveryZones/${zoneId}`,
        beforeState: txResult.beforeState,
        afterState: null,
      });

      return jsonNoStore({ success: true, zoneId });
    }

    // --------------------------------------------------------
    // Action 4: import_legacy_geofences (Safe & Idempotent — Section 4.4)
    // --------------------------------------------------------
    if (action === "import_legacy_geofences") {
      const dryRun = body.dryRun !== false;

      const [merchantsSnap, storefrontsSnap, existingZonesSnap] = await Promise.all([
        db.collection("merchants").limit(200).get(),
        db.collection("storefronts").limit(200).get(),
        db.collection("deliveryZones").limit(500).get(),
      ]);

      const storefrontById = new Map<string, LegacyStorefrontInput>();
      for (const d of storefrontsSnap.docs) {
        const data = d.data() as Record<string, unknown>;
        storefrontById.set(d.id, { name: data.name, city: data.city });
      }

      const existingMerchantsWithZone = new Set<string>();
      for (const d of existingZonesSnap.docs) {
        const mId = d.data()?.merchantId;
        if (typeof mId === "string" && mId.trim()) {
          existingMerchantsWithZone.add(mId.trim());
        }
      }

      const outcomes: LegacyMigrationMerchantOutcome[] = [];
      let createdCount = 0;

      for (const mDoc of merchantsSnap.docs) {
        const mData = mDoc.data() as Record<string, unknown>;
        const merchantInput: LegacyMerchantInput = {
          merchantId: mDoc.id,
          onboardingStatus: mData.onboardingStatus,
          geoFence: mData.geoFence,
          billing:
            mData.billing && typeof mData.billing === "object"
              ? (mData.billing as LegacyMerchantInput["billing"])
              : null,
          serviceablePincodes: mData.serviceablePincodes,
        };

        const plan = planLegacyZoneMigrationForMerchant({
          merchant: merchantInput,
          storefront: storefrontById.get(mDoc.id) ?? null,
          hasExistingZone: existingMerchantsWithZone.has(mDoc.id),
        });

        if (!dryRun && plan.shouldCreate && plan.zoneDoc) {
          const targetZoneRef = db.collection("deliveryZones").doc(plan.zoneDoc.zoneId);
          const didCreate = await db.runTransaction(async (tx) => {
            const existingSnap = await tx.get(targetZoneRef);
            if (existingSnap.exists) {
              return false;
            }
            tx.set(targetZoneRef, {
              ...plan.zoneDoc,
              createdAt: FieldValue.serverTimestamp(),
              createdBy: admin.uid,
              updatedAt: FieldValue.serverTimestamp(),
              updatedBy: admin.uid,
            });
            return true;
          });

          if (didCreate) {
            createdCount += 1;
            outcomes.push(plan.outcome);
          } else {
            outcomes.push({
              ...plan.outcome,
              outcome: "SKIPPED_EXISTING",
              isActive: false,
              notes: ["Zone document already exists; skipped to avoid overwriting."],
            });
          }
        } else {
          outcomes.push(plan.outcome);
        }
      }

      const summary = {
        totalMerchantsScanned: outcomes.length,
        createdCount: dryRun ? 0 : createdCount,
        plannedCreateCount: outcomes.filter((o) => o.outcome !== "SKIPPED_EXISTING").length,
        migratedActive: outcomes.filter((o) => o.outcome === "MIGRATED_ACTIVE").length,
        migratedInactiveNonLive: outcomes.filter(
          (o) => o.outcome === "MIGRATED_INACTIVE_NON_LIVE"
        ).length,
        needsConfiguration: outcomes.filter(
          (o) =>
            o.outcome === "MIGRATED_NEEDS_CONFIGURATION" ||
            o.outcome === "MIGRATED_MALFORMED_NEEDS_CONFIGURATION"
        ).length,
        skippedExisting: outcomes.filter((o) => o.outcome === "SKIPPED_EXISTING").length,
      };

      if (!dryRun) {
        if (createdCount > 0) {
          invalidateZoneCache();
        }
        await writeAuditLog({
          actorUid: admin.uid,
          action: "admin.delivery-zones.migrate-legacy",
          targetPath: "deliveryZones",
          beforeState: null,
          afterState: {
            dryRun: false,
            summary,
            outcomes,
          },
        });
      }

      return jsonNoStore({
        success: true,
        dryRun,
        summary,
        outcomes,
      });
    }

    return jsonNoStore(
      {
        error:
          "Invalid action. Supported actions: upsert_zone, toggle_active, delete_zone, import_legacy_geofences",
      },
      { status: 400 }
    );
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Delivery zones API error:", err);
    return jsonNoStore({ error: message }, { status });
  }
}
