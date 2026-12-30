// ============================================================
// SERVER-SIDE STOREFRONT LOADER & PUBLIC MENU DTO PROJECTOR
// Stage 5 — Batch 1: Request-scoped React.cache() deduplication
// + strict 10-field PublicMenuItemDTO allowlist for /h/[slug] SSR.
// ============================================================

import * as React from "react";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore } from "firebase-admin/firestore";
import {
  mergeStorefrontLayoutConfig,
  sortMenuItemsByOrder,
  type PlatformLayoutDefaults,
  type StorefrontLayoutConfig,
} from "@/lib/storefront/storefrontHelpers";
import {
  isMerchantPubliclyVisible,
  isMerchantSitemapEligible,
} from "@/lib/seo/sitemapHelper";
import {
  isValidPackingZone,
  toTimestampMs,
  type PackingZone,
  type TasteProfile,
} from "@/lib/storefront/culinaryMetadata";

/**
 * Strict public menu item DTO safe for SSR HTML & RSC flight serialization.
 * Explicitly omits `baseCost`, `hotelProfit`, `margin`, `costPrice`,
 * internal `freshBatchToggledAt`, raw Firestore `Timestamp` objects,
 * and any internal/unknown fields.
 */
export interface PublicMenuItemDTO {
  id: string;
  name: string;
  description: string;
  ourPrice: number;
  aggregatorPrice: number | null;
  category: string;
  imageUrl: string;
  veg: boolean;
  isAvailable: boolean;
  sortOrder: number;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
  tasteProfile?: TasteProfile | null;
  purityNote?: string | null;
  freshBatchAtMs?: number | null;
}

export interface PublicStorefrontSSRData {
  id: string;
  merchantId: string;
  name: string;
  slug: string;
  city: string;
  isOnline: boolean;
  brandColor: string | null;
  cuisine: string | null;
  openingHours: string | null;
  priceForTwo: number | null;
  promoBanner: string | null;
  onboardingStatus: string;
  averageRating?: number;
  reviewCount?: number;
  layoutConfig: Required<StorefrontLayoutConfig>;
}

export interface PublicStorefrontSeoData {
  ogImageUrl: string | null;
  metaTitleOverride: string | null;
  metaDescriptionOverride: string | null;
  canIndex: boolean;
}

export type CachedStorefrontResult =
  | {
      status: "ok";
      storefront: PublicStorefrontSSRData;
      seo: PublicStorefrontSeoData;
      platformConfig: PlatformLayoutDefaults | null;
      menuItems?: PublicMenuItemDTO[];
    }
  | {
      status: "not_found";
      storefront: null;
      seo: null;
      platformConfig: PlatformLayoutDefaults | null;
      menuItems: [];
    }
  | {
      status: "error";
      storefront: null;
      seo: null;
      platformConfig: null;
      menuItems: [];
    };

function sanitizeTasteProfile(raw: unknown): TasteProfile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const sweetSpicy = obj.sweetSpicy;
  const lightFeast = obj.lightFeast;
  if (
    typeof sweetSpicy !== "number" ||
    !Number.isFinite(sweetSpicy) ||
    typeof lightFeast !== "number" ||
    !Number.isFinite(lightFeast)
  ) {
    return null;
  }
  return {
    sweetSpicy: Math.max(0, Math.min(100, Math.round(sweetSpicy))),
    lightFeast: Math.max(0, Math.min(100, Math.round(lightFeast))),
  };
}

/**
 * Pure allowlist projector for public SSR menu items.
 * Returns an object containing ONLY the exact 15 JSON-safe primitive fields.
 */
export function toPublicMenuItemDTO(
  id: string,
  raw: Record<string, unknown>
): PublicMenuItemDTO {
  const rawPrice = raw.ourPrice;
  const rawAggPrice = raw.aggregatorPrice;
  const rawSortOrder = raw.sortOrder;
  const rawMeasureUnit =
    typeof raw.measureUnit === "string" && raw.measureUnit.trim()
      ? raw.measureUnit.trim()
      : null;
  const rawPurityNote =
    typeof raw.purityNote === "string" && raw.purityNote.trim()
      ? raw.purityNote.trim()
      : null;

  return {
    id: String(id),
    name: typeof raw.name === "string" ? raw.name : "",
    description: typeof raw.description === "string" ? raw.description : "",
    ourPrice:
      typeof rawPrice === "number" && Number.isFinite(rawPrice) ? rawPrice : 0,
    aggregatorPrice:
      typeof rawAggPrice === "number" && Number.isFinite(rawAggPrice)
        ? rawAggPrice
        : null,
    category: typeof raw.category === "string" ? raw.category : "",
    imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : "",
    veg: typeof raw.veg === "boolean" ? raw.veg : true,
    isAvailable: raw.isAvailable === true,
    sortOrder:
      typeof rawSortOrder === "number" && Number.isFinite(rawSortOrder)
        ? rawSortOrder
        : 0,
    measureUnit: rawMeasureUnit,
    packingZone: isValidPackingZone(raw.packingZone) ? raw.packingZone : null,
    tasteProfile: sanitizeTasteProfile(raw.tasteProfile),
    purityNote: rawPurityNote,
    freshBatchAtMs: toTimestampMs(raw.freshBatchAt),
  };
}

