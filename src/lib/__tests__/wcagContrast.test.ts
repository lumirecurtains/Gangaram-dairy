import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { WHEEL_SLICE_COLORS } from "@/lib/together/togetherHelpers";

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(raw: string): Rgba {
  const value = raw.trim();
  const hexMatch = value.match(/^#([0-9a-fA-F]{6})$/);
  if (hexMatch) {
    const hex = hexMatch[1];
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }

  const rgbaMatch = value.match(
    /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9]*\.?[0-9]+))?\s*\)$/
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
    };
  }

  throw new Error(`Unsupported color token format: "${raw}"`);
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const alpha = fg.a;
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
    a: 1,
  };
}

function relativeLuminance(rgb: Rgba): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

function contrastRatio(fgRaw: string, bgRaw: string, baseRaw?: string): number {
  const base = baseRaw ? parseColor(baseRaw) : { r: 255, g: 255, b: 255, a: 1 };
  const parsedBg = parseColor(bgRaw);
  const opaqueBg = parsedBg.a < 1 ? compositeOver(parsedBg, base) : parsedBg;
  const parsedFg = parseColor(fgRaw);
  const opaqueFg = parsedFg.a < 1 ? compositeOver(parsedFg, opaqueBg) : parsedFg;

  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(opaqueBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssBlockVariables(css: string, selector: ":root" | ".dark"): Record<string, string> {
  const escaped = selector === ":root" ? ":root" : "\\.dark";
  const blockMatch = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  if (!blockMatch) {
    throw new Error(`Could not find CSS block for selector ${selector}`);
  }
  const vars: Record<string, string> = {};
  const declRegex = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = declRegex.exec(blockMatch[1])) !== null) {
    vars[match[1]] = match[2].trim();
  }
  return vars;
}

