// ============================================================
// PURE ZERO-HARDCODE CULINARY METADATA ENGINE
// Stage 5 (Trendsetter Edition) — Batch 3A
// Zero React imports, zero Firestore SDK imports.
// Safe across SSR, Client, API, Kitchen, Driver & Vitest node.
// ============================================================

export type PackingZone =
  | "mithai_box"
  | "hot_meal"
  | "chilled_dairy"
  | "snack_pouch";

export const PACKING_ZONES: readonly PackingZone[] = [
  "mithai_box",
  "hot_meal",
  "chilled_dairy",
  "snack_pouch",
] as const;

export function isValidPackingZone(value: unknown): value is PackingZone {
  return (
    typeof value === "string" &&
    (PACKING_ZONES as readonly string[]).includes(value)
  );
}

export type CombinedPackingMode =
  | "mithai_velvet_box"
  | "hot_thermal_box"
  | "chilled_dairy_caddy"
  | "eco_snack_pouch"
  | "dual_zone_hamper";

export interface PackingModeMeta {
  mode: CombinedPackingMode;
  title: string;
  shortLabel: string;
  description: string;
}

export interface TasteProfile {
  /** 0 = pure sweet (meetha), 100 = bold spicy/savory (teekha/chatpata) */
  sweetSpicy: number;
  /** 0 = light snack/drink, 100 = hearty full feast/box */
  lightFeast: number;
}

export type NamedUnitSingular =
  | "plate"
  | "bowl"
  | "box"
  | "glass"
  | "cup"
  | "pack"
  | "jar"
  | "tin";

export interface ParsedMeasureUnit {
  kind: "weight_g" | "volume_ml" | "pieces" | "unit_label";
  /** Strictly finite & > 0. Normalized to grams for weight_g, ml for volume_ml. */
  baseAmount: number;
  unitLabel: string;
}

export interface ResolvedItemMeasure {
  kind: "weight_g" | "volume_ml" | "pieces" | "unit_label" | "count";
  baseAmount: number;
  unitLabel: string;
  explicit: boolean;
  /** Single-Measure Rule: formats ONLY ONE clean label ("500g", "1kg", "4 pcs", "2 plates", "2"). */
  formatForQty: (qty: number) => string;
}

export interface HandlingBadge {
  code: "KEEP_FLAT_MITHAI" | "CHILLED" | "HOT_THERMAL" | "CRISPY_VENTED";
  label: string;
}

export interface ServeRitualTip {
  title: string;
  guidance: string;
}

export const MEASURE_UNIT_MAX_LENGTH = 24;
export const FRESH_BATCH_WINDOW_MS = 60 * 60 * 1000; // 60 minutes
export const FRESH_BATCH_FUTURE_SKEW_MS = 5 * 60 * 1000; // 5 minutes
export const CHECKOUT_SURPRISE_DRAFT_KEY = "gangaram_checkout_surprise_draft";

const STRICT_MEASURE_UNIT_REGEX =
  /^(\d+(?:\.\d{1,2})?)\s*(kg|kgs|g|gm|gms|grams?|ml|l|ltr|ltrs|litres?|liters?|pcs?|pieces?|plates?|bowls?|box(?:es)?|glass(?:es)?|cups?|packs?|jars?|tins?)$/i;

