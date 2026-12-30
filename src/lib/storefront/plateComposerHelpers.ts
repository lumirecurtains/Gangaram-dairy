// ============================================================
// PURE PLATE-TO-BOX COMPOSER & PAIRING ENGINE
// Stage 5 (Trendsetter Edition) — Batch 3B-1
// Zero React imports, zero Firestore SDK imports.
// Safe across SSR, Client, API & Vitest node environment.
// ============================================================

import {
  getPackingModeMeta,
  resolveItemMeasure,
  resolvePackingZone,
  type CombinedPackingMode,
  type PackingZone,
} from "@/lib/storefront/culinaryMetadata";

export const PLATE_MAX_CART_QTY = 99;
export const PLATE_MAX_VISIBLE_ON_PLATE = 6;
export const PLATE_MAX_VISIBLE_BESIDE_PLATE = 2;

export type PlatePairingTabKey =
  | "more_mithai"
  | "chilled"
  | "snacks"
  | "sides"
  | "drinks"
  | "extras";

export interface PlateCandidateItem {
  id: string;
  name: string;
  description?: string;
  ourPrice: number;
  aggregatorPrice?: number | null;
  category?: string | null;
  imageUrl?: string | null;
  veg?: boolean;
  isAvailable?: boolean;
  sortOrder?: number | null;
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
  purityNote?: string | null;
  freshBatchAtMs?: number | null;
}

export interface PlatePairingTab<T extends PlateCandidateItem = PlateCandidateItem> {
  key: PlatePairingTabKey;
  label: string;
  items: T[];
}

export interface PackStepOption {
  qty: number;
  label: string;
  unitPrice: number;
  totalPrice: number;
}

export interface PlateSlotEntry {
  itemId: string;
  xPct: number;
  yPct: number;
  scale: number;
  zIndex: number;
  slotKind: "on_plate" | "beside_plate";
}

export interface PlateSlotLayout {
  onPlateSlots: PlateSlotEntry[];
  besidePlateSlots: PlateSlotEntry[];
  overflowCount: number;
}

export interface BoxVesselVisual {
  mode: CombinedPackingMode;
  title: string;
  shortLabel: string;
  description: string;
  lidBrandText: string;
  surfaceBg: string;
  innerWellBg: string;
  lidBg: string;
  accentHex: string;
  borderHex: string;
  sealTextColor: string;
}

function compareByOrderThenName(
  a: PlateCandidateItem,
  b: PlateCandidateItem
): number {
  const orderA =
    typeof a.sortOrder === "number" && Number.isFinite(a.sortOrder)
      ? a.sortOrder
      : 0;
  const orderB =
    typeof b.sortOrder === "number" && Number.isFinite(b.sortOrder)
      ? b.sortOrder
      : 0;
  if (orderA !== orderB) return orderA - orderB;
  return String(a.name ?? "").localeCompare(String(b.name ?? ""));
}

/**
 * Dynamic zero-hardcode pairing tabs derived solely from live available menu items
 * and `resolvePackingZone`. Never drops unknown/new custom categories.
 */
export function buildPairingTabs<T extends PlateCandidateItem>(
  heroItem: PlateCandidateItem,
  allMenuItems: ReadonlyArray<T>
): PlatePairingTab<T>[] {
  const heroZone = resolvePackingZone(heroItem);
  const candidates = allMenuItems
    .filter((item) => item && item.id !== heroItem.id && item.isAvailable !== false)
    .slice()
    .sort(compareByOrderThenName);

  if (heroZone === "mithai_box") {
    const moreMithai: T[] = [];
    const chilled: T[] = [];
    const snacks: T[] = [];

    for (const item of candidates) {
      const zone = resolvePackingZone(item);
      if (zone === "mithai_box") {
        moreMithai.push(item);
      } else if (zone === "chilled_dairy") {
        chilled.push(item);
      } else {
        // hot_meal, snack_pouch, and any new custom categories land cleanly here
        snacks.push(item);
      }
    }

    return [
      { key: "more_mithai", label: "More Mithai", items: moreMithai },
      { key: "chilled", label: "Chilled", items: chilled },
      { key: "snacks", label: "Snacks", items: snacks },
    ];
  }

  const sides: T[] = [];
  const drinks: T[] = [];
  const extras: T[] = [];

  for (const item of candidates) {
    const zone = resolvePackingZone(item);
    if (zone === "chilled_dairy") {
      drinks.push(item);
    } else if (zone === "hot_meal" || zone === "snack_pouch") {
      sides.push(item);
    } else {
      // mithai_box and any remaining custom categories land cleanly in Extras
      extras.push(item);
    }
  }

  return [
    { key: "sides", label: "Sides", items: sides },
    { key: "drinks", label: "Drinks", items: drinks },
    { key: "extras", label: "Extras", items: extras },
  ];
}

