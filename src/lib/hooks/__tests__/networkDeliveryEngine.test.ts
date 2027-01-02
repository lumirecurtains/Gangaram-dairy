import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    fill,
    width,
    height,
    sizes,
    quality,
    priority,
    loading,
    className,
  }: {
    src: string;
    alt: string;
    fill?: boolean;
    width?: number;
    height?: number;
    sizes?: string;
    quality?: number;
    priority?: boolean;
    loading?: string;
    className?: string;
  }) =>
    React.createElement("img", {
      src,
      alt,
      "data-next-image": "true",
      "data-fill": fill ? "true" : undefined,
      width,
      height,
      sizes,
      "data-quality": quality !== undefined ? String(quality) : undefined,
      "data-priority": priority ? "true" : undefined,
      loading,
      className,
    }),
}));

import nextConfig from "../../../../next.config";
import {
  ALLOWED_NEXT_IMAGE_HOSTS,
  APPROVED_STUDIO_ASSET_PATHS,
  SafeFoodImage,
  classifySafeImageUrl,
  getConfiguredTrustedOrigins,
  getSafeHttpsImageUrl,
  hasRenderableFoodImage,
  resolveSafeStudioAssetPath,
} from "@/lib/components/common/SafeFoodImage";
import {
  INITIAL_SSR_NETWORK_DELIVERY_STATE,
  NetworkDeliveryProvider,
  readBrowserNetworkSignals,
  resolveNetworkDeliveryState,
  useNetworkDelivery,
} from "@/lib/hooks/useNetworkDelivery";
import { MenuItemSkeleton } from "@/lib/components/common/Skeleton";

