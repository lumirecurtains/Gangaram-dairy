import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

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
    expect(globalsCss).toMatch(/#main-content\s*\{[\s\S]*scroll-margin-top:\s*5rem;/);
    expect(globalsCss).toMatch(/\.theme-switching,\s*\.theme-switching\s*\*\s*\{[\s\S]*transition:\s*none\s*!important;/);

    // Light tokens
    expect(light["--primary"].toUpperCase()).toBe("#BC340E");
    expect(light["--primary-fill"].toUpperCase()).toBe("#BC340E");
    expect(light["--primary-fill-hover"].toUpperCase()).toBe("#9F2B0A");
    expect(light["--accent"].toUpperCase()).toBe("#146C32");
    expect(light["--warning"].toUpperCase()).toBe("#9A4407");
    expect(light["--error"].toUpperCase()).toBe("#B91C1C");

    // Dark tokens keep bright foreground --primary while white-text CTAs use --primary-fill
    expect(dark["--primary"].toUpperCase()).toBe("#FF6336");
    expect(dark["--primary-dark"].toUpperCase()).toBe("#BC340E");
    expect(dark["--primary-fill"].toUpperCase()).toBe("#BC340E");
    expect(dark["--primary-fill-hover"].toUpperCase()).toBe("#9F2B0A");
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

    // White text on primary CTA fills (normal & hover)
    expect(contrastRatio("#FFFFFF", light["--primary-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", light["--primary-fill-hover"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", light["--error"])).toBeGreaterThanOrEqual(4.5);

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

    // White text on dark CTA fills uses --primary-fill (#BC340E) and --primary-fill-hover (#9F2B0A)
    expect(contrastRatio("#FFFFFF", dark["--primary-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", dark["--primary-fill-hover"])).toBeGreaterThanOrEqual(4.5);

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