/**
 * Single-Measure Rule pack step builder using `resolveItemMeasure`.
 * Server-authoritative billing remains `ourPrice * qty` (qty bounded 1..99).
 */
export function buildPackStepOptions(
  heroItem: {
    name?: string | null;
    ourPrice: number;
    measureUnit?: string | null;
  },
  steps: ReadonlyArray<number> = [1, 2, 3, 4]
): PackStepOption[] {
  const measure = resolveItemMeasure({
    name: heroItem.name,
    measureUnit: heroItem.measureUnit,
  });
  const safeUnitPrice =
    typeof heroItem.ourPrice === "number" && Number.isFinite(heroItem.ourPrice)
      ? Math.max(0, heroItem.ourPrice)
      : 0;

  return steps
    .map((raw) => Math.floor(raw))
    .filter((q) => Number.isFinite(q) && q >= 1 && q <= PLATE_MAX_CART_QTY)
    .map((qty) => ({
      qty,
      label: measure.formatForQty(qty),
      unitPrice: safeUnitPrice,
      totalPrice: Math.round(safeUnitPrice * qty * 100) / 100,
    }));
}

const ON_PLATE_PRESETS: Record<number, ReadonlyArray<{ x: number; y: number; scale: number; z: number }>> = {
  1: [{ x: 50, y: 50, scale: 1, z: 10 }],
  2: [
    { x: 38, y: 50, scale: 0.86, z: 10 },
    { x: 65, y: 50, scale: 0.72, z: 12 },
  ],
  3: [
    { x: 42, y: 40, scale: 0.8, z: 10 },
    { x: 66, y: 54, scale: 0.62, z: 12 },
    { x: 36, y: 66, scale: 0.62, z: 14 },
  ],
  4: [
    { x: 50, y: 36, scale: 0.72, z: 10 },
    { x: 70, y: 54, scale: 0.56, z: 12 },
    { x: 30, y: 54, scale: 0.56, z: 13 },
    { x: 50, y: 70, scale: 0.56, z: 14 },
  ],
  5: [
    { x: 50, y: 46, scale: 0.68, z: 10 },
    { x: 26, y: 36, scale: 0.5, z: 11 },
    { x: 74, y: 36, scale: 0.5, z: 12 },
    { x: 28, y: 68, scale: 0.5, z: 13 },
    { x: 72, y: 68, scale: 0.5, z: 14 },
  ],
  6: [
    { x: 50, y: 50, scale: 0.66, z: 10 },
    { x: 50, y: 21, scale: 0.46, z: 11 },
    { x: 76, y: 36, scale: 0.46, z: 12 },
    { x: 76, y: 64, scale: 0.46, z: 13 },
    { x: 50, y: 79, scale: 0.46, z: 14 },
    { x: 24, y: 64, scale: 0.46, z: 15 },
  ],
};

const BESIDE_PLATE_PRESETS: ReadonlyArray<{ x: number; y: number; scale: number; z: number }> = [
  { x: 84, y: 58, scale: 0.48, z: 18 },
  { x: 84, y: 31, scale: 0.44, z: 17 },
];

/**
 * Computes balanced polar/ring coordinates for circular ceramic medallions on the
 * porcelain plate, plus strictly outside-right-rim coordinates for chilled drinks.
 */
