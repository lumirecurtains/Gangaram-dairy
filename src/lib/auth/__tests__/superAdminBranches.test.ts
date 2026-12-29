import { describe, it, expect, vi } from "vitest";
import {
  fetchSuperAdminBranches,
  formatSuperAdminBranchLabel,
  parseAndSortSuperAdminBranches,
} from "../superAdminBranches";

function makeJsonResponse(body: Record<string, unknown>, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("superAdminBranches — authenticated branch loader", () => {
  it("sends Authorization Bearer token and cache: no-store to /api/v1/admin/delivery-zones", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeJsonResponse({
        success: true,
        branches: [
          {
            merchantId: "merchant-sitaram",
            name: "Sita Ram",
            city: "Patna",
            onboardingStatus: "SUSPENDED",
            isOnline: false,
          },
          {
            merchantId: "demo-merchant-1",
            name: "Gangaram Restaurant",
            city: "Patna",
            onboardingStatus: "LIVE",
            isOnline: true,
          },
        ],
      })
    );

    const res = await fetchSuperAdminBranches({
      getIdToken: async () => "super-admin-token",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/admin/delivery-zones");
    expect(init.method).toBe("GET");
    expect(init.cache).toBe("no-store");
    expect(init.headers).toEqual({ Authorization: "Bearer super-admin-token" });

    expect(res).toEqual({
      ok: true,
      branches: [
        {
          merchantId: "demo-merchant-1",
          name: "Gangaram Restaurant",
          city: "Patna",
          onboardingStatus: "LIVE",
          isOnline: true,
        },
        {
          merchantId: "merchant-sitaram",
          name: "Sita Ram",
          city: "Patna",
          onboardingStatus: "SUSPENDED",
          isOnline: false,
        },
      ],
    });
  });

  it("parses, deduplicates, sorts (LIVE online -> LIVE offline -> non-LIVE), and formats labels", () => {
    const sorted = parseAndSortSuperAdminBranches([
      { merchantId: "m-susp", name: "Alpha", city: "Gaya", onboardingStatus: "SUSPENDED", isOnline: true },
      { merchantId: "m-off", name: "Beta", city: "Patna", onboardingStatus: "LIVE", isOnline: false },
      { merchantId: "m-live-b", name: "Zeta", city: "", onboardingStatus: "LIVE", isOnline: true },
      { merchantId: "m-live-a", name: "Gamma", city: "Begusarai", onboardingStatus: "LIVE", isOnline: true },
      { merchantId: "m-live-a", name: "Duplicate", city: "Ignored", onboardingStatus: "SUSPENDED", isOnline: false },
      { merchantId: "  ", name: "Invalid" },
      null,
    ]);

    expect(sorted.map((b) => formatSuperAdminBranchLabel(b))).toEqual([
      "Gamma • Begusarai",
      "Zeta",
      "Beta • Patna (Offline)",
      "Alpha • Gaya (SUSPENDED)",
    ]);
  });

  it("returns clean error message on non-2xx responses and aborts cleanly on timeout/unmount", async () => {
    const forbiddenFetch = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ error: "Forbidden: Super admin only" }, 403));

    const forbidden = await fetchSuperAdminBranches({
      getIdToken: async () => "bad-token",
      fetchImpl: forbiddenFetch as unknown as typeof fetch,
    });
    expect(forbidden).toEqual({
      ok: false,
      message: "Forbidden: Super admin only",
      httpStatus: 403,
    });

    const hangingFetch = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        });
      });
    });

    const timedOut = await fetchSuperAdminBranches({
      getIdToken: async () => "tok",
      fetchImpl: hangingFetch as unknown as typeof fetch,
      timeoutMs: 15,
    });
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) expect(timedOut.message).toContain("timed out");

    const externalController = new AbortController();
    const pending = fetchSuperAdminBranches({
      getIdToken: async () => "tok",
      fetchImpl: hangingFetch as unknown as typeof fetch,
      signal: externalController.signal,
      timeoutMs: 5_000,
    });
    externalController.abort();
    const aborted = await pending;
    expect(aborted.ok).toBe(false);
  });
});
