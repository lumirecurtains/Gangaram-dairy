"use client";

import Image from "next/image";
import { useState } from "react";
import { Leaf, Store, User, UtensilsCrossed } from "lucide-react";
import { useNetworkDelivery } from "@/lib/hooks/useNetworkDelivery";

/**
 * Exact hostname allowlist matching next.config.ts images.remotePatterns.
 * Kept strictly allowlisted with zero wildcard hosts.
 */
export const ALLOWED_NEXT_IMAGE_HOSTS: ReadonlySet<string> = new Set([
  "firebasestorage.googleapis.com",
  "lh3.googleusercontent.com",
  "images.unsplash.com",
  "plus.unsplash.com",
]);

/**
 * Exact 19 approved local Studio asset paths matching next.config.ts images.localPatterns.
 */
export const APPROVED_STUDIO_ASSET_PATHS: ReadonlySet<string> = new Set([
  "/studio/dishes/butter-chicken.png",
  "/studio/dishes/butter-naan.png",
  "/studio/dishes/chicken-biryani.png",
  "/studio/dishes/dal-makhani.png",
  "/studio/dishes/mango-lassi.png",
  "/studio/dishes/paneer-tikka.png",
  "/studio/dishes/punjabi-samosa.png",
  "/studio/dishes/rasmalai.png",
  "/studio/dishes/shahi-paneer.png",
  "/studio/dishes/veg-biryani.png",
  "/studio/vessels/ceramic-plate.png",
  "/studio/vessels/kraft-box-open.png",
  "/studio/vessels/mithai-box-open.png",
  "/studio/avatars/boy-cool.png",
  "/studio/avatars/boy-heart.png",
  "/studio/avatars/boy-joy.png",
  "/studio/avatars/girl-blush.png",
  "/studio/avatars/girl-star.png",
  "/studio/avatars/girl-wink.png",
]);

const APPROVED_LEGACY_GITHUB_PREFIXES: readonly string[] = [
  "/lumirecurtains/Gangaram-dairy/feat/video-clean-ui/public",
  "/lumirecurtains/Gangaram-dairy/main/public",
];

function normalizeTrustedHttpsOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const candidate = trimmed.includes("://")
    ? trimmed
    : /^[^/\s?#@:]+$/.test(trimmed)
      ? `https://${trimmed}`
      : "";

  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Reads only client-visible NEXT_PUBLIC_* origins so SSR and initial client
 * hydration always produce identical Studio path classification.
 */
export function getConfiguredTrustedOrigins(): ReadonlySet<string> {
  const origins = new Set<string>();
  const candidates = [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.NEXT_PUBLIC_VERCEL_URL,
    process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeTrustedHttpsOrigin(candidate);
    if (normalized) origins.add(normalized);
  }
  return origins;
}

export type SafeImageFallbackVariant = "veg" | "non_veg" | "neutral" | "store" | "avatar";

/**
 * Strictly validates an image URL via the standard URL parser.
 * Accepts HTTPS URLs with a valid hostname and zero embedded credentials.
 * Rejects malformed URLs, HTTP, javascript:, data:, blob:, and credential-bearing URLs.
 */
export function getSafeHttpsImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Normalizes approved local Studio paths, configured trusted-origin Studio URLs,
 * and exact legacy GitHub raw dish URLs to canonical `/studio/...` paths.
 * Rejects arbitrary relative paths, query strings, fragments, encoded traversal,
 * credentials, and unapproved origins.
 */
export function resolveSafeStudioAssetPath(
  raw: unknown,
  trustedOriginsOverride?: ReadonlyArray<string>
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (
    /[\r\n\0\s]/.test(trimmed) ||
    trimmed.includes("%") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return null;
  }

  if (trimmed.startsWith("/")) {
    return APPROVED_STUDIO_ASSET_PATHS.has(trimmed) ? trimmed : null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (
    parsed.pathname.includes("//") ||
    parsed.pathname.includes("..") ||
    parsed.pathname.includes("\\") ||
    parsed.pathname.includes("%")
  ) {
    return null;
  }

  const trustedOrigins = trustedOriginsOverride
    ? new Set(
        trustedOriginsOverride
          .map((o) => normalizeTrustedHttpsOrigin(o))
          .filter((o): o is string => o !== null)
      )
    : getConfiguredTrustedOrigins();

  if (
    trustedOrigins.has(parsed.origin.toLowerCase()) &&
    APPROVED_STUDIO_ASSET_PATHS.has(parsed.pathname)
  ) {
    return parsed.pathname;
  }

  if (
    parsed.hostname.toLowerCase() === "raw.githubusercontent.com" &&
    parsed.port === ""
  ) {
    for (const prefix of APPROVED_LEGACY_GITHUB_PREFIXES) {
      if (parsed.pathname.startsWith(prefix)) {
        const studioPath = parsed.pathname.slice(prefix.length);
        if (
          studioPath.startsWith("/studio/dishes/") &&
          APPROVED_STUDIO_ASSET_PATHS.has(studioPath)
        ) {
          return studioPath;
        }
      }
    }
  }

  return null;
}

export type ClassifiedSafeImage =
  | { kind: "next"; src: string }
  | { kind: "native"; src: string }
  | { kind: "fallback"; src: null };

export function classifySafeImageUrl(
  raw: unknown,
  trustedOriginsOverride?: ReadonlyArray<string>
): ClassifiedSafeImage {
  const studioPath = resolveSafeStudioAssetPath(raw, trustedOriginsOverride);
  if (studioPath) {
    return { kind: "next", src: studioPath };
  }

  const safeSrc = getSafeHttpsImageUrl(raw);
  if (!safeSrc) {
    return { kind: "fallback", src: null };
  }

  try {
    const host = new URL(safeSrc).hostname.toLowerCase();
    if (ALLOWED_NEXT_IMAGE_HOSTS.has(host)) {
      return { kind: "next", src: safeSrc };
    }
    return { kind: "native", src: safeSrc };
  } catch {
    return { kind: "fallback", src: null };
  }
}

export function hasRenderableFoodImage(
  raw: unknown,
  trustedOriginsOverride?: ReadonlyArray<string>
): boolean {
  return classifySafeImageUrl(raw, trustedOriginsOverride).kind !== "fallback";
}

export interface SafeFoodImageProps {
  src?: string | null;
  alt: string;
  sizes: string;
  className?: string;
  priority?: boolean;
  fallbackVariant?: SafeImageFallbackVariant;
  fallbackShape?: "default" | "circle";
  fallbackLabel?: string;
}

export function SafeFoodImage({
  src,
  alt,
  sizes,
  className = "object-cover",
  priority = false,
  fallbackVariant = "neutral",
  fallbackShape = "default",
  fallbackLabel,
}: SafeFoodImageProps) {
  const { imageQuality, reconnectEpoch } = useNetworkDelivery();
  const [failedState, setFailedState] = useState<{
    src: string;
    failedAtEpoch: number;
  } | null>(null);
  const classified = classifySafeImageUrl(src);
  const showFallback =
    classified.kind === "fallback" ||
    (failedState !== null &&
      failedState.src === classified.src &&
      failedState.failedAtEpoch === reconnectEpoch);

  if (showFallback) {
    return (
      <div
        className={`w-full h-full flex items-center justify-center ${
          fallbackShape === "circle"
            ? "rounded-full border-2 border-white dark:border-white/20 shadow-sm"
            : ""
        }`}
        style={{ background: "var(--surface-muted)" }}
        aria-hidden={alt === "" ? "true" : undefined}
        role={alt !== "" ? "img" : undefined}
        aria-label={alt !== "" ? alt : undefined}
      >
        {fallbackVariant === "veg" && (
          <Leaf
            className="w-8 h-8 opacity-35"
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
        )}
        {fallbackVariant === "non_veg" && (
          <UtensilsCrossed
            className="w-8 h-8 opacity-35"
            style={{ color: "var(--error)" }}
            aria-hidden="true"
          />
        )}
        {fallbackVariant === "store" && (
          <Store
            className="w-12 h-12 opacity-30"
            style={{ color: "var(--primary)" }}
            aria-hidden="true"
          />
        )}
        {fallbackVariant === "avatar" &&
          (fallbackLabel ? (
            <span
              className="text-2xl font-bold select-none"
              style={{ color: "var(--primary)" }}
              aria-hidden="true"
            >
              {fallbackLabel[0].toUpperCase()}
            </span>
          ) : (
            <User
              className="w-8 h-8 opacity-40"
              style={{ color: "var(--primary)" }}
              aria-hidden="true"
            />
          ))}
        {fallbackVariant === "neutral" && (
          <UtensilsCrossed
            className="w-8 h-8 opacity-30"
            style={{ color: "var(--text-secondary)" }}
            aria-hidden="true"
          />
        )}
      </div>
    );
  }

  const handleImageError = () => {
    setFailedState((prev) =>
      prev &&
      prev.src === classified.src &&
      prev.failedAtEpoch === reconnectEpoch
        ? prev
        : { src: classified.src, failedAtEpoch: reconnectEpoch }
    );
  };

  const handleImageLoad = () => {
    setFailedState((prev) =>
      prev && prev.src === classified.src ? null : prev
    );
  };

  if (classified.kind === "next") {
    return (
      <Image
        src={classified.src}
        alt={alt}
        fill
        sizes={sizes}
        quality={imageQuality}
        priority={priority}
        loading={priority ? "eager" : "lazy"}
        className={className}
        onLoad={handleImageLoad}
        onError={handleImageError}
      />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={classified.src}
      alt={alt}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      className={`w-full h-full ${className}`}
      onLoad={handleImageLoad}
      onError={handleImageError}
    />
  );
}
