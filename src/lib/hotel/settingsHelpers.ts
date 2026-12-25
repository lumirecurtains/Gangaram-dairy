// ============================================================
// HOTEL BRANCH SETTINGS & STOREFRONT LAYOUT CONFIG HELPERS
// Strictly allowlists the 7 boolean storefronts/{merchantId}.layoutConfig keys.
// ============================================================

import {
  mergeStorefrontLayoutConfig,
  type StorefrontLayoutConfig,
} from "@/lib/storefront/storefrontHelpers";

export const ALLOWED_LAYOUT_CONFIG_KEYS = [
  "showHeroBanner",
  "showSearch",
  "showCouponSlot",
  "showFeaturedSection",
  "showCategories",
  "showMenu",
  "showReviews",
] as const;

export type LayoutConfigKey = (typeof ALLOWED_LAYOUT_CONFIG_KEYS)[number];

const ALLOWED_KEY_SET = new Set<string>(ALLOWED_LAYOUT_CONFIG_KEYS);

export interface LayoutConfigFieldMeta {
  key: LayoutConfigKey;
  label: string;
  description: string;
}

export const LAYOUT_CONFIG_FIELDS: ReadonlyArray<LayoutConfigFieldMeta> = [
  {
    key: "showHeroBanner",
    label: "Hero Banner",
    description: "Display your branch banner, rating, and status at the top of the storefront.",
  },
  {
    key: "showSearch",
    label: "Menu Search Bar",
    description: "Allow customers to search dishes inside your branch menu.",
  },
  {
    key: "showCouponSlot",
    label: "Coupon Slot",
    description: "Show active branch promo codes and savings banners.",
  },
  {
    key: "showFeaturedSection",
    label: "Featured Sections",
    description: "Highlight Bestsellers, Chef's Picks, and Today's Specials above the menu.",
  },
  {
    key: "showCategories",
    label: "Category Tabs",
    description: "Show horizontal category tabs to jump quickly between menu sections.",
  },
  {
    key: "showMenu",
    label: "Menu Catalogue",
    description: "Display the categorized dish grid for ordering.",
  },
  {
    key: "showReviews",
    label: "Customer Reviews",
    description: "Show approved customer ratings and feedback on your storefront.",
  },
];

export type LayoutConfigValidationResult =
  | { ok: true; patch: Partial<Record<LayoutConfigKey, boolean>> }
  | { ok: false; error: string };

/**
 * Strictly validates a layoutConfig update payload against the 7 allowlisted
 * boolean keys. Rejects unknown keys, non-boolean values, and empty objects.
 */
export function validateLayoutConfigPatch(raw: unknown): LayoutConfigValidationResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "layoutConfig must be a JSON object" };
  }

  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0) {
    return { ok: false, error: "layoutConfig must include at least one valid toggle" };
  }

  const unknownKeys = keys.filter((k) => !ALLOWED_KEY_SET.has(k));
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      error: `Unknown layoutConfig key(s): ${unknownKeys.join(", ")}`,
    };
  }

  const patch: Partial<Record<LayoutConfigKey, boolean>> = {};
  for (const key of keys as LayoutConfigKey[]) {
    if (typeof record[key] !== "boolean") {
      return {
        ok: false,
        error: `layoutConfig.${key} must be a boolean`,
      };
    }
    patch[key] = record[key] as boolean;
  }

  return { ok: true, patch };
}

export function normalizeBranchLayoutConfig(
  raw: unknown
): Required<StorefrontLayoutConfig> {
  const existing =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as StorefrontLayoutConfig)
      : undefined;
  return mergeStorefrontLayoutConfig(existing, null);
}
