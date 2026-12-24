// ============================================================
// SERVER-SIDE DELIVERY ZONE LOADER & 30s IN-MEMORY TTL CACHE
// Step 2 — Batch 2: Public Branch Resolution & Browse-Only Preview
// Reads active deliveryZones + linked merchants/storefronts via Admin SDK.
// Never returns Admin SDK objects or private merchant fields to callers.
// ============================================================

import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import type { DeliveryZoneRecord } from "./types";
import {
  DEFAULT_ZONE_PRIORITY,
  deriveConfigurationStatus,
  hasUsableCoverage,
  validateGeoFence,
  type ResolvableBranchMetadata,
} from "./zoneResolver";

export const ZONE_CACHE_TTL_MS = 30_000;

export interface ActiveZonesSnapshot {
  zones: DeliveryZoneRecord[];
  branchesByMerchantId: Map<string, ResolvableBranchMetadata>;
  loadedAtMs: number;
}

export interface PreviewBranchDTO {
  merchantId: string;
  branchName: string;
  slug: string;
  city: string;
  isOnline: boolean;
}

let cachedSnapshot: ActiveZonesSnapshot | null = null;
let inFlightLoad: Promise<ActiveZonesSnapshot> | null = null;
let cacheGeneration = 0;

/**
 * Invalidates the process-local 30s active-zone snapshot cache.
 * Must be called strictly AFTER a successful committed mutation to deliveryZones.
 * Incrementing cacheGeneration ensures any concurrent in-flight load started before
 * this invalidation cannot repopulate stale data once it resolves.
 */
export function invalidateZoneCache(): void {
  cacheGeneration += 1;
  cachedSnapshot = null;
  inFlightLoad = null;
}

function parseZoneDoc(id: string, data: Record<string, unknown>): DeliveryZoneRecord {
  const geoCheck = data.geoFence != null ? validateGeoFence(data.geoFence) : null;
  const geoFence = geoCheck && geoCheck.ok ? geoCheck.value : null;
  const serviceablePincodes = Array.isArray(data.serviceablePincodes)
    ? data.serviceablePincodes.filter((p): p is string => typeof p === "string")
    : [];
  const configurationStatus =
    data.configurationStatus === "CONFIGURED" ||
    data.configurationStatus === "NEEDS_CONFIGURATION"
      ? data.configurationStatus
      : deriveConfigurationStatus(geoFence, serviceablePincodes);
  const source =
    data.source === "admin" ||
    data.source === "legacy_migration" ||
    data.source === "seed"
      ? data.source
      : "admin";

  return {
    zoneId: typeof data.zoneId === "string" && data.zoneId.trim() ? data.zoneId.trim() : id,
    merchantId: typeof data.merchantId === "string" ? data.merchantId.trim() : "",
    name: typeof data.name === "string" && data.name.trim() ? data.name.trim() : id,
    city: typeof data.city === "string" ? data.city.trim() : "",
    isActive: data.isActive === true,
    priority:
      typeof data.priority === "number" && Number.isFinite(data.priority)
        ? data.priority
        : DEFAULT_ZONE_PRIORITY,
    geoFence,
    serviceablePincodes,
    configurationStatus,
    source,
  };
}

async function fetchActiveZonesSnapshotFromFirestore(): Promise<ActiveZonesSnapshot> {
  getAdminApp();
  const db = getFirestore();

  const [zonesSnap, merchantsSnap, storefrontsSnap] = await Promise.all([
    db
      .collection("deliveryZones")
      .where("isActive", "==", true)
      .orderBy("priority", "desc")
      .limit(500)
      .get(),
    db.collection("merchants").limit(200).get(),
    db.collection("storefronts").limit(200).get(),
  ]);

  const zones: DeliveryZoneRecord[] = zonesSnap.docs.map((doc) =>
    parseZoneDoc(doc.id, (doc.data() ?? {}) as Record<string, unknown>)
  );

  const storefrontById = new Map<string, Record<string, unknown>>();
  for (const doc of storefrontsSnap.docs) {
    storefrontById.set(doc.id, (doc.data() ?? {}) as Record<string, unknown>);
  }

  const branchesByMerchantId = new Map<string, ResolvableBranchMetadata>();
  for (const mDoc of merchantsSnap.docs) {
    const m = (mDoc.data() ?? {}) as Record<string, unknown>;
    const sf = storefrontById.get(mDoc.id);
    if (!sf) continue;

    // Strict projection: keep ONLY non-sensitive resolution metadata.
    // Never retain billing, FSSAI, GST, razorpayAccountId, or minimumProfitFloor.
    const branchName =
      typeof sf.name === "string" && sf.name.trim() ? sf.name.trim() : mDoc.id;
    const slug = typeof sf.slug === "string" ? sf.slug.trim() : "";
    const city = typeof sf.city === "string" ? sf.city.trim() : "";

    branchesByMerchantId.set(mDoc.id, {
      merchantId: mDoc.id,
      branchName,
      slug,
      city,
      isOnline: sf.isOnline === true,
      merchantOnboardingStatus:
        typeof m.onboardingStatus === "string" ? m.onboardingStatus : "UNKNOWN",
      storefrontOnboardingStatus:
        typeof sf.onboardingStatus === "string" ? sf.onboardingStatus : "UNKNOWN",
      isFrozen: m.isFrozen === true,
      deletedAt: m.deletedAt ?? null,
    });
  }

  return {
    zones,
    branchesByMerchantId,
    loadedAtMs: Date.now(),
  };
}