describe("F-018: Global WCAG 2.1 AA composited theme tokens", () => {
  const globalsCss = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/globals.css"),
    "utf8"
  );
  const light = extractCssBlockVariables(globalsCss, ":root");
  const dark = extractCssBlockVariables(globalsCss, ".dark");

  it("defines split semantic primary fill tokens, #main-content scroll-margin, and .theme-switching guard", () => {
    expect(globalsCss).toContain("--color-primary-fill: var(--primary-fill);");
    expect(globalsCss).toContain("--color-primary-fill-hover: var(--primary-fill-hover);");
    expect(globalsCss).toContain("--color-accent-fill: var(--accent-fill);");
    expect(globalsCss).toContain("--color-warning-fill: var(--warning-fill);");
    expect(globalsCss).toContain("--color-error-fill: var(--error-fill);");
    expect(globalsCss).toMatch(/#main-content\s*\{[\s\S]*scroll-margin-top:\s*5rem;/);
    expect(globalsCss).toMatch(/\.theme-switching,\s*\.theme-switching\s*\*\s*\{[\s\S]*transition:\s*none\s*!important;/);

    // Light tokens
    expect(light["--primary"].toUpperCase()).toBe("#BC340E");
    expect(light["--primary-fill"].toUpperCase()).toBe("#BC340E");
    expect(light["--primary-fill-hover"].toUpperCase()).toBe("#9F2B0A");
    expect(light["--accent"].toUpperCase()).toBe("#146C32");
    expect(light["--accent-fill"].toUpperCase()).toBe("#146C32");
    expect(light["--warning"].toUpperCase()).toBe("#9A4407");
    expect(light["--warning-fill"].toUpperCase()).toBe("#9A4407");
    expect(light["--error"].toUpperCase()).toBe("#B91C1C");
    expect(light["--error-fill"].toUpperCase()).toBe("#B91C1C");

    // Dark tokens keep bright foreground --primary while white-text CTAs use *-fill tokens
    expect(dark["--primary"].toUpperCase()).toBe("#FF6336");
    expect(dark["--primary-dark"].toUpperCase()).toBe("#BC340E");
    expect(dark["--primary-fill"].toUpperCase()).toBe("#BC340E");
    expect(dark["--primary-fill-hover"].toUpperCase()).toBe("#9F2B0A");
    expect(dark["--accent"].toUpperCase()).toBe("#22C55E");
    expect(dark["--accent-fill"].toUpperCase()).toBe("#146C32");
    expect(dark["--warning"].toUpperCase()).toBe("#F59E0B");
    expect(dark["--warning-fill"].toUpperCase()).toBe("#9A4407");
    expect(dark["--error"].toUpperCase()).toBe("#F87171");
    expect(dark["--error-fill"].toUpperCase()).toBe("#B91C1C");
  });

  it("meets WCAG 2.1 AA (>= 4.5:1) for Light Theme text, white-text CTAs, and composited alpha badges", () => {
    const surfaces = [light["--bg"], light["--surface"], light["--surface-muted"]];

    for (const surface of surfaces) {
      expect(contrastRatio(light["--text"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--text-secondary"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--primary"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--accent"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--warning"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--error"], surface)).toBeGreaterThanOrEqual(4.5);
    }

    // White text on primary, accent, warning, and destructive error CTA fills
    expect(contrastRatio("#FFFFFF", light["--primary-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", light["--primary-fill-hover"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", light["--accent-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", light["--warning-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", light["--error-fill"])).toBeGreaterThanOrEqual(4.5);

    // Composited semantic light tints over --surface and --bg
    for (const base of [light["--surface"], light["--bg"]]) {
      expect(contrastRatio(light["--primary"], light["--primary-light"], base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--accent"], light["--accent-light"], base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--warning"], light["--warning-light"], base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--error"], light["--error-light"], base)).toBeGreaterThanOrEqual(4.5);
      // Warm brand tint overlay used on banners/cards
      expect(contrastRatio(light["--primary"], "rgba(255, 87, 34, 0.06)", base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light["--text"], "rgba(255, 87, 34, 0.06)", base)).toBeGreaterThanOrEqual(4.5);
    }

    // Explicit alpha tints referenced in design audit
    expect(contrastRatio(light["--accent"], "rgba(20, 108, 50, 0.10)", light["--surface"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light["--warning"], "rgba(154, 68, 7, 0.12)", light["--surface"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light["--error"], "rgba(185, 28, 28, 0.10)", light["--surface"])).toBeGreaterThanOrEqual(4.5);

    // Focus ring UI component contrast (>= 3.0:1)
    expect(contrastRatio(light["--primary"], light["--bg"])).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(light["--primary"], light["--surface"])).toBeGreaterThanOrEqual(3.0);
  });

  it("meets WCAG 2.1 AA (>= 4.5:1) for Dark Theme foregrounds, white-text CTAs, and composited alpha badges", () => {
    const surfaces = [dark["--bg"], dark["--surface"], dark["--surface-muted"]];

    for (const surface of surfaces) {
      expect(contrastRatio(dark["--text"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--text-secondary"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--primary"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--accent"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--warning"], surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--error"], surface)).toBeGreaterThanOrEqual(4.5);
    }

    // White text on dark CTA fills uses --primary-fill, --primary-fill-hover, --accent-fill, --warning-fill, and --error-fill
    expect(contrastRatio("#FFFFFF", dark["--primary-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", dark["--primary-fill-hover"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", dark["--accent-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", dark["--warning-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", dark["--error-fill"])).toBeGreaterThanOrEqual(4.5);

    // Composited dark semantic alpha tints over --bg and --surface
    for (const base of [dark["--bg"], dark["--surface"]]) {
      expect(contrastRatio(dark["--primary"], "rgba(255, 99, 54, 0.16)", base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--accent"], "rgba(34, 197, 94, 0.16)", base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--warning"], "rgba(245, 158, 11, 0.16)", base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--error"], "rgba(248, 113, 113, 0.16)", base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark["--text"], "rgba(255, 87, 34, 0.06)", base)).toBeGreaterThanOrEqual(4.5);
    }

    // Focus ring UI component contrast (>= 3.0:1)
    expect(contrastRatio(dark["--primary"], dark["--bg"])).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(dark["--primary"], dark["--surface"])).toBeGreaterThanOrEqual(3.0);
  });
});

describe("TWP-012: Together & Partner WCAG 2.1 AA composited palette", () => {
  const globalsCss = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/globals.css"),
    "utf8"
  );
  const light = extractCssBlockVariables(globalsCss, ":root");
  const dark = extractCssBlockVariables(globalsCss, ".dark");

  // Tailwind v4 exact hex values for Together/Partner palette tokens
  const TW = {
    pink700: "#BE185D",
    pink800: "#9D174D",
    pink300: "#F9A8D4",
    violet700: "#6D28D9",
    violet800: "#5B21B6",
    violet300: "#C4B5FD",
    emerald700: "#047857",
    emerald800: "#065F46",
    emerald400: "#34D399",
    orange800: "#9A3412",
    orange300: "#FDBA74",
    amber800: "#92400E",
    amber400: "#FBBF24",
    red700: "#B91C1C",
    red400: "#F87171",
    // Tinted badge / well alpha fills
    emeraldTint15: "rgba(16, 185, 129, 0.15)",
    pinkTint15: "rgba(236, 72, 153, 0.15)",
    violetTint15: "rgba(139, 92, 246, 0.15)",
    violetTint10: "rgba(139, 92, 246, 0.10)",
    orangeTint15: "rgba(249, 115, 22, 0.15)",
    amberTint10: "rgba(245, 158, 11, 0.10)",
    redTint10: "rgba(239, 68, 68, 0.10)",
    // Gradient stops used in Hero, Room Header, and Surprise Note
    heroOrange12: "rgba(255, 87, 34, 0.12)",
    heroPink12: "rgba(236, 72, 153, 0.12)",
    heroViolet12: "rgba(139, 92, 246, 0.12)",
    roomOrange10: "rgba(255, 87, 34, 0.10)",
    roomPink10: "rgba(236, 72, 153, 0.10)",
    noteOrange08: "rgba(255, 87, 34, 0.08)",
  };

  it("meets WCAG 2.1 AA (>= 4.5:1) for all solid white-text Together/Partner CTAs and 8 SVG wheel slices", () => {
    const solidFills = [
      light["--primary-fill"],
      light["--primary-fill-hover"],
      light["--error-fill"],
      dark["--error-fill"],
      TW.pink700,
      TW.pink800,
      TW.violet700,
      TW.violet800,
      TW.emerald700,
      TW.emerald800,
    ];

    for (const fill of solidFills) {
      expect(contrastRatio("#FFFFFF", fill), `White on ${fill}`).toBeGreaterThanOrEqual(4.5);
    }

    expect(WHEEL_SLICE_COLORS).toHaveLength(8);
    for (const sliceFill of WHEEL_SLICE_COLORS) {
      expect(contrastRatio("#FFFFFF", sliceFill), `White on wheel slice ${sliceFill}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("meets WCAG 2.1 AA (>= 4.5:1) for composited Light Mode tinted badges, solid cards, and gradient stops", () => {
    const lightBases = [light["--surface"], light["--bg"]];

    // Partner share amount on solid --surface
    expect(contrastRatio(TW.emerald700, light["--surface"])).toBeGreaterThanOrEqual(4.5);

    // Proof that text-emerald-800 is required on bg-emerald-500/15 over --bg (text-emerald-700 fails)
    expect(contrastRatio(TW.emerald700, TW.emeraldTint15, light["--bg"])).toBeLessThan(4.5);

    for (const base of lightBases) {
      expect(contrastRatio(TW.emerald800, TW.emeraldTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.pink800, TW.pinkTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.violet700, TW.violetTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.violet700, TW.violetTint10, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.orange800, TW.orangeTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.amber800, TW.amberTint10, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.red700, TW.redTint10, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.red700, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.amber800, base)).toBeGreaterThanOrEqual(4.5);
    }

    // Hero, Room Header, and Surprise Note gradient stops composited over --bg
    for (const stop of [
      TW.heroOrange12,
      TW.heroPink12,
      TW.heroViolet12,
      TW.roomOrange10,
      TW.roomPink10,
      TW.noteOrange08,
    ]) {
      const compositedStop = compositeOver(parseColor(stop), parseColor(light["--bg"]));
      const stopHex = `#${Math.round(compositedStop.r).toString(16).padStart(2, "0")}${Math.round(compositedStop.g).toString(16).padStart(2, "0")}${Math.round(compositedStop.b).toString(16).padStart(2, "0")}`;
      expect(contrastRatio(light["--text"], stopHex)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.pink800, stopHex)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.pink800, TW.pinkTint15, stopHex)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("meets WCAG 2.1 AA (>= 4.5:1) for composited Dark Mode tinted badges, solid cards, and gradient stops", () => {
    const darkBases = [dark["--surface"], dark["--bg"]];

    expect(contrastRatio(TW.emerald400, dark["--surface"])).toBeGreaterThanOrEqual(4.5);

    for (const base of darkBases) {
      expect(contrastRatio(TW.emerald400, TW.emeraldTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.pink300, TW.pinkTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.violet300, TW.violetTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.violet300, TW.violetTint10, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.orange300, TW.orangeTint15, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.amber400, TW.amberTint10, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.red400, TW.redTint10, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.red400, base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.amber400, base)).toBeGreaterThanOrEqual(4.5);
    }

    for (const stop of [
      TW.heroOrange12,
      TW.heroPink12,
      TW.heroViolet12,
      TW.roomOrange10,
      TW.roomPink10,
      TW.noteOrange08,
    ]) {
      const compositedStop = compositeOver(parseColor(stop), parseColor(dark["--bg"]));
      const stopHex = `#${Math.round(compositedStop.r).toString(16).padStart(2, "0")}${Math.round(compositedStop.g).toString(16).padStart(2, "0")}${Math.round(compositedStop.b).toString(16).padStart(2, "0")}`;
      expect(contrastRatio(dark["--text"], stopHex)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.pink300, stopHex)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(TW.pink300, TW.pinkTint15, stopHex)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("Stage 5 Batch 3A: Brass Dial & Dynamic Island WCAG 2.1 AA tokens", () => {
  const globalsCss = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/globals.css"),
    "utf8"
  );
  const light = extractCssBlockVariables(globalsCss, ":root");
  const dark = extractCssBlockVariables(globalsCss, ".dark");

  it("meets WCAG 2.1 AA (>= 4.5:1) for --brass-text in Light & Dark themes over all surfaces and --brass-rail", () => {
    expect(light["--brass-text"].toUpperCase()).toBe("#6E4209");
    expect(light["--brass-rail"].toUpperCase()).toBe("#EADBC4");
    expect(dark["--brass-text"].toUpperCase()).toBe("#E5B96F");
    expect(dark["--brass-rail"].toUpperCase()).toBe("#2C2634");

    for (const surface of [
      light["--bg"],
      light["--surface"],
      light["--surface-muted"],
      light["--brass-rail"],
    ]) {
      expect(
        contrastRatio(light["--brass-text"], surface),
        `Light --brass-text over ${surface}`
      ).toBeGreaterThanOrEqual(4.5);
    }

    for (const surface of [
      dark["--bg"],
      dark["--surface"],
      dark["--surface-muted"],
      dark["--brass-rail"],
    ]) {
      expect(
        contrastRatio(dark["--brass-text"], surface),
        `Dark --brass-text over ${surface}`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("meets WCAG 2.1 AA (>= 4.5:1) for Dynamic Island dark pill canvas (#181512) and Direct Savings badge (#146C32)", () => {
    expect(contrastRatio("#FFFFFF", "#181512")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", "#146C32")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", light["--primary-fill"])).toBeGreaterThanOrEqual(4.5);
  });
});