const TRAILING_PACK_TOKEN_REGEX = /\s*(?:\(([^()]+)\)|\[([^\[\]]+)\])\s*$/;
const MULTI_UNIT_SEPARATOR_REGEX = /[+&,/]/;
const CELLULAR_GENERATION_REGEX = /^[2345]G$/;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatCleanNumber(value: number): string {
  const rounded = round2(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function clampQty(rawQty: number): number {
  if (typeof rawQty !== "number" || !Number.isFinite(rawQty)) return 1;
  return Math.max(1, Math.floor(rawQty));
}

function normalizeSingularUnit(rawUnit: string): NamedUnitSingular | null {
  const lower = rawUnit.toLowerCase();
  if (lower === "plate" || lower === "plates") return "plate";
  if (lower === "bowl" || lower === "bowls") return "bowl";
  if (lower === "box" || lower === "boxes") return "box";
  if (lower === "glass" || lower === "glasses") return "glass";
  if (lower === "cup" || lower === "cups") return "cup";
  if (lower === "pack" || lower === "packs") return "pack";
  if (lower === "jar" || lower === "jars") return "jar";
  if (lower === "tin" || lower === "tins") return "tin";
  return null;
}

function pluralizeUnitLabel(singular: string, total: number): string {
  if (total === 1) return `1 ${singular}`;
  if (singular === "box" || singular === "glass") {
    return `${total} ${singular}es`;
  }
  return `${total} ${singular}s`;
}

/**
 * Shared strict measure unit parser (imported by menuValidation.ts and storefront).
 * Accepts metric weights/volumes (normalized to g / ml), pieces, and named countable units.
 * Rejects <= 0, non-finite, decimal pieces/containers, or strings > 24 chars.
 */
export function parseMeasureUnit(raw: unknown): ParsedMeasureUnit | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MEASURE_UNIT_MAX_LENGTH) return null;

  const match = trimmed.match(STRICT_MEASURE_UNIT_REGEX);
  if (!match) return null;

  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;

  const unit = match[2].toLowerCase();

  if (unit === "kg" || unit === "kgs") {
    const grams = round2(num * 1000);
    if (!Number.isFinite(grams) || grams <= 0) return null;
    return { kind: "weight_g", baseAmount: grams, unitLabel: "g" };
  }

  if (
    unit === "g" ||
    unit === "gm" ||
    unit === "gms" ||
    unit === "gram" ||
    unit === "grams"
  ) {
    const grams = round2(num);
    if (!Number.isFinite(grams) || grams <= 0) return null;
    return { kind: "weight_g", baseAmount: grams, unitLabel: "g" };
  }

  if (
    unit === "l" ||
    unit === "ltr" ||
    unit === "ltrs" ||
    unit === "litre" ||
    unit === "litres" ||
    unit === "liter" ||
    unit === "liters"
  ) {
    const ml = round2(num * 1000);
    if (!Number.isFinite(ml) || ml <= 0) return null;
    return { kind: "volume_ml", baseAmount: ml, unitLabel: "ml" };
  }

  if (unit === "ml") {
    const ml = round2(num);
    if (!Number.isFinite(ml) || ml <= 0) return null;
    return { kind: "volume_ml", baseAmount: ml, unitLabel: "ml" };
  }

  if (
    unit === "pc" ||
    unit === "pcs" ||
    unit === "piece" ||
    unit === "pieces"
  ) {
    if (!Number.isInteger(num) || num < 1) return null;
    return { kind: "pieces", baseAmount: num, unitLabel: "pcs" };
  }

  const singular = normalizeSingularUnit(unit);
  if (singular) {
    if (!Number.isInteger(num) || num < 1) return null;
    return { kind: "unit_label", baseAmount: num, unitLabel: singular };
  }

  return null;
}

function buildResolvedMeasure(
  parsed: ParsedMeasureUnit,
  explicit: boolean
): ResolvedItemMeasure {
  return {
    kind: parsed.kind,
    baseAmount: parsed.baseAmount,
    unitLabel: parsed.unitLabel,
    explicit,
    formatForQty(rawQty: number): string {
      const q = clampQty(rawQty);
      if (parsed.kind === "weight_g") {
        const totalG = round2(parsed.baseAmount * q);
        if (totalG >= 1000) {
          return `${formatCleanNumber(totalG / 1000)}kg`;
        }
        return `${formatCleanNumber(totalG)}g`;
      }
      if (parsed.kind === "volume_ml") {
        const totalMl = round2(parsed.baseAmount * q);
        if (totalMl >= 1000) {
          return `${formatCleanNumber(totalMl / 1000)}L`;
        }
        return `${formatCleanNumber(totalMl)}ml`;
      }
      if (parsed.kind === "pieces") {
        const totalPcs = parsed.baseAmount * q;
        return `${totalPcs} ${totalPcs === 1 ? "pc" : "pcs"}`;
      }
      const totalUnits = parsed.baseAmount * q;
      return pluralizeUnitLabel(parsed.unitLabel, totalUnits);
    },
  };
}

