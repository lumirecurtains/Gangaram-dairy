import * as crypto from "crypto";

export type CronAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 500; error: string };

/**
 * Constant-time Bearer token verification for cron endpoints (RT-NEW-04).
 * - Fails closed with HTTP 500 if server CRON_SECRET is missing or blank.
 * - Returns HTTP 401 on missing, non-Bearer, empty, or mismatched token.
 * - Uses SHA-256 32-byte digests + crypto.timingSafeEqual (never throws RangeError, never logs secret).
 */
export function verifyCronSecret(
  authHeader: string | null | undefined
): CronAuthResult {
  const cronSecret = process.env.CRON_SECRET?.trim() ?? "";
  if (!cronSecret) {
    return { ok: false, status: 500, error: "Server configuration error" };
  }

  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const provided = authHeader.slice("Bearer ".length);
  if (!provided) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const expectedDigest = crypto
    .createHash("sha256")
    .update(cronSecret, "utf8")
    .digest();
  const providedDigest = crypto
    .createHash("sha256")
    .update(provided, "utf8")
    .digest();

  if (!crypto.timingSafeEqual(expectedDigest, providedDigest)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  return { ok: true };
}
