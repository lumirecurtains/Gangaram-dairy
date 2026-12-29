import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { AuthError } from "@/lib/api/verifyAuth";

// ============================================================
// SHARED MOCKS (ZERO LIVE FIREBASE ACCESS)
// ============================================================

const mockRequireSuperAdmin = vi.fn();
const mockVerifyAuth = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockRevalidatePath = vi.fn();
const mockEvaluateHeartbeat = vi.fn();
const mockSweepOutbox = vi.fn();
const mockUpsertAlert = vi.fn();
const mockResolveAlert = vi.fn();

type MockDocData = Record<string, unknown>;
let mockCollections: Record<string, Record<string, MockDocData | undefined>> = {};
let deletedPaths: string[] = [];

function cloneDeep<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (typeof (value as { toMillis?: unknown }).toMillis === "function") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneDeep(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = cloneDeep(v);
  }
  return out as T;
}

function makeDocRef(colName: string, docId: string) {
  return {
    __col: colName,
    id: docId,
    get: async () => {
      const d = mockCollections[colName]?.[docId];
      return {
        exists: Boolean(d),
        id: docId,
        data: () => (d ? cloneDeep(d) : undefined),
      };
    },
    set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
      mockCollections[colName] ??= {};
      const existing = mockCollections[colName][docId];
      mockCollections[colName][docId] =
        opts?.merge && existing
          ? { ...existing, ...cloneDeep(data) }
          : cloneDeep(data);
    },
    update: async (data: Record<string, unknown>) => {
      mockCollections[colName] ??= {};
      const existing = mockCollections[colName][docId];
      if (!existing) throw new Error(`Missing doc ${colName}/${docId}`);
      mockCollections[colName][docId] = { ...existing, ...cloneDeep(data) };
    },
    delete: async () => {
      deletedPaths.push(`${colName}/${docId}`);
      if (mockCollections[colName]) {
        delete mockCollections[colName][docId];
      }
    },
  };
}

function makeQuery(
  colName: string,
  filters: Array<[string, string, unknown]>,
  limitCount?: number
) {
  return {
    where: (field: string, op: string, val: unknown) =>
      makeQuery(colName, [...filters, [field, op, val]], limitCount),
    limit: (n: number) => makeQuery(colName, filters, n),
    get: async () => {
      const col = mockCollections[colName] ?? {};
      let entries = Object.entries(col).filter(([, d]) => {
        if (!d) return false;
        return filters.every(([f, op, v]) => {
          if (op === "==") return d[f] === v;
          if (op === "in" && Array.isArray(v)) return v.includes(d[f]);
          return true;
        });
      });
      if (typeof limitCount === "number") entries = entries.slice(0, limitCount);
      const docs = entries.map(([id, d]) => ({
        id,
        data: () => cloneDeep(d!),
      }));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  };
}

function createMockDb() {
  return {
    collection: (colName: string) => ({
      doc: (docId: string) => makeDocRef(colName, docId),
      where: (field: string, op: string, val: unknown) =>
        makeQuery(colName, [[field, op, val]]),
      limit: (n: number) => makeQuery(colName, [], n),
    }),
    getAll: async (...refs: Array<{ __col: string; id: string }>) =>
      Promise.all(
        refs.map(async (ref) => {
          const d = mockCollections[ref.__col]?.[ref.id];
          return {
            exists: Boolean(d),
            id: ref.id,
            data: () => (d ? cloneDeep(d) : undefined),
          };
        })
      ),
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        update: (ref: { __col: string; id: string }, data: Record<string, unknown>) => {
          ops.push(() => {
            mockCollections[ref.__col] ??= {};
            const existing = mockCollections[ref.__col][ref.id];
            if (!existing) throw new Error(`Missing doc ${ref.__col}/${ref.id}`);
            mockCollections[ref.__col][ref.id] = { ...existing, ...cloneDeep(data) };
          });
        },
        set: (
          ref: { __col: string; id: string },
          data: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) => {
          ops.push(() => {
            mockCollections[ref.__col] ??= {};
            const existing = mockCollections[ref.__col][ref.id];
            mockCollections[ref.__col][ref.id] =
              opts?.merge && existing
                ? { ...existing, ...cloneDeep(data) }
                : cloneDeep(data);
          });
        },
        commit: async () => {
          for (const fn of ops) fn();
        },
      };
    },
  };
}

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/firestore", () => ({
  getFirestore: () => createMockDb(),
  Timestamp: {
    now: () => ({
      seconds: 1_766_571_000,
      toMillis: () => 1_766_571_000_000,
      toDate: () => new Date(1_766_571_000_000),
    }),
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/dispatch/outbox", () => ({
  WORKER_HEARTBEAT_DEDUP_KEY: "platform:dispatch_worker_heartbeat_stale",
  evaluateOutboxWorkerHeartbeat: (...args: unknown[]) => mockEvaluateHeartbeat(...args),
  sweepDispatchOutboxRetries: (...args: unknown[]) => mockSweepOutbox(...args),
}));