function parseTrailingPackTokenFromName(name: string): ParsedMeasureUnit | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const match = trimmed.match(TRAILING_PACK_TOKEN_REGEX);
  if (!match) return null;

  const inner = (match[1] ?? match[2] ?? "").trim();
  if (!inner) return null;
  if (MULTI_UNIT_SEPARATOR_REGEX.test(inner)) return null;
  if (CELLULAR_GENERATION_REGEX.test(inner)) return null;

  const parsed = parseMeasureUnit(inner);
  if (!parsed) return null;

  // Guard against bare single-letter tiny gram tokens like "(2g)" or "(5G)" in dish names
  if (
    parsed.kind === "weight_g" &&
    /^\d+(?:\.\d{1,2})?\s*g$/i.test(inner) &&
    parsed.baseAmount < 10
  ) {
    return null;
  }

  return parsed;
}

const DEFAULT_COUNT_MEASURE: ResolvedItemMeasure = {
  kind: "count",
  baseAmount: 1,
  unitLabel: "",
  explicit: false,
  formatForQty(rawQty: number): string {
    return String(clampQty(rawQty));
  },
};

/**
 * Single-Measure Resolver ("Ek Waqt Me Sirf EK Measure"):
 * 1) Explicit admin measureUnit field
 * 2) Single trailing parenthetical/bracketed pack token in name (rejects combos & 2G/3G/4G/5G)
 * 3) Honest count (1, 2, 3...) — never invents fake grams.
 */
export function resolveItemMeasure(input: {
  name?: string | null;
  measureUnit?: string | null;
}): ResolvedItemMeasure {
  if (typeof input.measureUnit === "string" && input.measureUnit.trim()) {
    const explicitParsed = parseMeasureUnit(input.measureUnit);
    if (explicitParsed) {
      return buildResolvedMeasure(explicitParsed, true);
    }
  }

  if (typeof input.name === "string" && input.name.trim()) {
    const fromName = parseTrailingPackTokenFromName(input.name);
    if (fromName) {
      return buildResolvedMeasure(fromName, true);
    }
  }

  return DEFAULT_COUNT_MEASURE;
}

/**
 * Strips matching trailing parenthetical/bracketed pack unit from dish name when
 * displaying alongside the scaled single-measure label so Cart/Ticket never shows
 * duplicate units like "Kaju Katli (250g) · 500g".
 */
export function formatDisplayNameWithMeasure(
  name: string,
  measure: ResolvedItemMeasure,
  qty: number
): { cleanName: string; measureLabel: string } {
  const trimmedName = typeof name === "string" ? name.trim() : "";
  const measureLabel = measure.formatForQty(qty);

  if (!measure.explicit || !trimmedName) {
    return { cleanName: trimmedName, measureLabel };
  }

  const trailingParsed = parseTrailingPackTokenFromName(trimmedName);
  if (trailingParsed && trailingParsed.kind === measure.kind) {
    const stripped = trimmedName.replace(TRAILING_PACK_TOKEN_REGEX, "").trim();
    if (stripped.length > 0) {
      return { cleanName: stripped, measureLabel };
    }
  }

  return { cleanName: trimmedName, measureLabel };
}

// --- Deterministic Compound-Precedence Packing & Handling ---

const CHILLED_DAIRY_KEYWORDS = [
  "milkshake",
  "milk shake",
  "thick shake",
  "shake",
  "lassi",
  "smoothie",
  "thandai",
  "ice cream",
  "sundae",
  "cold coffee",
  "falooda",
  "kulfi",
  "badam milk",
  "kesar milk",
  "buttermilk",
  "chaas",
  "sweet lime",
  "lime soda",
  "nimbu",
  "shikanji",
  "mocktail",
  "cooler",
  "beverage",
  "drink",
  "juice",
] as const;

