import {
  MEASURE_UNIT_MAX_LENGTH,
  parseMeasureUnit,
  resolveItemMeasure,
} from "@/lib/storefront/culinaryMetadata";

export const MAX_MENU_NAME_LENGTH = 120;
export const MAX_MENU_CATEGORY_LENGTH = 80;
export const MAX_MENU_IMAGE_URL_LENGTH = 1024;

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export interface ValidatedCreateMenuItem {
  name: string;
  category: string;
  description: string;
  ourPrice: number;
  baseCost: number;
  hotelProfit: number;
  aggregatorPrice: number | null;
  isAvailable: boolean;
  veg: boolean;
  sortOrder: number;
  imageUrl: string;
  measureUnit: string | null;
}

export type ValidatedUpdateMenuItem = Partial<ValidatedCreateMenuItem>;

/**
 * Validates an optional menu item measureUnit:
 * - undefined, null, or blank whitespace -> valid null
 * - valid parseMeasureUnit string <= 24 chars -> canonical formatted unit
 * - anything else -> failure error
 */
export function validateMenuMeasureUnit(
  raw: unknown
): ValidationResult<string | null> {
  if (raw === undefined || raw === null) {
    return { ok: true, data: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "measureUnit must be a string" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, data: null };
  }
  if (trimmed.length > MEASURE_UNIT_MAX_LENGTH) {
    return {
      ok: false,
      error: `measureUnit cannot exceed ${MEASURE_UNIT_MAX_LENGTH} characters`,
    };
  }
  if (!parseMeasureUnit(trimmed)) {
    return {
      ok: false,
      error:
        "measureUnit must use a valid unit (examples: 250g, 500ml, 1L, 2 pcs, 1 plate)",
    };
  }
  const canonical = resolveItemMeasure({ measureUnit: trimmed }).formatForQty(1);
  return { ok: true, data: canonical };
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Validates an optional menu item imageUrl:
 * - undefined, null, or empty/whitespace string -> valid ""
 * - non-empty string -> valid https:// URL (<= 1024 chars) with hostname and no embedded credentials
 */
export function validateMenuImageUrl(raw: unknown): ValidationResult<string> {
  if (raw === undefined || raw === null) {
    return { ok: true, data: "" };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "imageUrl must be a string" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, data: "" };
  }
  if (trimmed.length > MAX_MENU_IMAGE_URL_LENGTH) {
    return {
      ok: false,
      error: `imageUrl cannot exceed ${MAX_MENU_IMAGE_URL_LENGTH} characters`,
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "imageUrl must use the https:// protocol" };
    }
    if (!parsed.hostname) {
      return { ok: false, error: "imageUrl must include a valid hostname" };
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return { ok: false, error: "imageUrl must not contain embedded credentials" };
    }
    return { ok: true, data: parsed.toString() };
  } catch {
    return { ok: false, error: "imageUrl must be a valid https:// URL" };
  }
}

/**
 * Generates a trimmed ASCII Firestore document ID slug from item name.
 * Falls back to `item-<uuid>` when non-ASCII or symbol-only names produce an empty slug.
 */
export function generateSafeMenuItemSlug(name: string, uuidOverride?: string): string {
  const baseSlug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (baseSlug.length > 0) {
    return baseSlug;
  }

  const suffix = (uuidOverride ?? crypto.randomUUID())
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 12);
  return `item-${suffix || "dish"}`;
}

/**
 * Strictly validates `create_item` payload.
 * Never trusts client-supplied `hotelProfit`; always computes `ourPrice - baseCost`.
 */
export function validateCreateMenuItem(
  rawItem: unknown
): ValidationResult<ValidatedCreateMenuItem> {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
    return { ok: false, error: "Invalid item data" };
  }

  const item = rawItem as Record<string, unknown>;

  if (typeof item.name !== "string" || !item.name.trim()) {
    return { ok: false, error: "Item name is required" };
  }
  const name = item.name.trim();
  if (name.length > MAX_MENU_NAME_LENGTH) {
    return { ok: false, error: `Item name cannot exceed ${MAX_MENU_NAME_LENGTH} characters` };
  }

  if (typeof item.category !== "string" || !item.category.trim()) {
    return { ok: false, error: "Item category is required" };
  }
  const category = item.category.trim();
  if (category.length > MAX_MENU_CATEGORY_LENGTH) {
    return {
      ok: false,
      error: `Item category cannot exceed ${MAX_MENU_CATEGORY_LENGTH} characters`,
    };
  }

  if (!isFiniteNonNegativeNumber(item.ourPrice)) {
    return { ok: false, error: "ourPrice must be a finite number >= 0" };
  }
  if (!isFiniteNonNegativeNumber(item.baseCost)) {
    return { ok: false, error: "baseCost must be a finite number >= 0" };
  }

  let aggregatorPrice: number | null = null;
  if (item.aggregatorPrice !== undefined && item.aggregatorPrice !== null) {
    if (!isFiniteNonNegativeNumber(item.aggregatorPrice)) {
      return { ok: false, error: "aggregatorPrice must be null or a finite number >= 0" };
    }
    aggregatorPrice = item.aggregatorPrice;
  }

  let isAvailable = true;
  if (item.isAvailable !== undefined) {
    if (typeof item.isAvailable !== "boolean") {
      return { ok: false, error: "isAvailable must be a boolean" };
    }
    isAvailable = item.isAvailable;
  }

  let veg = true;
  if (item.veg !== undefined) {
    if (typeof item.veg !== "boolean") {
      return { ok: false, error: "veg must be a boolean" };
    }
    veg = item.veg;
  }

  let sortOrder = 0;
  if (item.sortOrder !== undefined) {
    if (typeof item.sortOrder !== "number" || !Number.isFinite(item.sortOrder)) {
      return { ok: false, error: "sortOrder must be a finite number" };
    }
    sortOrder = item.sortOrder;
  }

  let description = "";
  if (item.description !== undefined && item.description !== null) {
    if (typeof item.description !== "string") {
      return { ok: false, error: "description must be a string" };
    }
    description = item.description.trim();
  }

  const imageCheck = validateMenuImageUrl(item.imageUrl);
  if (!imageCheck.ok) {
    return imageCheck;
  }

  const measureCheck = validateMenuMeasureUnit(item.measureUnit);
  if (!measureCheck.ok) {
    return measureCheck;
  }

  return {
    ok: true,
    data: {
      name,
      category,
      description,
      ourPrice: item.ourPrice,
      baseCost: item.baseCost,
      hotelProfit: item.ourPrice - item.baseCost,
      aggregatorPrice,
      isAvailable,
      veg,
      sortOrder,
      imageUrl: imageCheck.data,
      measureUnit: measureCheck.data,
    },
  };
}