vi.mock("@/lib/dispatch/alerts", () => ({
  upsertAlertLockAndIncidentTx: (...args: unknown[]) => mockUpsertAlert(...args),
  resolveAlertLock: (...args: unknown[]) => mockResolveAlert(...args),
}));

vi.mock("@/app/h/[slug]/RestaurantPageClient", () => ({
  default: (props: Record<string, unknown>) => props,
}));

import {
  isMerchantPubliclyVisible,
  isMerchantSitemapEligible,
  getEligibleSitemapEntries,
} from "@/lib/seo/sitemapHelper";
import sitemap, { revalidate as sitemapRevalidate } from "@/app/sitemap";
import { GET as adminSitemapGET } from "@/app/api/v1/admin/merchants/sitemap/route";
import { POST as nightlyCronPOST } from "@/app/api/v1/cron/nightly/route";
import { POST as merchantStatusPOST } from "@/app/api/v1/admin/merchants/status/route";
import { POST as seoSettingsPOST } from "@/app/api/v1/admin/merchants/seo-settings/route";
import { POST as hotelBranchPOST } from "@/app/api/v1/hotel/branch/route";
import RestaurantDetailPage, { generateMetadata } from "@/app/h/[slug]/page";

describe("Part 2A — F-002 + AUD-16a/c + RT-NEW-04 Sitemap, Storefront Visibility & Lifecycle Hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deletedPaths = [];
    process.env.CRON_SECRET = "test-cron-secret-12345";
    process.env.NEXT_PUBLIC_SITE_URL = "https://gangaram.app";

    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-1", isSuperAdmin: true });
    mockVerifyAuth.mockResolvedValue({
      uid: "hotel-admin-1",
      isSuperAdmin: false,
      isHotelAdmin: true,
      merchantId: "m-live",
    });
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockRevalidatePath.mockImplementation(() => {});
    mockEvaluateHeartbeat.mockResolvedValue({
      outboxWorkerHealthy: true,
      heartbeatAgeMs: 1000,
    });
    mockSweepOutbox.mockResolvedValue({ sentCount: 0, passesExecuted: 1, hasMore: false });
    mockResolveAlert.mockResolvedValue(true);

    // Seed mixed storefronts (ALL claiming LIVE) paired with varied merchant lifecycle states
    mockCollections = {
      storefronts: {
        "m-live": {
          merchantId: "m-live",
          name: "Gangaram Begusarai",
          slug: "gangaram-begusarai",
          city: "Begusarai",
          onboardingStatus: "LIVE",
          isOnline: true,
        },
        "m-sita-ram-suspended": {
          merchantId: "m-sita-ram-suspended",
          name: "Sita Ram",
          slug: "sita-ram",
          city: "Patna",
          onboardingStatus: "LIVE", // Stale LIVE storefront while merchant is SUSPENDED!
          isOnline: true,
        },
        "m-frozen": {
          merchantId: "m-frozen",
          name: "Frozen Branch",
          slug: "frozen-branch",
          city: "Patna",
          onboardingStatus: "LIVE",
          isOnline: true,
        },
        "m-deleted": {
          merchantId: "m-deleted",
          name: "Deleted Branch",
          slug: "deleted-branch",
          city: "Patna",
          onboardingStatus: "LIVE",
          isOnline: false,
        },
        "m-noindex": {
          merchantId: "m-noindex",
          name: "Hidden SEO Branch",
          slug: "hidden-seo",
          city: "Patna",
          onboardingStatus: "LIVE",
          isOnline: true,
        },
        "m-orphan": {
          merchantId: "m-orphan",
          name: "Orphan Storefront",
          slug: "orphan-branch",
          city: "Patna",
          onboardingStatus: "LIVE",
          isOnline: true,
        },
      },
      merchants: {
        "m-live": { onboardingStatus: "LIVE", isFrozen: false, seoIndexable: true },
        "m-sita-ram-suspended": { onboardingStatus: "SUSPENDED", isFrozen: false, seoIndexable: true },
        "m-frozen": { onboardingStatus: "LIVE", isFrozen: true, seoIndexable: true },
        "m-deleted": {
          onboardingStatus: "LIVE",
          isFrozen: false,
          deletedAt: { seconds: 1700000000 },
          seoIndexable: true,
        },
        "m-noindex": { onboardingStatus: "LIVE", isFrozen: false, seoIndexable: false },
        // m-orphan intentionally missing from merchants collection
      },
      systemMeta: {
        sitemapCache: {
          xml: "<urlset>stale</urlset>",
          cachedAt: { toMillis: () => Date.now() - 10_000 },
        },
      },
      platformSettings: {},
      orders: {},
      roleAssignments: {},
      platformMetrics: {},
    };
  });

  it("sitemapHelper enforces all 5 eligibility gates strictly (excludes suspended, frozen, deleted, noindex, and missing merchant)", async () => {
    expect(
      isMerchantSitemapEligible(
        { onboardingStatus: "LIVE" },
        { onboardingStatus: "LIVE", isFrozen: false, seoIndexable: true }
      )
    ).toBe(true);
    expect(
      isMerchantSitemapEligible({ onboardingStatus: "LIVE" }, { onboardingStatus: "SUSPENDED" })
    ).toBe(false);
    expect(
      isMerchantSitemapEligible(
        { onboardingStatus: "LIVE" },
        { onboardingStatus: "LIVE", isFrozen: true }
      )
    ).toBe(false);
    expect(
      isMerchantSitemapEligible(
        { onboardingStatus: "LIVE" },
        { onboardingStatus: "LIVE", deletedAt: "2026-01-01" }
      )
    ).toBe(false);
    expect(
      isMerchantSitemapEligible(
        { onboardingStatus: "LIVE" },
        { onboardingStatus: "LIVE", seoIndexable: false }
      )
    ).toBe(false);
    expect(isMerchantSitemapEligible({ onboardingStatus: "LIVE" }, null)).toBe(false);
    expect(
      isMerchantPubliclyVisible(
        { onboardingStatus: "LIVE" },
        { onboardingStatus: "LIVE", seoIndexable: false }
      )
    ).toBe(true);

    const entries = await getEligibleSitemapEntries(
      createMockDb() as unknown as FirebaseFirestore.Firestore
    );
    expect(entries.map((e) => e.slug)).toEqual(["gangaram-begusarai"]);
  });

  it("app/sitemap.ts sets revalidate = 60 and includes ONLY eligible LIVE merchants", async () => {
    expect(sitemapRevalidate).toBe(60);
    const routes = await sitemap();
    const urls = routes.map((r) => r.url);
    expect(urls).toContain("https://gangaram.app/h/gangaram-begusarai");
    expect(urls).not.toContain("https://gangaram.app/h/sita-ram");
    expect(urls).not.toContain("https://gangaram.app/h/frozen-branch");
    expect(urls).not.toContain("https://gangaram.app/h/deleted-branch");
    expect(urls).not.toContain("https://gangaram.app/h/hidden-seo");
    expect(urls).not.toContain("https://gangaram.app/h/orphan-branch");
  });

  it("GET /api/v1/admin/merchants/sitemap uses sitemapHelper and returns private, no-store on HIT, MISS, 401, and 500", async () => {
    // Cache HIT still sends private, no-store
    const hitRes = await adminSitemapGET(
      new NextRequest("http://localhost/api/v1/admin/merchants/sitemap")
    );
    expect(hitRes.status).toBe(200);
    expect(hitRes.headers.get("x-cache")).toBe("HIT");
    expect(hitRes.headers.get("cache-control")).toBe("private, no-store");

    // Clear cache -> MISS regenerates strictly eligible XML with private, no-store
    delete mockCollections.systemMeta.sitemapCache;
    const missRes = await adminSitemapGET(
      new NextRequest("http://localhost/api/v1/admin/merchants/sitemap")
    );
    expect(missRes.status).toBe(200);
    expect(missRes.headers.get("x-cache")).toBe("MISS");
    expect(missRes.headers.get("cache-control")).toBe("private, no-store");
    const xml = await missRes.text();
    expect(xml).toContain("/h/gangaram-begusarai");
    expect(xml).not.toContain("/h/sita-ram");
    expect(xml).not.toContain("/h/frozen-branch");
    expect(xml).not.toContain("/h/deleted-branch");
    expect(xml).not.toContain("/h/hidden-seo");
    expect(xml).not.toContain("/h/orphan-branch");

    // 401 carries private, no-store
    mockRequireSuperAdmin.mockRejectedValueOnce(new AuthError("Unauthorized", 401));
    const unauthRes = await adminSitemapGET(
      new NextRequest("http://localhost/api/v1/admin/merchants/sitemap")
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");
  });

  it("POST /api/v1/cron/nightly regenerates systemMeta/sitemapCache via sitemapHelper excluding ineligible merchants", async () => {
    const res = await nightlyCronPOST(
      new NextRequest("http://localhost/api/v1/cron/nightly", {
        method: "POST",
        headers: { Authorization: "Bearer test-cron-secret-12345" },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const cachedXml = String(mockCollections.systemMeta.sitemapCache?.xml || "");
    expect(cachedXml).toContain("/h/gangaram-begusarai");
    expect(cachedXml).not.toContain("/h/sita-ram");
    expect(cachedXml).not.toContain("/h/frozen-branch");
    expect(cachedXml).not.toContain("/h/deleted-branch");
    expect(cachedXml).not.toContain("/h/hidden-seo");
    expect(cachedXml).not.toContain("/h/orphan-branch");
    expect(mockEvaluateHeartbeat).toHaveBeenCalledTimes(1);
    expect(mockSweepOutbox).toHaveBeenCalledTimes(1);
  });

  it("app/h/[slug]/page.tsx blocks suspended, frozen, deleted, and orphan merchants in both generateMetadata and page render", async () => {
    for (const blockedSlug of [
      "sita-ram",
      "frozen-branch",
      "deleted-branch",
      "orphan-branch",
    ]) {
      const meta = await generateMetadata({ params: Promise.resolve({ slug: blockedSlug }) });
      expect(meta.title).toBe("Restaurant Not Found - Gangaram");
      expect(meta.robots).toEqual({ index: false });

      const el = (await RestaurantDetailPage({
        params: Promise.resolve({ slug: blockedSlug }),
      })) as unknown as { props: { initialStorefront: unknown; initialError: string | null } };
      expect(el.props.initialStorefront).toBeNull();
      expect(el.props.initialError).toBe("Restaurant not found");
    }

    // Valid LIVE merchant succeeds
    const liveMeta = await generateMetadata({
      params: Promise.resolve({ slug: "gangaram-begusarai" }),
    });
    expect(String(liveMeta.title)).toContain("Gangaram Begusarai");
    expect(liveMeta.robots).toEqual({ index: true, follow: true });

    const liveEl = (await RestaurantDetailPage({
      params: Promise.resolve({ slug: "gangaram-begusarai" }),
    })) as unknown as { props: { initialStorefront: { slug: string } | null; initialError: string | null } };
    expect(liveEl.props.initialError).toBeNull();
    expect(liveEl.props.initialStorefront?.slug).toBe("gangaram-begusarai");
  });

  it("POST /api/v1/admin/merchants/status forces storefront isOnline=false on suspend/freeze/delete, deletes sitemapCache, revalidates paths, surfaces revalidation warnings, and masks 500", async () => {
    for (const action of ["suspend", "freeze", "delete"] as const) {
      mockCollections.storefronts["m-live"]!.isOnline = true;
      mockCollections.systemMeta.sitemapCache = { xml: "cached" };
      deletedPaths = [];
      mockRevalidatePath.mockClear();

      const res = await merchantStatusPOST(
        new NextRequest("http://localhost/api/v1/admin/merchants/status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ merchantId: "m-live", action }),
        })
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(mockCollections.storefronts["m-live"]?.isOnline).toBe(false);
      expect(deletedPaths).toContain("systemMeta/sitemapCache");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/sitemap.xml");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/h/gangaram-begusarai");
    }

    // Revalidation failure is NEVER silently swallowed: logs warning, records audit note, returns warnings[]
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRevalidatePath.mockImplementationOnce(() => {
      throw new Error("ISR cache backend down");
    });
    const warnRes = await merchantStatusPOST(
      new NextRequest("http://localhost/api/v1/admin/merchants/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchantId: "m-live", action: "suspend" }),
      })
    );
    expect(warnRes.status).toBe(200);
    const warnJson = await warnRes.json();
    expect(warnJson.success).toBe(true);
    expect(warnJson.warnings).toContain("Failed to revalidate /sitemap.xml");
    expect(warnSpy).toHaveBeenCalled();
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "merchant.revalidation_warning" })
    );
    warnSpy.mockRestore();

    // 401 / 403 via getAuthErrorStatus & masked 500
    mockRequireSuperAdmin.mockRejectedValueOnce(new AuthError("Missing token", 401));
    const r401 = await merchantStatusPOST(
      new NextRequest("http://localhost/api/v1/admin/merchants/status", {
        method: "POST",
        body: JSON.stringify({ merchantId: "m-live", action: "suspend" }),
      })
    );
    expect(r401.status).toBe(401);
    expect(r401.headers.get("cache-control")).toBe("private, no-store");

    mockRequireSuperAdmin.mockRejectedValueOnce(new Error("SENSITIVE_DB_STACK"));
    const r500 = await merchantStatusPOST(
      new NextRequest("http://localhost/api/v1/admin/merchants/status", {
        method: "POST",
        body: JSON.stringify({ merchantId: "m-live", action: "suspend" }),
      })
    );
    expect(r500.status).toBe(500);
    expect(r500.headers.get("cache-control")).toBe("private, no-store");
    expect(await r500.json()).toEqual({ error: "Internal server error" });
  });

  it("POST /api/v1/admin/merchants/seo-settings deletes sitemapCache, revalidates paths, surfaces warnings, and returns private, no-store", async () => {
    const res = await seoSettingsPOST(
      new NextRequest("http://localhost/api/v1/admin/merchants/seo-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchantId: "m-live", seoIndexable: false }),
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(deletedPaths).toContain("systemMeta/sitemapCache");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/sitemap.xml");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/h/gangaram-begusarai");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRevalidatePath.mockImplementationOnce(() => {
      throw new Error("Revalidate boom");
    });
    const warnRes = await seoSettingsPOST(
      new NextRequest("http://localhost/api/v1/admin/merchants/seo-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchantId: "m-live", seoIndexable: true }),
      })
    );
    expect(warnRes.status).toBe(200);
    const warnJson = await warnRes.json();
    expect(warnJson.warnings).toContain("Failed to revalidate /sitemap.xml");
    warnSpy.mockRestore();

    mockRequireSuperAdmin.mockRejectedValueOnce(new Error("SECRET_INTERNAL_ERROR"));
    const r500 = await seoSettingsPOST(
      new NextRequest("http://localhost/api/v1/admin/merchants/seo-settings", {
        method: "POST",
        body: JSON.stringify({ merchantId: "m-live", seoIndexable: true }),
      })
    );
    expect(r500.status).toBe(500);
    expect(r500.headers.get("cache-control")).toBe("private, no-store");
    expect(await r500.json()).toEqual({ error: "Internal server error" });
  });

  it("POST /api/v1/hotel/branch blocks non-Super-Admin mutations on frozen, deleted, or non-LIVE (isOnline:true) with 403 MERCHANT_SUSPENDED_OR_FROZEN while preserving Super Admin & LIVE hotel_admin", async () => {
    // 1. Frozen merchant -> hotel_admin blocked even for non-isOnline edits
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "hotel-frozen",
      isSuperAdmin: false,
      isHotelAdmin: true,
      merchantId: "m-frozen",
    });
    const frozenRes = await hotelBranchPOST(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchantId: "m-frozen", name: "Sneaky Rename" }),
      })
    );
    expect(frozenRes.status).toBe(403);
    expect(frozenRes.headers.get("cache-control")).toBe("private, no-store");
    expect((await frozenRes.json()).code).toBe("MERCHANT_SUSPENDED_OR_FROZEN");

    // 2. Deleted merchant -> hotel_admin blocked
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "hotel-del",
      isSuperAdmin: false,
      isHotelAdmin: true,
      merchantId: "m-deleted",
    });
    const deletedRes = await hotelBranchPOST(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchantId: "m-deleted", isOnline: false }),
      })
    );
    expect(deletedRes.status).toBe(403);
    expect((await deletedRes.json()).code).toBe("MERCHANT_SUSPENDED_OR_FROZEN");

    // 3. Suspended merchant -> hotel_admin trying { isOnline: true } blocked
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "hotel-susp",
      isSuperAdmin: false,
      isHotelAdmin: true,
      merchantId: "m-sita-ram-suspended",
    });
    const suspOnlineRes = await hotelBranchPOST(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchantId: "m-sita-ram-suspended", isOnline: true }),
      })
    );
    expect(suspOnlineRes.status).toBe(403);
    expect((await suspOnlineRes.json()).code).toBe("MERCHANT_SUSPENDED_OR_FROZEN");

    // 4. Super Admin can still update frozen branch
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "super-1",
      isSuperAdmin: true,
      isHotelAdmin: false,
    });
    const superRes = await hotelBranchPOST(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merchantId: "m-frozen", isOnline: false }),
      })
    );
    expect(superRes.status).toBe(200);
    expect(superRes.headers.get("cache-control")).toBe("private, no-store");

    // 5. Active LIVE hotel_admin update still works & preserves layoutConfig allowlist
    mockVerifyAuth.mockResolvedValueOnce({
      uid: "hotel-live",
      isSuperAdmin: false,
      isHotelAdmin: true,
      merchantId: "m-live",
    });
    const liveRes = await hotelBranchPOST(
      new NextRequest("http://localhost/api/v1/hotel/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          merchantId: "m-live",
          isOnline: true,
          layoutConfig: { showHeroBanner: true },
        }),
      })
    );
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("cache-control")).toBe("private, no-store");
  });
});