const SAVORY_SWEET_PHRASE_REGEX =
  /sweet\s*(?:corn|&\s*sour|and\s*sour|chill?i|potato)/g;

const SAVORY_CHILLED_DAIRY_REGEX =
  /salted\s*lassi|namkeen\s*lassi|masala\s*chaas|spicy\s*buttermilk|jeera/;

const CHILLED_MITHAI_KEYWORDS = [
  "rasmalai",
  "ras malai",
  "rabri",
  "rasgulla",
  "sandesh",
  "shrikhand",
] as const;

const MITHAI_BOX_KEYWORDS = [
  "milk cake",
  "kalakand",
  "rasmalai",
  "ras malai",
  "kaju katli",
  "katli",
  "ladoo",
  "laddu",
  "barfi",
  "burfi",
  "gulab jamun",
  "jalebi",
  "peda",
  "halwa",
  "rasgulla",
  "sandesh",
  "soan papdi",
  "rabri",
  "shrikhand",
  "mithai",
  "sweet",
  "dessert",
] as const;

const SNACK_POUCH_KEYWORDS = [
  "samosa",
  "chaat",
  "kachori",
  "tikki",
  "pakora",
  "namkeen",
  "burger",
  "fries",
  "sandwich",
  "roll",
  "momos",
  "pasta",
  "pizza",
  "snack",
] as const;

function matchesAnyKeyword(haystack: string, keywords: readonly string[]): boolean {
  return keywords.some((kw) => haystack.includes(kw));
}

export function resolvePackingZone(item: {
  name?: string | null;
  category?: string | null;
  packingZone?: unknown;
}): PackingZone {
  if (isValidPackingZone(item.packingZone)) {
    return item.packingZone;
  }

  const haystack = `${item.category ?? ""} ${item.name ?? ""}`.toLowerCase();

  // Compound precedence: chilled_dairy BEFORE mithai_box so "Kaju Katli Milkshake" & "Sweet Lime Soda" -> chilled_dairy
  if (matchesAnyKeyword(haystack, CHILLED_DAIRY_KEYWORDS)) {
    return "chilled_dairy";
  }

  // Strip savory culinary "sweet" phrases (e.g. Sweet Corn Soup, Sweet Chilli Potato, Sweet & Sour)
  // so they never misclassify as mithai_box via bare "sweet".
  const mithaiHaystack = haystack.replace(
    SAVORY_SWEET_PHRASE_REGEX,
    "savory_dish"
  );
  if (matchesAnyKeyword(mithaiHaystack, MITHAI_BOX_KEYWORDS)) {
    return "mithai_box";
  }

  if (matchesAnyKeyword(haystack, SNACK_POUCH_KEYWORDS)) {
    return "snack_pouch";
  }

  return "hot_meal";
}

export function resolveCartPackingMode(
  items: ReadonlyArray<{
    name?: string | null;
    category?: string | null;
    packingZone?: unknown;
  }>
): CombinedPackingMode {
  if (!items || items.length === 0) return "hot_thermal_box";

  const zones = new Set<PackingZone>(items.map((item) => resolvePackingZone(item)));
  const hasHot = zones.has("hot_meal") || zones.has("snack_pouch");
  const hasCoolOrMithai = zones.has("mithai_box") || zones.has("chilled_dairy");

  if (hasHot && hasCoolOrMithai) return "dual_zone_hamper";
  if (zones.has("mithai_box") && zones.has("chilled_dairy")) return "dual_zone_hamper";
  if (zones.has("mithai_box")) return "mithai_velvet_box";
  if (zones.has("chilled_dairy")) return "chilled_dairy_caddy";
  if (zones.has("snack_pouch") && !zones.has("hot_meal")) return "eco_snack_pouch";
  return "hot_thermal_box";
}