/**
 * Validates ONLY explicitly supplied fields (`item[key] !== undefined`) on `update_item`.
 * Always strips/ignores client-supplied `hotelProfit`.
 * Recomputes `hotelProfit = ourPrice - baseCost` ONLY when both fields are supplied.
 * Preserves existing `hotelProfit` for availability-only and other partial updates.
 */
export function validateUpdateMenuItem(
  rawItem: unknown
): ValidationResult<ValidatedUpdateMenuItem> {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
    return { ok: false, error: "Invalid item data" };
  }

  const item = rawItem as Record<string, unknown>;
  const update: ValidatedUpdateMenuItem = {};

  if (item.name !== undefined) {
    if (typeof item.name !== "string" || !item.name.trim()) {
      return { ok: false, error: "Item name must be a non-empty string" };
    }
    const name = item.name.trim();
    if (name.length > MAX_MENU_NAME_LENGTH) {
      return { ok: false, error: `Item name cannot exceed ${MAX_MENU_NAME_LENGTH} characters` };
    }
    update.name = name;
  }

  if (item.category !== undefined) {
    if (typeof item.category !== "string" || !item.category.trim()) {
      return { ok: false, error: "Item category must be a non-empty string" };
    }
    const category = item.category.trim();
    if (category.length > MAX_MENU_CATEGORY_LENGTH) {
      return {
        ok: false,
        error: `Item category cannot exceed ${MAX_MENU_CATEGORY_LENGTH} characters`,
      };
    }
    update.category = category;
  }

  if (item.description !== undefined) {
    if (item.description === null) {
      update.description = "";
    } else if (typeof item.description === "string") {
      update.description = item.description.trim();
    } else {
      return { ok: false, error: "description must be a string" };
    }
  }

  if (item.ourPrice !== undefined) {
    if (!isFiniteNonNegativeNumber(item.ourPrice)) {
      return { ok: false, error: "ourPrice must be a finite number >= 0" };
    }
    update.ourPrice = item.ourPrice;
  }

  if (item.baseCost !== undefined) {
    if (!isFiniteNonNegativeNumber(item.baseCost)) {
      return { ok: false, error: "baseCost must be a finite number >= 0" };
    }
    update.baseCost = item.baseCost;
  }

  if (item.aggregatorPrice !== undefined) {
    if (item.aggregatorPrice === null) {
      update.aggregatorPrice = null;
    } else if (isFiniteNonNegativeNumber(item.aggregatorPrice)) {
      update.aggregatorPrice = item.aggregatorPrice;
    } else {
      return { ok: false, error: "aggregatorPrice must be null or a finite number >= 0" };
    }
  }

  if (item.isAvailable !== undefined) {
    if (typeof item.isAvailable !== "boolean") {
      return { ok: false, error: "isAvailable must be a boolean" };
    }
    update.isAvailable = item.isAvailable;
  }

  if (item.veg !== undefined) {
    if (typeof item.veg !== "boolean") {
      return { ok: false, error: "veg must be a boolean" };
    }
    update.veg = item.veg;
  }

  if (item.sortOrder !== undefined) {
    if (typeof item.sortOrder !== "number" || !Number.isFinite(item.sortOrder)) {
      return { ok: false, error: "sortOrder must be a finite number" };
    }
    update.sortOrder = item.sortOrder;
  }

  if (item.imageUrl !== undefined) {
    const imageCheck = validateMenuImageUrl(item.imageUrl);
    if (!imageCheck.ok) {
      return imageCheck;
    }
    update.imageUrl = imageCheck.data;
  }

  if (
    Object.prototype.hasOwnProperty.call(item, "measureUnit") &&
    item.measureUnit !== undefined
  ) {
    const measureCheck = validateMenuMeasureUnit(item.measureUnit);
    if (!measureCheck.ok) {
      return measureCheck;
    }
    update.measureUnit = measureCheck.data;
  }

  if (Object.keys(update).length === 0) {
    return { ok: false, error: "No valid item fields provided for update" };
  }

  // Server-side profit recomputation ONLY when both ourPrice and baseCost are supplied
  if (update.ourPrice !== undefined && update.baseCost !== undefined) {
    update.hotelProfit = update.ourPrice - update.baseCost;
  }

  return { ok: true, data: update };
}
