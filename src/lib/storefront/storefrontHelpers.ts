export interface FeaturedSectionRecord {
  id: string;
  name: string;
  sectionType: string;
  itemIds: string[];
  isActive?: boolean;
  priority?: number;
}

export interface PlatformLayoutDefaults {
  bannersEnabled?: boolean;
  couponsEnabled?: boolean;
  featuredEnabled?: boolean;
}

export interface StorefrontLayoutConfig {
  showHeroBanner?: boolean;
  showSearch?: boolean;
  showCouponSlot?: boolean;
  showFeaturedSection?: boolean;
  showCategories?: boolean;
  showMenu?: boolean;
  showReviews?: boolean;
}

const SECTION_TYPE_BADGE_MAP: Record<string, string> = {
  best_seller: "Bestseller",
  chefs_recommendation: "Chef's Pick",
  todays_special: "Today's Special",
  trending: "Trending",
};

const SECTION_TYPE_PRECEDENCE: Record<string, number> = {
  best_seller: 1,
  chefs_recommendation: 2,
  todays_special: 3,
  trending: 4,
};

/**
 * OWNER-D2 locked badge mapping derived strictly from FeaturedSection.sectionType.
 * Returns null for "custom" or any unrecognized section type.
 */
export function getFeaturedBadgeLabel(sectionType: unknown): string | null {
  if (typeof sectionType !== "string") return null;
  return SECTION_TYPE_BADGE_MAP[sectionType] ?? null;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Deterministically resolves at most 1 badge label per dish ID from active
 * FeaturedSection records using only confirmed schema fields:
 * 1) priority descending, 2) sectionType precedence, 3) id ascending.
 */
export function resolveDishBadgeMap(
  sections: ReadonlyArray<FeaturedSectionRecord>
): Record<string, string> {
  const eligible = sections
    .filter(
      (section) =>
        section.isActive !== false &&
        Array.isArray(section.itemIds) &&
        getFeaturedBadgeLabel(section.sectionType) !== null
    )
    .slice()
    .sort((a, b) => {
      const priorityDiff = toFiniteNumber(b.priority, 0) - toFiniteNumber(a.priority, 0);
      if (priorityDiff !== 0) return priorityDiff;

      const rankA = SECTION_TYPE_PRECEDENCE[a.sectionType] ?? 99;
      const rankB = SECTION_TYPE_PRECEDENCE[b.sectionType] ?? 99;
      if (rankA !== rankB) return rankA - rankB;

      return String(a.id).localeCompare(String(b.id));
    });

  const badgeMap: Record<string, string> = {};
  for (const section of eligible) {
    const label = getFeaturedBadgeLabel(section.sectionType);
    if (!label) continue;
    for (const itemId of section.itemIds) {
      if (typeof itemId === "string" && itemId && !(itemId in badgeMap)) {
        badgeMap[itemId] = label;
      }
    }
  }
  return badgeMap;
}

/**
 * Merges merchant layoutConfig overrides with platform marketing defaults and
 * built-in defaults (merchant override -> platform default -> true).
 */
export function mergeStorefrontLayoutConfig(
  merchantLayoutConfig?: StorefrontLayoutConfig | null,
  platformDefaults?: PlatformLayoutDefaults | null
): Required<StorefrontLayoutConfig> {
  return {
    showHeroBanner:
      merchantLayoutConfig?.showHeroBanner ?? platformDefaults?.bannersEnabled ?? true,
    showSearch: merchantLayoutConfig?.showSearch ?? true,
    showCouponSlot:
      merchantLayoutConfig?.showCouponSlot ?? platformDefaults?.couponsEnabled ?? true,
    showFeaturedSection:
      merchantLayoutConfig?.showFeaturedSection ?? platformDefaults?.featuredEnabled ?? true,
    showCategories: merchantLayoutConfig?.showCategories ?? true,
    showMenu: merchantLayoutConfig?.showMenu ?? true,
    showReviews: merchantLayoutConfig?.showReviews ?? true,
  };
}

/**
 * Merges a live Firestore storefront snapshot without wiping SSR-resolved
 * platform layout defaults or losing merchantId/rating fields.
 */
export function mergeLiveStorefrontSnapshot<
  T extends {
    id?: string;
    merchantId: string;
    averageRating?: number;
    reviewCount?: number;
    layoutConfig?: StorefrontLayoutConfig;
  },
>(
  prev: T | null,
  snapshotId: string,
  snapshotData: Record<string, unknown>,
  platformDefaults?: PlatformLayoutDefaults | null
): T {
  const rawLayout =
    snapshotData.layoutConfig &&
    typeof snapshotData.layoutConfig === "object" &&
    !Array.isArray(snapshotData.layoutConfig)
      ? (snapshotData.layoutConfig as StorefrontLayoutConfig)
      : undefined;

  const mergedLayout = mergeStorefrontLayoutConfig(rawLayout, platformDefaults);

  return {
    ...(prev ?? {}),
    ...(snapshotData as Partial<T>),
    id: snapshotId,
    merchantId:
      typeof snapshotData.merchantId === "string" && snapshotData.merchantId.trim()
        ? snapshotData.merchantId
        : prev?.merchantId || snapshotId,
    averageRating:
      typeof snapshotData.averageRating === "number"
        ? snapshotData.averageRating
        : prev?.averageRating,
    reviewCount:
      typeof snapshotData.reviewCount === "number"
        ? snapshotData.reviewCount
        : prev?.reviewCount,
    layoutConfig: mergedLayout,
  } as T;
}

/**
 * Safely sorts menu items by numeric sortOrder without NaN corruption when
 * sortOrder is undefined, null, or non-numeric.
 */
export function sortMenuItemsByOrder<T extends { sortOrder?: unknown }>(
  items: ReadonlyArray<T>
): T[] {
  return items
    .slice()
    .sort((a, b) => toFiniteNumber(a.sortOrder, 0) - toFiniteNumber(b.sortOrder, 0));
}

export function isBannerActivationKey(key: string): boolean {
  return key === "Enter" || key === " ";
}