const PACKING_MODE_META_MAP: Record<CombinedPackingMode, PackingModeMeta> = {
  mithai_velvet_box: {
    mode: "mithai_velvet_box",
    title: "Royal Velvet Mithai Box",
    shortLabel: "Velvet Box",
    description: "Cushioned food-grade mithai box packed flat to preserve delicate garnish.",
  },
  hot_thermal_box: {
    mode: "hot_thermal_box",
    title: "Thermal Meal Box",
    shortLabel: "Thermal Box",
    description: "Heat-retaining sealed meal box keeping curries and breads warm in transit.",
  },
  chilled_dairy_caddy: {
    mode: "chilled_dairy_caddy",
    title: "Chilled Insulated Dairy Caddy",
    shortLabel: "Chilled Caddy",
    description: "Spill-safe upright chilled caddy for fresh dairy drinks and cold desserts.",
  },
  eco_snack_pouch: {
    mode: "eco_snack_pouch",
    title: "Crisp Vented Kraft Pouch",
    shortLabel: "Snack Pouch",
    description: "Steam-vented natural kraft pouch so samosas and chaat stay crisp.",
  },
  dual_zone_hamper: {
    mode: "dual_zone_hamper",
    title: "Dual-Zone Hot & Chilled Hamper",
    shortLabel: "Dual Box",
    description: "Separated warm and chilled compartments so mithai & meals travel safely together.",
  },
};

export function getPackingModeMeta(mode: CombinedPackingMode): PackingModeMeta {
  return PACKING_MODE_META_MAP[mode] ?? PACKING_MODE_META_MAP.hot_thermal_box;
}

export function resolveOrderHandlingBadges(
  items: ReadonlyArray<{
    name?: string | null;
    category?: string | null;
    packingZone?: unknown;
  }>
): HandlingBadge[] {
  const present = new Set<HandlingBadge["code"]>();

  for (const item of items) {
    const zone = resolvePackingZone(item);
    const haystack = `${item.category ?? ""} ${item.name ?? ""}`.toLowerCase();

    if (zone === "mithai_box") {
      present.add("KEEP_FLAT_MITHAI");
      if (matchesAnyKeyword(haystack, CHILLED_MITHAI_KEYWORDS)) {
        present.add("CHILLED");
      }
    } else if (zone === "chilled_dairy") {
      present.add("CHILLED");
    } else if (zone === "snack_pouch") {
      present.add("CRISPY_VENTED");
    } else {
      present.add("HOT_THERMAL");
    }
  }

  const ordered: HandlingBadge[] = [];
  if (present.has("KEEP_FLAT_MITHAI")) {
    ordered.push({ code: "KEEP_FLAT_MITHAI", label: "KEEP FLAT · MITHAI" });
  }
  if (present.has("CHILLED")) {
    ordered.push({ code: "CHILLED", label: "CHILLED" });
  }
  if (present.has("HOT_THERMAL")) {
    ordered.push({ code: "HOT_THERMAL", label: "HOT THERMAL" });
  }
  if (present.has("CRISPY_VENTED")) {
    ordered.push({ code: "CRISPY_VENTED", label: "CRISPY · VENTED" });
  }
  return ordered;
}

export function resolveServeRitual(
  items: ReadonlyArray<{
    name?: string | null;
    category?: string | null;
    packingZone?: unknown;
  }>
): ServeRitualTip {
  const mode = resolveCartPackingMode(items);
  switch (mode) {
    case "mithai_velvet_box":
      return {
        title: "Halwai Serve Ritual",
        guidance:
          "Open the velvet mithai seal just before serving. Keep milk-based sweets chilled and enjoy dry-fruit sweets at room temperature.",
      };
    case "chilled_dairy_caddy":
      return {
        title: "Chilled Dairy Ritual",
        guidance:
          "Best enjoyed chilled immediately on arrival — give lassi and kesar milk a gentle swirl before pouring.",
      };
    case "eco_snack_pouch":
      return {
        title: "Crisp Chaat Ritual",
        guidance:
          "Unseal the vented kraft pouch promptly and drizzle chutney right before the first bite for peak crunch.",
      };
    case "dual_zone_hamper":
      return {
        title: "Dual-Zone Feast Ritual",
        guidance:
          "Enjoy hot mains first while keeping the chilled mithai compartment sealed until dessert.",
      };
    default:
      return {
        title: "Kitchen Serve Ritual",
        guidance:
          "Serve hot from the thermal seal; lightly fluff breads and stir gravies once before plating.",
      };
  }
}