async function loadStorefrontBySlugUncached(
  slug: string
): Promise<CachedStorefrontResult> {
  let platformConfig: PlatformLayoutDefaults | null = null;

  try {
    getAdminApp();
    const db = getFirestore();

    const [snapshot, platformSnap] = await Promise.all([
      db
        .collection("storefronts")
        .where("slug", "==", slug)
        .where("onboardingStatus", "==", "LIVE")
        .limit(1)
        .get(),
      db.collection("platformSettings").doc("marketing_defaults").get(),
    ]);

    if (platformSnap.exists) {
      const pData = (platformSnap.data() ?? {}) as Record<string, unknown>;
      platformConfig = {
        bannersEnabled:
          typeof pData.bannersEnabled === "boolean"
            ? pData.bannersEnabled
            : undefined,
        couponsEnabled:
          typeof pData.couponsEnabled === "boolean"
            ? pData.couponsEnabled
            : undefined,
        featuredEnabled:
          typeof pData.featuredEnabled === "boolean"
            ? pData.featuredEnabled
            : undefined,
      };
    }

    if (snapshot.empty) {
      return {
        status: "not_found",
        storefront: null,
        seo: null,
        platformConfig,
        menuItems: [],
      };
    }

    const docSnap = snapshot.docs[0];
    const data = (docSnap.data() ?? {}) as Record<string, unknown>;
    const merchantSnap = await db.collection("merchants").doc(docSnap.id).get();
    const merchantData = merchantSnap.exists ? merchantSnap.data() ?? null : null;

    // F-002 visibility guard: LIVE + !isFrozen + !deletedAt MUST pass before loading menus
    if (!isMerchantPubliclyVisible(data, merchantData)) {
      return {
        status: "not_found",
        storefront: null,
        seo: null,
        platformConfig,
        menuItems: [],
      };
    }

    const merchantId =
      typeof data.merchantId === "string" && data.merchantId.trim()
        ? data.merchantId.trim()
        : docSnap.id;

    let menuItems: PublicMenuItemDTO[] | undefined;
    try {
      const menuSnap = await db
        .collection(`merchants/${merchantId}/menus`)
        .limit(500)
        .get();

      menuItems = sortMenuItemsByOrder(
        menuSnap.docs.map((d) =>
          toPublicMenuItemDTO(d.id, (d.data() ?? {}) as Record<string, unknown>)
        )
      );
    } catch {
      // Non-fatal: storefront metadata & shell still render while client onSnapshot loads menu
      menuItems = undefined;
    }

    const rawLayout =
      data.layoutConfig &&
      typeof data.layoutConfig === "object" &&
      !Array.isArray(data.layoutConfig)
        ? (data.layoutConfig as StorefrontLayoutConfig)
        : null;

    const storefront: PublicStorefrontSSRData = {
      id: docSnap.id,
      merchantId,
      name: typeof data.name === "string" ? data.name : "",
      slug: typeof data.slug === "string" ? data.slug : slug,
      city: typeof data.city === "string" ? data.city : "",
      isOnline: data.isOnline === true,
      brandColor: typeof data.brandColor === "string" ? data.brandColor : null,
      cuisine: typeof data.cuisine === "string" ? data.cuisine : null,
      openingHours:
        typeof data.openingHours === "string" ? data.openingHours : null,
      priceForTwo:
        typeof data.priceForTwo === "number" && Number.isFinite(data.priceForTwo)
          ? data.priceForTwo
          : null,
      promoBanner:
        typeof data.promoBanner === "string" ? data.promoBanner : null,
      onboardingStatus:
        typeof data.onboardingStatus === "string"
          ? data.onboardingStatus
          : "LIVE",
      averageRating:
        typeof data.averageRating === "number" ? data.averageRating : undefined,
      reviewCount:
        typeof data.reviewCount === "number" ? data.reviewCount : undefined,
      layoutConfig: mergeStorefrontLayoutConfig(rawLayout, platformConfig),
    };

    const seo: PublicStorefrontSeoData = {
      ogImageUrl: typeof data.ogImageUrl === "string" ? data.ogImageUrl : null,
      metaTitleOverride:
        typeof data.metaTitleOverride === "string"
          ? data.metaTitleOverride
          : null,
      metaDescriptionOverride:
        typeof data.metaDescriptionOverride === "string"
          ? data.metaDescriptionOverride
          : null,
      canIndex:
        isMerchantSitemapEligible(data, merchantData) &&
        data.seoIndexable !== false,
    };

    return {
      status: "ok",
      storefront,
      seo,
      platformConfig,
      menuItems,
    };
  } catch {
    return {
      status: "error",
      storefront: null,
      seo: null,
      platformConfig: null,
      menuItems: [],
    };
  }
}

const wrapCache =
  typeof React.cache === "function"
    ? React.cache
    : <T extends (...args: never[]) => unknown>(fn: T): T => fn;

/**
 * Request-scoped deduplicated storefront + public menu loader shared between
 * generateMetadata() and RestaurantDetailPage() on /h/[slug].
 */
export const getCachedStorefrontBySlug = wrapCache(loadStorefrontBySlugUncached);