/**
 * Returns the cached active delivery zones and public-safe branch resolution metadata.
 * Refreshes at most once per 30 seconds (ZONE_CACHE_TTL_MS), coalescing concurrent cold loads.
 */
export async function getActiveZonesSnapshot(
  nowMs: number = Date.now()
): Promise<ActiveZonesSnapshot> {
  if (cachedSnapshot && nowMs - cachedSnapshot.loadedAtMs < ZONE_CACHE_TTL_MS) {
    return cachedSnapshot;
  }

  if (inFlightLoad) {
    return inFlightLoad;
  }

  const loadGen = cacheGeneration;
  const loadPromise = fetchActiveZonesSnapshotFromFirestore()
    .then((snapshot) => {
      if (cacheGeneration === loadGen) {
        cachedSnapshot = snapshot;
      }
      return snapshot;
    })
    .finally(() => {
      if (inFlightLoad === loadPromise) {
        inFlightLoad = null;
      }
    });

  inFlightLoad = loadPromise;
  return loadPromise;
}

/**
 * Returns the highest-priority LIVE & online storefront summary for D3 browse-only preview.
 * Strictly returns public-safe PreviewBranchDTO fields only.
 */
export async function getPreviewBranchSummary(
  nowMs: number = Date.now()
): Promise<PreviewBranchDTO | null> {
  const snapshot = await getActiveZonesSnapshot(nowMs);

  const liveOnlineBranches = Array.from(snapshot.branchesByMerchantId.values()).filter(
    (b) =>
      b.merchantOnboardingStatus === "LIVE" &&
      b.storefrontOnboardingStatus === "LIVE" &&
      b.isOnline === true &&
      b.isFrozen !== true &&
      !b.deletedAt
  );

  if (liveOnlineBranches.length === 0) {
    return null;
  }

  // Compute max active usable zone priority per branch so the flagship configured branch wins.
  const maxPriorityByMerchant = new Map<string, number>();
  for (const zone of snapshot.zones) {
    if (zone.isActive !== true) continue;
    if (!hasUsableCoverage(zone.geoFence, zone.serviceablePincodes)) continue;
    const prev = maxPriorityByMerchant.get(zone.merchantId);
    if (prev === undefined || zone.priority > prev) {
      maxPriorityByMerchant.set(zone.merchantId, zone.priority);
    }
  }

  liveOnlineBranches.sort((a, b) => {
    const aHasZone = maxPriorityByMerchant.has(a.merchantId) ? 1 : 0;
    const bHasZone = maxPriorityByMerchant.has(b.merchantId) ? 1 : 0;
    if (bHasZone !== aHasZone) return bHasZone - aHasZone;

    const aPrio = maxPriorityByMerchant.get(a.merchantId) ?? -1;
    const bPrio = maxPriorityByMerchant.get(b.merchantId) ?? -1;
    if (bPrio !== aPrio) return bPrio - aPrio;

    const nameDiff = a.branchName.localeCompare(b.branchName);
    if (nameDiff !== 0) return nameDiff;

    return a.merchantId.localeCompare(b.merchantId);
  });

  const winner = liveOnlineBranches[0];
  return {
    merchantId: winner.merchantId,
    branchName: winner.branchName,
    slug: winner.slug,
    city: winner.city,
    isOnline: true,
  };
}
