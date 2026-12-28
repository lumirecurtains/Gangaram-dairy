// ============================================================
// TRUSTED CLIENT IP EXTRACTION (TWP-005, AUD-03, AUD-09)
// Extracts client IP ONLY from platform-verified or explicitly
// configured proxy headers. NEVER trusts spoofable leftmost
// X-Forwarded-For and NEVER hashes User-Agent / Accept-Language.
// ============================================================

import * as crypto from "crypto";
import type { NextRequest } from "next/server";

export type TrustedClientIpResult =
  | { kind: "ip"; ip: string }
  | { kind: "missing" };

export interface ExtractTrustedIpOptions {
  endpoint?: string;
  warnOnMissing?: boolean;
}

const MAX_IP_LENGTH = 128;

function sanitizeIpCandidate(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_IP_LENGTH) return null;
  // Reject control characters or whitespace inside IP string
  if (/[\s\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}

function parsePositiveIntEnv(raw: string | undefined): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function emitMissingTrustedIpWarning(endpoint: string): void {
  console.warn({
    event: "RATE_LIMIT_MISSING_TRUSTED_IP",
    endpoint,
    vercelEnv: process.env.VERCEL ?? "0",
  });
}

/**
 * Extracts a trusted client IP address from an incoming HTTP request:
 * 1. When `process.env.VERCEL === "1"`, trusts `x-vercel-forwarded-for`.
 * 2. Outside Vercel, honors explicit `process.env.TRUSTED_IP_HEADER`, or the
 *    rightmost hop from `x-forwarded-for` ONLY when `process.env.TRUSTED_PROXY_HOPS`
 *    is explicitly configured as a positive integer.
 * 3. Never falls back to client-spoofable leftmost `x-forwarded-for`, and never
 *    uses `User-Agent` or `Accept-Language`.
 */
export function extractTrustedClientIp(
  request: NextRequest | Request,
  options?: ExtractTrustedIpOptions
): TrustedClientIpResult {
  const isVercel = process.env.VERCEL === "1";

  if (isVercel) {
    const vercelForwarded = request.headers.get("x-vercel-forwarded-for");
    if (vercelForwarded) {
      const parts = vercelForwarded
        .split(",")
        .map((p) => sanitizeIpCandidate(p))
        .filter((p): p is string => p !== null);
      if (parts.length > 0) {
        return { kind: "ip", ip: parts[0] };
      }
    }
  } else {
    const configuredHeader = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
    if (configuredHeader) {
      const headerValue = request.headers.get(configuredHeader);
      if (headerValue) {
        const parts = headerValue
          .split(",")
          .map((p) => sanitizeIpCandidate(p))
          .filter((p): p is string => p !== null);
        if (parts.length > 0) {
          return { kind: "ip", ip: parts[0] };
        }
      }
    }

    const trustedProxyHops = parsePositiveIntEnv(process.env.TRUSTED_PROXY_HOPS);
    if (trustedProxyHops !== null) {
      const xff = request.headers.get("x-forwarded-for");
      if (xff) {
        const parts = xff
          .split(",")
          .map((p) => sanitizeIpCandidate(p))
          .filter((p): p is string => p !== null);
        if (parts.length >= trustedProxyHops) {
          return { kind: "ip", ip: parts[parts.length - trustedProxyHops] };
        }
      }
    }
  }

  if (options?.warnOnMissing !== false) {
    emitMissingTrustedIpWarning(options?.endpoint ?? "unknown");
  }
  return { kind: "missing" };
}

/**
 * Computes a deterministic, truncated SHA-256 hash key for a client IP within a scope.
 */
export function hashClientIpKey(ip: string, scope: string): string {
  return crypto
    .createHash("sha256")
    .update(`${scope}:${ip}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}