export function computePlateSlotLayout(
  plateItems: ReadonlyArray<{
    itemId: string;
    name?: string | null;
    category?: string | null;
    packingZone?: unknown;
  }>
): PlateSlotLayout {
  if (!Array.isArray(plateItems) || plateItems.length === 0) {
    return { onPlateSlots: [], besidePlateSlots: [], overflowCount: 0 };
  }

  const foodItems: Array<{ itemId: string }> = [];
  const drinkItems: Array<{ itemId: string }> = [];

  for (let i = 0; i < plateItems.length; i++) {
    const item = plateItems[i];
    if (!item || !item.itemId) continue;
    // Hero item (index 0) always anchors on the plate even if it's a chilled beverage
    if (i > 0 && resolvePackingZone(item) === "chilled_dairy") {
      drinkItems.push({ itemId: item.itemId });
    } else {
      foodItems.push({ itemId: item.itemId });
    }
  }

  const visibleFood = foodItems.slice(0, PLATE_MAX_VISIBLE_ON_PLATE);
  const visibleDrinks = drinkItems.slice(0, PLATE_MAX_VISIBLE_BESIDE_PLATE);
  const overflowCount =
    Math.max(0, foodItems.length - PLATE_MAX_VISIBLE_ON_PLATE) +
    Math.max(0, drinkItems.length - PLATE_MAX_VISIBLE_BESIDE_PLATE);

  const foodCoords = ON_PLATE_PRESETS[visibleFood.length] ?? ON_PLATE_PRESETS[6];

  const onPlateSlots: PlateSlotEntry[] = visibleFood.map((item, idx) => ({
    itemId: item.itemId,
    xPct: foodCoords[idx].x,
    yPct: foodCoords[idx].y,
    scale: foodCoords[idx].scale,
    zIndex: foodCoords[idx].z,
    slotKind: "on_plate",
  }));

  const besidePlateSlots: PlateSlotEntry[] = visibleDrinks.map((item, idx) => ({
    itemId: item.itemId,
    xPct: BESIDE_PLATE_PRESETS[idx].x,
    yPct: BESIDE_PLATE_PRESETS[idx].y,
    scale: BESIDE_PLATE_PRESETS[idx].scale,
    zIndex: BESIDE_PLATE_PRESETS[idx].z,
    slotKind: "beside_plate",
  }));

  return {
    onPlateSlots,
    besidePlateSlots,
    overflowCount,
  };
}

/**
 * Dynamic category-smart vessel visuals for Beat 4 (Box Seal & Lid Close).
 * Strictly uses live `merchantName` on the lid (zero hardcoded branch name).
 */
export function getBoxVesselVisual(
  mode: CombinedPackingMode,
  merchantName?: string | null
): BoxVesselVisual {
  const meta = getPackingModeMeta(mode);
  const lidBrandText =
    typeof merchantName === "string" && merchantName.trim().length > 0
      ? merchantName.trim()
      : "Fresh Kitchen";

  switch (mode) {
    case "mithai_velvet_box":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#3B1726",
        innerWellBg: "#240E17",
        lidBg: "#4E1D31",
        accentHex: "#E5B96F",
        borderHex: "rgba(229, 185, 111, 0.48)",
        sealTextColor: "#F6DFB0",
      };
    case "chilled_dairy_caddy":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#15323F",
        innerWellBg: "#0D2029",
        lidBg: "#1C4354",
        accentHex: "#7DD3FC",
        borderHex: "rgba(125, 211, 252, 0.42)",
        sealTextColor: "#E0F2FE",
      };
    case "eco_snack_pouch":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#C9A574",
        innerWellBg: "#8B6941",
        lidBg: "#D8B88A",
        accentHex: "#1E1916",
        borderHex: "rgba(30, 25, 22, 0.28)",
        sealTextColor: "#1E1916",
      };
    case "dual_zone_hamper":
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#262332",
        innerWellBg: "#16141E",
        lidBg: "#332E42",
        accentHex: "#E5B96F",
        borderHex: "rgba(229, 185, 111, 0.45)",
        sealTextColor: "#F8F5F0",
      };
    case "hot_thermal_box":
    default:
      return {
        ...meta,
        lidBrandText,
        surfaceBg: "#C9A276",
        innerWellBg: "#7D5E3C",
        lidBg: "#D7B48A",
        accentHex: "#1E1916",
        borderHex: "rgba(30, 25, 22, 0.30)",
        sealTextColor: "#1E1916",
      };
  }
}