// --- Taste Compass Coordinates & Ranking ---

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function resolveTasteCoordinates(item: {
  name?: string | null;
  category?: string | null;
  description?: string | null;
  ourPrice?: number | null;
  packingZone?: unknown;
  tasteProfile?: TasteProfile | null;
}): TasteProfile {
  if (
    item.tasteProfile &&
    typeof item.tasteProfile.sweetSpicy === "number" &&
    Number.isFinite(item.tasteProfile.sweetSpicy) &&
    typeof item.tasteProfile.lightFeast === "number" &&
    Number.isFinite(item.tasteProfile.lightFeast)
  ) {
    return {
      sweetSpicy: clampPercent(item.tasteProfile.sweetSpicy),
      lightFeast: clampPercent(item.tasteProfile.lightFeast),
    };
  }

  const haystack =
    `${item.category ?? ""} ${item.name ?? ""} ${item.description ?? ""}`.toLowerCase();
  const zone = resolvePackingZone(item);
  const price =
    typeof item.ourPrice === "number" && Number.isFinite(item.ourPrice)
      ? item.ourPrice
      : 150;

  let sweetSpicy = 52;
  if (zone === "chilled_dairy" && SAVORY_CHILLED_DAIRY_REGEX.test(haystack)) {
    sweetSpicy = 64;
  } else if (zone === "mithai_box" || zone === "chilled_dairy") {
    sweetSpicy = /chocolate|rabri|rasmalai|gulab|jalebi|katli|barfi|ladoo|mango|sweet/.test(
      haystack
    )
      ? 14
      : 24;
  } else if (
    /spicy|chilli|chili|masala|tikka|kadai|kadhai|peri|schezwan|chaat|samosa|kachori|manchurian/.test(
      haystack
    )
  ) {
    sweetSpicy = 84;
  } else if (zone === "snack_pouch") {
    sweetSpicy = 72;
  } else if (/paneer|biryani|dal|curry|thali|naan|roti/.test(haystack)) {
    sweetSpicy = 64;
  }

  let lightFeast = 50;
  if (/thali|combo|box|feast|family|bucket|biryani|1kg|500g/.test(haystack) || price >= 240) {
    lightFeast = 84;
  } else if (
    zone === "chilled_dairy" ||
    zone === "snack_pouch" ||
    price <= 110
  ) {
    lightFeast = 26;
  } else if (price <= 170) {
    lightFeast = 46;
  } else {
    lightFeast = 68;
  }

  return {
    sweetSpicy: clampPercent(sweetSpicy),
    lightFeast: clampPercent(lightFeast),
  };
}

export function rankMenuByCompass<
  T extends {
    id: string;
    name?: string | null;
    category?: string | null;
    description?: string | null;
    ourPrice?: number | null;
    isAvailable?: boolean;
    packingZone?: unknown;
    tasteProfile?: TasteProfile | null;
  },
>(items: ReadonlyArray<T>, target: TasteProfile, limit = 4): T[] {
  const safeTarget: TasteProfile = {
    sweetSpicy: clampPercent(target.sweetSpicy),
    lightFeast: clampPercent(target.lightFeast),
  };

  return items
    .filter((item) => item.isAvailable !== false)
    .map((item) => {
      const coords = resolveTasteCoordinates(item);
      const dx = coords.sweetSpicy - safeTarget.sweetSpicy;
      const dy = coords.lightFeast - safeTarget.lightFeast;
      return { item, distSq: dx * dx + dy * dy };
    })
    .sort((a, b) => a.distSq - b.distSq || a.item.id.localeCompare(b.item.id))
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.item);
}

