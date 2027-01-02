// ============================================================
// PUBLIC MENU CLIENT FETCHER
// Security Pre-Gate (SPG-1): Browser-safe fetcher consuming
// GET /api/v1/storefronts/[merchantId]/menu.
// Zero Firebase Client SDK or Firebase Admin SDK imports.
// ============================================================

import type { PublicMenuItemDTO } from "@/lib/storefront/serverStorefrontLoader";

const MAX_MERCHANT_ID_LENGTH = 128;

export interface PublicMenuFetchErrorDetails {
  status: number | null;
  code: string;
  retryable: boolean;
}

export class PublicMenuFetchError extends Error {
  readonly status: number | null;
  readonly code: string;
  readonly retryable: boolean;

  constructor(message: string, details: PublicMenuFetchErrorDetails) {
    super(message);
    this.name = "PublicMenuFetchError";
    this.status = details.status;
    this.code = details.code;
    this.retryable = details.retryable;
  }
}

export interface FetchPublicBranchMenuOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function isValidClientMerchantId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value === value.trim() &&
    value.length <= MAX_MERCHANT_ID_LENGTH &&
    !value.includes("/") &&
    !value.includes("\\") &&
    value !== "." &&
    value !== ".." &&
    !/[\r\n\0]/.test(value)
  );
}

function isRetryableHttpStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 408;
}

function isValidPublicMenuItemShape(raw: unknown): raw is PublicMenuItemDTO {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const item = raw as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    item.id.trim().length > 0 &&
    typeof item.name === "string" &&
    typeof item.ourPrice === "number" &&
    Number.isFinite(item.ourPrice) &&
    item.ourPrice >= 0 &&
    typeof item.isAvailable === "boolean" &&
    typeof item.veg === "boolean" &&
    typeof item.category === "string" &&
    typeof item.imageUrl === "string" &&
    typeof item.sortOrder === "number" &&
    Number.isFinite(item.sortOrder)
  );
}

/**
 * Fetches allowlisted public menu items for a LIVE storefront branch via
 * GET /api/v1/storefronts/[merchantId]/menu.
 */
export async function fetchPublicBranchMenu(
  merchantId: string,
  options: FetchPublicBranchMenuOptions = {}
): Promise<PublicMenuItemDTO[]> {
  if (!isValidClientMerchantId(merchantId)) {
    throw new PublicMenuFetchError("Invalid merchantId", {
      status: 400,
      code: "INVALID_MERCHANT_ID",
      retryable: false,
    });
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = `/api/v1/storefronts/${encodeURIComponent(merchantId)}/menu`;

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: options.signal,
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new PublicMenuFetchError("Menu request was aborted", {
        status: null,
        code: "ABORTED",
        retryable: false,
      });
    }
    throw new PublicMenuFetchError("Unable to load menu right now. Please retry.", {
      status: null,
      code: "NETWORK_ERROR",
      retryable: true,
    });
  }

  let parsedBody: unknown = null;
  let jsonParseFailed = false;
  try {
    parsedBody = await response.json();
  } catch {
    jsonParseFailed = true;
  }

  if (!response.ok) {
    const bodyObj =
      parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)
        ? (parsedBody as Record<string, unknown>)
        : null;
    const message =
      typeof bodyObj?.error === "string" && bodyObj.error.trim()
        ? bodyObj.error.trim()
        : `Failed to load menu (${response.status})`;
    const code =
      typeof bodyObj?.code === "string" && bodyObj.code.trim()
        ? bodyObj.code.trim()
        : "HTTP_ERROR";

    throw new PublicMenuFetchError(message, {
      status: response.status,
      code,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  if (
    jsonParseFailed ||
    !parsedBody ||
    typeof parsedBody !== "object" ||
    Array.isArray(parsedBody)
  ) {
    throw new PublicMenuFetchError("Received invalid menu response", {
      status: response.status,
      code: "INVALID_RESPONSE",
      retryable: true,
    });
  }

  const record = parsedBody as Record<string, unknown>;
  if (
    typeof record.merchantId === "string" &&
    record.merchantId !== merchantId
  ) {
    throw new PublicMenuFetchError("Mismatched merchant menu response", {
      status: response.status,
      code: "INVALID_RESPONSE",
      retryable: true,
    });
  }

  if (!Array.isArray(record.items)) {
    throw new PublicMenuFetchError("Received invalid menu response", {
      status: response.status,
      code: "INVALID_RESPONSE",
      retryable: true,
    });
  }

  for (const item of record.items) {
    if (!isValidPublicMenuItemShape(item)) {
      throw new PublicMenuFetchError("Received malformed menu item in response", {
        status: response.status,
        code: "INVALID_RESPONSE",
        retryable: true,
      });
    }
  }

  return record.items;
}