describe("Batch 2 — Independent Network Delivery Engine & Safe Studio Image Optimization", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  describe("next.config.ts exact localPatterns, formats, qualities & remotePatterns", () => {
    it("configures AVIF/WebP, qualities [60, 75], exact 19 localPatterns with search: '', zero wildcards, and no custom studio headers", async () => {
      const imagesCfg = nextConfig.images;
      expect(imagesCfg?.formats).toEqual(["image/avif", "image/webp"]);
      expect(imagesCfg?.qualities).toEqual([60, 75]);

      const localPatterns = imagesCfg?.localPatterns ?? [];
      expect(localPatterns).toHaveLength(19);
      expect(APPROVED_STUDIO_ASSET_PATHS.size).toBe(19);

      const configuredPaths = new Set<string>();
      for (const pattern of localPatterns) {
        expect(pattern.search).toBe("");
        expect(typeof pattern.pathname).toBe("string");
        expect(pattern.pathname).not.toContain("*");
        configuredPaths.add(pattern.pathname!);
      }
      expect(configuredPaths).toEqual(APPROVED_STUDIO_ASSET_PATHS);

      const remotePatterns = imagesCfg?.remotePatterns ?? [];
      expect(remotePatterns).toHaveLength(4);
      for (const rp of remotePatterns) {
        if ("hostname" in rp) {
          expect(rp.hostname).not.toContain("*");
          expect(ALLOWED_NEXT_IMAGE_HOSTS.has(rp.hostname)).toBe(true);
        }
      }

      expect(nextConfig.headers).toBeUndefined();
    });
  });

  describe("SafeFoodImage local Studio path policy, trusted origins & traversal rejection", () => {
    it("keeps getSafeHttpsImageUrl() strictly external HTTPS-only and approves all 19 exact Studio paths via resolveSafeStudioAssetPath()", () => {
      for (const studioPath of APPROVED_STUDIO_ASSET_PATHS) {
        expect(getSafeHttpsImageUrl(studioPath)).toBeNull();
        expect(resolveSafeStudioAssetPath(studioPath)).toBe(studioPath);
        expect(classifySafeImageUrl(studioPath)).toEqual({
          kind: "next",
          src: studioPath,
        });
        expect(hasRenderableFoodImage(studioPath)).toBe(true);
      }
    });

    it("rejects arbitrary relative paths, query strings, fragments, encoded traversal, credentials, and unknown files", () => {
      const badInputs = [
        "",
        "   ",
        null,
        undefined,
        "/relative/path.jpg",
        "/studio/dishes/unknown.png",
        "/studio/vessels/other.png",
        "/studio/dishes/butter-chicken.png?w=200",
        "/studio/dishes/butter-chicken.png?v=1",
        "/studio/dishes/butter-chicken.png#hash",
        "/studio/dishes/../vessels/ceramic-plate.png",
        "/studio/dishes/%2e%2e/vessels/ceramic-plate.png",
        "/studio/dishes/%2fbutter-chicken.png",
        "/studio\\dishes\\butter-chicken.png",
        "https://gangaram.app/studio/dishes/butter-chicken.png?w=100",
        "https://gangaram.app/studio/dishes/butter-chicken.png#frag",
        "https://user:pass@gangaram.app/studio/dishes/butter-chicken.png",
        "https://gangaram.app/studio/dishes/%62utter-chicken.png",
      ];

      for (const bad of badInputs) {
        expect(
          resolveSafeStudioAssetPath(bad, ["https://gangaram.app"])
        ).toBeNull();
      }

      // Relative / query-bearing local paths fall back cleanly in classifySafeImageUrl
      expect(classifySafeImageUrl("/studio/dishes/butter-chicken.png?w=100")).toEqual({
        kind: "fallback",
        src: null,
      });
      expect(classifySafeImageUrl("/studio/dishes/unknown.png")).toEqual({
        kind: "fallback",
        src: null,
      });
    });

    it("normalizes explicitly configured trusted origins and exact legacy GitHub URLs while rejecting arbitrary *.vercel.app or unapproved origins", () => {
      // Trusted origin matches exact configured origin
      expect(
        resolveSafeStudioAssetPath(
          "https://gangaram.app/studio/dishes/butter-chicken.png",
          ["https://gangaram.app"]
        )
      ).toBe("/studio/dishes/butter-chicken.png");
      expect(
        classifySafeImageUrl(
          "https://gangaram.app/studio/dishes/butter-chicken.png",
          ["https://gangaram.app"]
        )
      ).toEqual({
        kind: "next",
        src: "/studio/dishes/butter-chicken.png",
      });

      // Unconfigured / arbitrary *.vercel.app is NEVER trusted for Studio path normalization
      expect(
        resolveSafeStudioAssetPath(
          "https://evil-app.vercel.app/studio/dishes/butter-chicken.png",
          ["https://gangaram.app"]
        )
      ).toBeNull();
      expect(
        classifySafeImageUrl(
          "https://evil-app.vercel.app/studio/dishes/butter-chicken.png",
          ["https://gangaram.app"]
        )
      ).toEqual({
        kind: "native",
        src: "https://evil-app.vercel.app/studio/dishes/butter-chicken.png",
      });

      // Exact legacy GitHub raw URLs for approved repo + refs + dishes
      expect(
        resolveSafeStudioAssetPath(
          "https://raw.githubusercontent.com/lumirecurtains/Gangaram-dairy/feat/video-clean-ui/public/studio/dishes/rasmalai.png"
        )
      ).toBe("/studio/dishes/rasmalai.png");
      expect(
        resolveSafeStudioAssetPath(
          "https://raw.githubusercontent.com/lumirecurtains/Gangaram-dairy/main/public/studio/dishes/mango-lassi.png"
        )
      ).toBe("/studio/dishes/mango-lassi.png");

      // Unapproved GitHub org, branch, vessel path, or credentials are NOT normalized
      expect(
        resolveSafeStudioAssetPath(
          "https://raw.githubusercontent.com/other/Gangaram-dairy/feat/video-clean-ui/public/studio/dishes/rasmalai.png"
        )
      ).toBeNull();
      expect(
        resolveSafeStudioAssetPath(
          "https://raw.githubusercontent.com/lumirecurtains/Gangaram-dairy/other-branch/public/studio/dishes/rasmalai.png"
        )
      ).toBeNull();
      expect(
        resolveSafeStudioAssetPath(
          "https://raw.githubusercontent.com/lumirecurtains/Gangaram-dairy/feat/video-clean-ui/public/studio/vessels/ceramic-plate.png"
        )
      ).toBeNull();
    });

    it("produces identical SSR & client trusted origins without reading window.location.origin or server-only env vars", () => {
      delete process.env.NEXT_PUBLIC_SITE_URL;
      delete process.env.NEXT_PUBLIC_VERCEL_URL;
      delete process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL;
      process.env.VERCEL_PROJECT_PRODUCTION_URL = "server-only.vercel.app";
      process.env.VERCEL_URL = "server-only-preview.vercel.app";

      // Server-only env vars are ignored so SSR never diverges from client hydration
      expect(getConfiguredTrustedOrigins().size).toBe(0);
      expect(
        resolveSafeStudioAssetPath(
          "https://server-only.vercel.app/studio/dishes/butter-chicken.png"
        )
      ).toBeNull();

      // Client-visible NEXT_PUBLIC_* env vars work identically in both SSR and client
      process.env.NEXT_PUBLIC_SITE_URL = "https://shop.gangaram.in";
      process.env.NEXT_PUBLIC_VERCEL_URL = "gangaram-preview.vercel.app";

      // Even if window.location.origin differs, initial render never relies on it
      vi.stubGlobal("window", {
        location: { origin: "https://different-runtime-origin.example" },
      });

      const origins = getConfiguredTrustedOrigins();
      expect(origins.has("https://shop.gangaram.in")).toBe(true);
      expect(origins.has("https://gangaram-preview.vercel.app")).toBe(true);
      expect(origins.has("https://different-runtime-origin.example")).toBe(false);
      expect(
        resolveSafeStudioAssetPath(
          "https://different-runtime-origin.example/studio/dishes/butter-chicken.png"
        )
      ).toBeNull();
      expect(
        resolveSafeStudioAssetPath(
          "https://shop.gangaram.in/studio/dishes/butter-chicken.png"
        )
      ).toBe("/studio/dishes/butter-chicken.png");
    });

    it("renders local Studio assets via Next/Image with quality=75 default and preserves SVG fallback for invalid paths", () => {
      const studioHtml = renderToStaticMarkup(
        React.createElement(
          NetworkDeliveryProvider,
          null,
          React.createElement(SafeFoodImage, {
            src: "/studio/dishes/butter-chicken.png",
            alt: "Butter Chicken",
            sizes: "180px",
          })
        )
      );
      expect(studioHtml).toContain('data-next-image="true"');
      expect(studioHtml).toContain('src="/studio/dishes/butter-chicken.png"');
      expect(studioHtml).toContain('data-quality="75"');
      expect(studioHtml).toContain('loading="lazy"');

      const rejectedHtml = renderToStaticMarkup(
        React.createElement(SafeFoodImage, {
          src: "/studio/dishes/butter-chicken.png?evil=1",
          alt: "Invalid",
          sizes: "180px",
          fallbackVariant: "veg",
        })
      );
      expect(rejectedHtml).not.toContain("<img");
      expect(rejectedHtml).toContain("<svg");
    });
  });

  describe("NetworkDelivery pure resolver & Safari/Firefox/missing-API fallbacks", () => {
    it("defaults to neutral standard delivery profile on SSR and when Network Information API is unavailable or throws", () => {
      expect(INITIAL_SSR_NETWORK_DELIVERY_STATE).toEqual({
        isOnline: true,
        saveData: false,
        effectiveType: null,
        isConstrainedNetwork: false,
        allowNonCriticalPrefetch: true,
        deliveryProfile: "standard",
        imageQuality: 75,
        reconnectEpoch: 0,
      });

      // SSR (no window)
      expect(readBrowserNetworkSignals()).toEqual({
        isOnline: true,
        saveData: false,
        effectiveType: null,
      });

      // Safari / Firefox (window present, navigator.connection undefined)
      vi.stubGlobal("window", {});
      vi.stubGlobal("navigator", { onLine: true });
      expect(readBrowserNetworkSignals()).toEqual({
        isOnline: true,
        saveData: false,
        effectiveType: null,
      });

      // Restricted navigator.connection getter throwing
      const badNav = {};
      Object.defineProperty(badNav, "connection", {
        get() {
          throw new Error("Blocked");
        },
      });
      vi.stubGlobal("navigator", badNav);
      expect(readBrowserNetworkSignals()).toEqual({
        isOnline: true,
        saveData: false,
        effectiveType: null,
      });
    });

    it("resolves Save-Data, 2G, slow-2g, 3g, 4g, and offline states deterministically without rtt/downlink", () => {
      expect(
        resolveNetworkDeliveryState({
          signals: { isOnline: true, saveData: true, effectiveType: "4g" },
        })
      ).toEqual({
        isOnline: true,
        saveData: true,
        effectiveType: "4g",
        isConstrainedNetwork: true,
        allowNonCriticalPrefetch: false,
        deliveryProfile: "data_saver",
        imageQuality: 60,
        reconnectEpoch: 0,
      });

      expect(
        resolveNetworkDeliveryState({
          signals: { isOnline: true, saveData: false, effectiveType: "2g" },
        }).deliveryProfile
      ).toBe("data_saver");

      expect(
        resolveNetworkDeliveryState({
          signals: { isOnline: true, saveData: false, effectiveType: "slow-2g" },
        }).imageQuality
      ).toBe(60);

      expect(
        resolveNetworkDeliveryState({
          signals: { isOnline: true, saveData: false, effectiveType: "3g" },
        })
      ).toMatchObject({
        isConstrainedNetwork: false,
        allowNonCriticalPrefetch: true,
        deliveryProfile: "standard",
        imageQuality: 75,
      });

      expect(
        resolveNetworkDeliveryState({
          signals: { isOnline: false, saveData: false, effectiveType: "4g" },
          reconnectEpoch: 2,
        })
      ).toEqual({
        isOnline: false,
        saveData: false,
        effectiveType: "4g",
        isConstrainedNetwork: false,
        allowNonCriticalPrefetch: false,
        deliveryProfile: "offline",
        imageQuality: 75,
        reconnectEpoch: 2,
      });
    });
  });

  describe("Component optimization & architectural isolation contracts", () => {
    it("renders MenuItemSkeleton variant='minimal' with aspect-[4/3] matching video_minimal DishCardShell", () => {
      const minimalHtml = renderToStaticMarkup(
        React.createElement(MenuItemSkeleton, { variant: "minimal" })
      );
      expect(minimalHtml).toContain("aspect-[4/3]");
      expect(minimalHtml).toContain("rounded-[24px]");
    });

    it("keeps Visual Experience Engine strictly isolated and verifies PlateStudioComposer / hotel menu Studio optimizations", () => {
      const adaptiveSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/hooks/useAdaptiveTier.ts"),
        "utf8"
      );
      expect(adaptiveSrc).not.toContain("useNetworkDelivery");
      expect(adaptiveSrc).not.toContain("navigator.connection");
      expect(adaptiveSrc).not.toContain("navigator.onLine");

      const studioSrc = fs.readFileSync(
        path.resolve(
          process.cwd(),
          "src/lib/components/storefront/PlateStudioComposer.tsx"
        ),
        "utf8"
      );
      expect(studioSrc).not.toContain('sizes="120px"');
      expect(studioSrc).toContain("hasRenderableFoodImage");
      expect(studioSrc).not.toContain("<img");

      const hotelMenuSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/hotel/menu/page.tsx"),
        "utf8"
      );
      expect(hotelMenuSrc).toContain('sizes="40px"');
      expect(hotelMenuSrc).toContain('loading="lazy"');
      expect(hotelMenuSrc).not.toContain("<img");

      const safeImgSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/components/common/SafeFoodImage.tsx"),
        "utf8"
      );
      expect(safeImgSrc).not.toContain("window.location");
      expect(safeImgSrc).not.toContain("VERCEL_PROJECT_PRODUCTION_URL ??");
      // Server-only VERCEL_PROJECT_PRODUCTION_URL (without NEXT_PUBLIC_) must not be read
      expect(safeImgSrc).not.toMatch(/[^_]VERCEL_PROJECT_PRODUCTION_URL/);
      expect(safeImgSrc).not.toMatch(/[^_]VERCEL_URL/);

      const consumerProbe = renderToStaticMarkup(
        React.createElement(() => {
          const state = useNetworkDelivery();
          return React.createElement("div", {
            "data-profile": state.deliveryProfile,
            "data-quality": state.imageQuality,
          });
        })
      );
      expect(consumerProbe).toContain('data-profile="standard"');
      expect(consumerProbe).toContain('data-quality="75"');
    });
  });
});