// --- Direct Savings, Timestamp & Hydration-Safe Freshness ---

export function computeCartDirectSavings(
  items: ReadonlyArray<{
    ourPrice: number;
    aggregatorPrice?: number | null;
    qty: number;
  }>
): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  let total = 0;
  for (const item of items) {
    if (
      item &&
      typeof item.ourPrice === "number" &&
      Number.isFinite(item.ourPrice) &&
      typeof item.aggregatorPrice === "number" &&
      Number.isFinite(item.aggregatorPrice) &&
      item.aggregatorPrice > item.ourPrice
    ) {
      const q = clampQty(item.qty);
      total += Math.round((item.aggregatorPrice - item.ourPrice) * q);
    }
  }
  return total;
}

export function toTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof value === "object") {
    const ts = value as {
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof ts.toMillis === "function") {
      const ms = ts.toMillis();
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    if (typeof ts.seconds === "number" && Number.isFinite(ts.seconds) && ts.seconds > 0) {
      return ts.seconds * 1000;
    }
    if (typeof ts._seconds === "number" && Number.isFinite(ts._seconds) && ts._seconds > 0) {
      return ts._seconds * 1000;
    }
  }
  return null;
}

/**
 * Hydration-safe relative freshness formatter:
 * Returns null whenever `nowMs === null` (SSR & initial client render) so
 * server/client minute-boundary drift can NEVER cause React hydration error #418/#425.
 */
export function formatFreshBatchBadge(
  freshBatchAtMs: number | null | undefined,
  nowMs: number | null
): string | null {
  if (
    nowMs === null ||
    typeof nowMs !== "number" ||
    !Number.isFinite(nowMs) ||
    typeof freshBatchAtMs !== "number" ||
    !Number.isFinite(freshBatchAtMs) ||
    freshBatchAtMs <= 0
  ) {
    return null;
  }

  const elapsed = nowMs - freshBatchAtMs;
  if (elapsed < -FRESH_BATCH_FUTURE_SKEW_MS) return null;
  if (elapsed > FRESH_BATCH_WINDOW_MS) return null;

  const mins = Math.max(0, Math.floor(elapsed / 60_000));
  if (mins < 5) {
    return "Fresh Batch · Just Out";
  }
  return `Fresh Batch · ${mins}m ago`;
}

// --- Merchant-Scoped SessionStorage Gift Wrap Draft Helpers ---

export interface CheckoutSurpriseDraft {
  merchantId: string;
  text: string;
}

export function readCheckoutSurpriseDraft(
  expectedMerchantId?: string | null
): CheckoutSurpriseDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(CHECKOUT_SURPRISE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CheckoutSurpriseDraft> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.merchantId !== "string" ||
      !parsed.merchantId.trim() ||
      typeof parsed.text !== "string" ||
      !parsed.text.trim()
    ) {
      return null;
    }
    const merchantId = parsed.merchantId.trim();
    const text = parsed.text.trim();
    if (expectedMerchantId && merchantId !== expectedMerchantId) {
      return null;
    }
    return { merchantId, text };
  } catch {
    return null;
  }
}

export function writeCheckoutSurpriseDraft(
  merchantId: string,
  text: string
): void {
  if (typeof window === "undefined") return;
  const cleanMerchant = merchantId.trim();
  const cleanText = text.trim();
  if (!cleanMerchant || !cleanText) {
    clearCheckoutSurpriseDraft();
    return;
  }
  try {
    window.sessionStorage.setItem(
      CHECKOUT_SURPRISE_DRAFT_KEY,
      JSON.stringify({ merchantId: cleanMerchant, text: cleanText })
    );
  } catch {
    // Non-fatal in restricted/private storage environments
  }
}

export function clearCheckoutSurpriseDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(CHECKOUT_SURPRISE_DRAFT_KEY);
  } catch {
    // Non-fatal
  }
}
