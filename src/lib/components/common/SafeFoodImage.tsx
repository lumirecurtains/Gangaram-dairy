"use client";

import Image from "next/image";
import { useState } from "react";
import { Leaf, Store, User, UtensilsCrossed } from "lucide-react";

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

export type ClassifiedSafeImage =
  | { kind: "next"; src: string }
  | { kind: "native"; src: string }
  | { kind: "fallback"; src: null };

export function classifySafeImageUrl(raw: unknown): ClassifiedSafeImage {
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
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const classified = classifySafeImageUrl(src);
  const showFallback = classified.kind === "fallback" || failedSrc === classified.src;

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

  if (classified.kind === "next") {
    return (
      <Image
        src={classified.src}
        alt={alt}
        fill
        sizes={sizes}
        priority={priority}
        loading={priority ? "eager" : "lazy"}
        className={className}
        onError={() => setFailedSrc(classified.src)}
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
      onError={() => setFailedSrc(classified.src)}
    />
  );
}
