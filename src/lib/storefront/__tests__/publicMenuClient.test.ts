import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  fetchPublicBranchMenu,
  PublicMenuFetchError,
} from "@/lib/storefront/publicMenuClient";
import type { PublicMenuItemDTO } from "@/lib/storefront/serverStorefrontLoader";

const VALID_ITEM: PublicMenuItemDTO = {
  id: "paneer-tikka",
  name: "Paneer Tikka",
  description: "Charcoal grilled cottage cheese",
  ourPrice: 280,
  aggregatorPrice: 340,
  category: "Starters",
  imageUrl: "https://images.unsplash.com/paneer.jpg",
  veg: true,
  isAvailable: true,
  sortOrder: 1,
  measureUnit: "250g",
  packingZone: "hot_meal",
  tasteProfile: { sweetSpicy: 75, lightFeast: 55 },
  purityNote: "Fresh paneer",
  freshBatchAtMs: null,
};

describe("fetchPublicBranchMenu — SPG-1 Shared Public Menu Client", () => {
  it("fetches public menu DTOs with cache: no-store and AbortSignal", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ merchantId: "branch-1", items: [VALID_ITEM] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const items = await fetchPublicBranchMenu("branch-1", {
      signal: controller.signal,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(items).toEqual([VALID_ITEM]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/storefronts/branch-1/menu",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      })
    );
  });

  it("rejects invalid merchantId locally without issuing a network request", async () => {
    const fetchMock = vi.fn();

    await expect(
      fetchPublicBranchMenu("bad/id", {
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      name: "PublicMenuFetchError",
      status: 400,
      code: "INVALID_MERCHANT_ID",
      retryable: false,
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps 404 as non-retryable and 500/429 as retryable PublicMenuFetchError", async () => {
    const fetch404 = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "Storefront menu not available",
          code: "STOREFRONT_UNAVAILABLE",
        }),
        { status: 404 }
      )
    );

    await expect(
      fetchPublicBranchMenu("branch-closed", {
        fetchImpl: fetch404 as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      status: 404,
      code: "STOREFRONT_UNAVAILABLE",
      retryable: false,
    });

    const fetch500 = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "Unable to load menu right now",
          code: "INTERNAL_ERROR",
        }),
        { status: 500 }
      )
    );

    await expect(
      fetchPublicBranchMenu("branch-1", {
        fetchImpl: fetch500 as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      status: 500,
      code: "INTERNAL_ERROR",
      retryable: true,
    });
  });

  it("handles network failures and AbortError cleanly", async () => {
    const netFail = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(
      fetchPublicBranchMenu("branch-1", {
        fetchImpl: netFail as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      status: null,
      code: "NETWORK_ERROR",
      retryable: true,
    });

    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    const abortFail = vi.fn().mockRejectedValue(abortErr);
    await expect(
      fetchPublicBranchMenu("branch-1", {
        fetchImpl: abortFail as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      status: null,
      code: "ABORTED",
      retryable: false,
    });
  });

  it("rejects malformed JSON, mismatched merchantId, and malformed item entries", async () => {
    const badJsonFetch = vi.fn().mockResolvedValue(
      new Response("not-json", { status: 200 })
    );
    await expect(
      fetchPublicBranchMenu("branch-1", {
        fetchImpl: badJsonFetch as unknown as typeof fetch,
      })
    ).rejects.toBeInstanceOf(PublicMenuFetchError);

    const mismatchedBranchFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ merchantId: "branch-2", items: [VALID_ITEM] }), {
        status: 200,
      })
    );
    await expect(
      fetchPublicBranchMenu("branch-1", {
        fetchImpl: mismatchedBranchFetch as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      retryable: true,
    });

    const malformedItemPayloads = [
      { merchantId: "branch-1", items: [{ ...VALID_ITEM, id: "" }] },
      { merchantId: "branch-1", items: [{ ...VALID_ITEM, ourPrice: -5 }] },
      { merchantId: "branch-1", items: [{ ...VALID_ITEM, isAvailable: "yes" }] },
      { merchantId: "branch-1", items: [{ ...VALID_ITEM, veg: 1 }] },
      { merchantId: "branch-1", items: [{ ...VALID_ITEM, sortOrder: null }] },
    ];

    for (const payload of malformedItemPayloads) {
      const badItemFetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(payload), { status: 200 })
      );
      await expect(
        fetchPublicBranchMenu("branch-1", {
          fetchImpl: badItemFetch as unknown as typeof fetch,
        })
      ).rejects.toMatchObject({
        code: "INVALID_RESPONSE",
        retryable: true,
      });
    }
  });

  it("keeps Firebase Admin and Client Firestore SDK dependencies completely out of publicMenuClient.ts", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/storefront/publicMenuClient.ts"),
      "utf8"
    );
    expect(src).not.toContain("firebase-admin");
    expect(src).not.toContain("firebaseAdmin");
    expect(src).not.toContain("firebase/firestore");
    expect(src).toContain("import type { PublicMenuItemDTO }");
  });
});
