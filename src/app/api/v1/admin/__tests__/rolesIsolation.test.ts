import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSuperAdmin = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockWriteAuditLog = vi.fn();
const mockGetUser = vi.fn();
const mockSetCustomUserClaims = vi.fn();
const mockRevokeRefreshTokens = vi.fn();

type MockDocData = Record<string, unknown>;
let mockDocs: Record<string, MockDocData | undefined> = {};
let txOps: Array<{ op: "create" | "update" | "set"; path: string; payload: Record<string, unknown> }> = [];

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function makeDocRef(fullPath: string) {
  const id = fullPath.split("/").pop()!;
  return {
    __path: fullPath,
    id,
    get: async () => {
      const data = mockDocs[fullPath];
      return {
        exists: Boolean(data),
        id,
        data: () => (data ? cloneDeep(data) : undefined),
      };
    },
    set: async (payload: Record<string, unknown>, opts?: { merge?: boolean }) => {
      if (opts?.merge && mockDocs[fullPath]) {
        mockDocs[fullPath] = { ...mockDocs[fullPath], ...cloneDeep(payload) };
      } else {
        mockDocs[fullPath] = cloneDeep(payload);
      }
    },
    update: async (payload: Record<string, unknown>) => {
      if (!mockDocs[fullPath]) throw new Error(`Document not found: ${fullPath}`);
      mockDocs[fullPath] = { ...mockDocs[fullPath], ...cloneDeep(payload) };
    },
  };
}

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    requireSuperAdmin: (...args: unknown[]) => mockRequireSuperAdmin(...args),
  };
});

vi.mock("@/lib/security/rateLimiter", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

vi.mock("@/lib/admin/auditLogger", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: () => ({}),
}));

vi.mock("firebase-admin/auth", () => ({
  getAuth: () => ({
    getUser: (...args: unknown[]) => mockGetUser(...args),
    setCustomUserClaims: (...args: unknown[]) => mockSetCustomUserClaims(...args),
    revokeRefreshTokens: (...args: unknown[]) => mockRevokeRefreshTokens(...args),
  }),
}));

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    serverTimestamp: () => "__SERVER_TS__",
  },
  Timestamp: {
    now: () => ({ _seconds: 1_766_571_000, _nanoseconds: 0 }),
  },
  getFirestore: () => ({
    collection: (colPath: string) => ({
      doc: (docId: string) => makeDocRef(`${colPath}/${docId}`),
    }),
    runTransaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (ref: { get: () => Promise<unknown> }) => ref.get(),
        create: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            if (mockDocs[ref.__path]) throw new Error(`Already exists: ${ref.__path}`);
            txOps.push({ op: "create", path: ref.__path, payload: cloneDeep(payload) });
            mockDocs[ref.__path] = cloneDeep(payload);
          });
        },
        update: (ref: { __path: string }, payload: Record<string, unknown>) => {
          staged.push(() => {
            if (!mockDocs[ref.__path]) throw new Error(`Not found: ${ref.__path}`);
            txOps.push({ op: "update", path: ref.__path, payload: cloneDeep(payload) });
            mockDocs[ref.__path] = { ...mockDocs[ref.__path], ...cloneDeep(payload) };
          });
        },
        set: (
          ref: { __path: string },
          payload: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) => {
          staged.push(() => {
            txOps.push({ op: "set", path: ref.__path, payload: cloneDeep(payload) });
            if (opts?.merge && mockDocs[ref.__path]) {
              mockDocs[ref.__path] = { ...mockDocs[ref.__path], ...cloneDeep(payload) };
            } else {
              mockDocs[ref.__path] = cloneDeep(payload);
            }
          });
        },
      };
      const result = await cb(tx);
      for (const apply of staged) apply();
      return result;
    },
  }),
}));

import { POST as rolesPOST } from "../roles/route";

function makeReq(body: unknown) {
  return new NextRequest("http://localhost/api/v1/admin/roles", {
    method: "POST",
    headers: {
      Authorization: "Bearer super-admin-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("Batch 6 — POST /api/v1/admin/roles Merchant Scope, Rider Preservation & Canonical Revoke", () => {
  beforeEach(() => {
    mockDocs = {};
    txOps = [];
    vi.clearAllMocks();

    mockRequireSuperAdmin.mockResolvedValue({ uid: "super-admin-1", isSuperAdmin: true });
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 0, resetAt: 0 });
    mockWriteAuditLog.mockResolvedValue(undefined);
    mockSetCustomUserClaims.mockResolvedValue(undefined);
    mockRevokeRefreshTokens.mockResolvedValue(undefined);
    mockGetUser.mockResolvedValue({ uid: "target-1", customClaims: {} });

    mockDocs["merchants/branch-a"] = {
      onboardingStatus: "LIVE",
      dispatchGroupId: "dg-north",
    };
    mockDocs["merchants/branch-b"] = {
      onboardingStatus: "LIVE",
      dispatchGroupId: "dg-south",
    };
    mockDocs["merchants/branch-no-dg"] = {
      onboardingStatus: "LIVE",
    };
  });

  // =========================================================================
  // 1. MERCHANT-SCOPED GRANTS (hotel_admin, merchant_staff, rider)
  // =========================================================================
  it("requires valid existing merchantId for hotel_admin, merchant_staff, and rider grants and writes claims + roleAssignments", async () => {
    // Missing merchantId -> 400
    for (const role of ["hotel_admin", "merchant_staff", "rider"]) {
      const missing = await rolesPOST(makeReq({ targetUid: "u-1", action: "grant", role }));
      expect(missing.status).toBe(400);

      const malformed = await rolesPOST(
        makeReq({ targetUid: "u-1", action: "grant", role, merchantId: " bad/id " })
      );
      expect(malformed.status).toBe(400);

      const nonexistent = await rolesPOST(
        makeReq({ targetUid: "u-1", action: "grant", role, merchantId: "ghost-branch" })
      );
      expect(nonexistent.status).toBe(404);
    }
    expect(mockSetCustomUserClaims).not.toHaveBeenCalled();

    // Valid hotel_admin grant
    const rHotel = await rolesPOST(
      makeReq({
        targetUid: "hotel-u1",
        action: "grant",
        role: "hotel_admin",
        merchantId: "branch-a",
      })
    );
    expect(rHotel.status).toBe(200);
    expect(mockSetCustomUserClaims).toHaveBeenCalledWith("hotel-u1", {
      hotel_admin: true,
      merchantId: "branch-a",
    });
    expect(mockDocs["roleAssignments/hotel-u1"]?.hotel_admin).toBe(true);
    expect(mockDocs["roleAssignments/hotel-u1"]?.merchantId).toBe("branch-a");

    // Valid merchant_staff grant
    const rStaff = await rolesPOST(
      makeReq({
        targetUid: "staff-u1",
        action: "grant",
        role: "merchant_staff",
        merchantId: "branch-b",
      })
    );
    expect(rStaff.status).toBe(200);
    expect(mockSetCustomUserClaims).toHaveBeenCalledWith("staff-u1", {
      merchant_staff: true,
      merchantId: "branch-b",
    });
    expect(mockDocs["roleAssignments/staff-u1"]?.merchantId).toBe("branch-b");

    // Valid rider grant uses the SAME transactional riderStates initialization as assign_rider
    const rRiderGrant = await rolesPOST(
      makeReq({
        targetUid: "rider-grant-1",
        action: "grant",
        role: "rider",
        merchantId: "branch-a",
        dispatchGroupId: "CLIENT_SPOOFED_DG", // Must be ignored!
      })
    );
    expect(rRiderGrant.status).toBe(200);
    expect(mockSetCustomUserClaims).toHaveBeenCalledWith("rider-grant-1", {
      rider: true,
      merchantId: "branch-a",
    });
    expect(mockDocs["riderStates/rider-grant-1"]?.primaryMerchantId).toBe("branch-a");
    expect(mockDocs["riderStates/rider-grant-1"]?.dispatchGroupId).toBe("dg-north");
    expect(mockDocs["riderStates/rider-grant-1"]?.availabilityStatus).toBe("OFFLINE");
    expect("activeOrderIds" in (mockDocs["riderStates/rider-grant-1"] ?? {})).toBe(false);
    expect("activeOrderCount" in (mockDocs["riderStates/rider-grant-1"] ?? {})).toBe(false);
  });

  // =========================================================================
  // 2. ALL 8 RIDER STATE PRESERVATION & INITIALIZATION REGRESSION TESTS (Correction C)
  // =========================================================================
  it("assign_rider rejects missing/invalid/nonexistent merchantId and ignores client-supplied dispatchGroupId", async () => {
    expect((await rolesPOST(makeReq({ targetUid: "r1", action: "assign_rider" }))).status).toBe(400);
    expect(
      (await rolesPOST(makeReq({ targetUid: "r1", action: "assign_rider", merchantId: "bad/id" })))
        .status
    ).toBe(400);
    expect(
      (
        await rolesPOST(
          makeReq({ targetUid: "r1", action: "assign_rider", merchantId: "does-not-exist" })
        )
      ).status
    ).toBe(404);
    expect(mockSetCustomUserClaims).not.toHaveBeenCalled();
  });

  it("preserves ALL live presence, heartbeat, active orders, capacity, and dispatch fields on existing Online & Offline riders", async () => {
    // 1. Existing ONLINE rider with active orders, heartbeat, capacity overrides & deliverFirstOrderId
    const existingOnlineState = {
      riderUid: "rider-online-1",
      primaryMerchantId: "branch-a",
      dispatchGroupId: "dg-north",
      availabilityStatus: "ONLINE",
      lastHeartbeatAt: { _seconds: 1_766_570_900 },
      lastOnlineAt: { _seconds: 1_766_560_000 },
      lastOfflineAt: { _seconds: 1_766_500_000 },
      activeOrderIds: ["ord-101", "ord-102"],
      activeOrderCount: 2,
      deliverFirstOrderId: "ord-101",
      maxActiveOrdersOverride: 5,
      capacitySeededAt: { _seconds: 1_766_550_000 },
      createdAt: { _seconds: 1_766_400_000 },
      updatedAt: { _seconds: 1_766_570_900 },
      updatedBy: "system",
    };
    mockDocs["riderStates/rider-online-1"] = cloneDeep(existingOnlineState);

    const rReassign = await rolesPOST(
      makeReq({
        targetUid: "rider-online-1",
        action: "assign_rider",
        merchantId: "branch-b",
        dispatchGroupId: "SPOOFED_GROUP",
      })
    );
    expect(rReassign.status).toBe(200);

    // Must use tx.update with ONLY { primaryMerchantId, dispatchGroupId, updatedAt, updatedBy }
    expect(txOps).toHaveLength(1);
    expect(txOps[0].op).toBe("update");
    expect(Object.keys(txOps[0].payload).sort()).toEqual([
      "dispatchGroupId",
      "primaryMerchantId",
      "updatedAt",
      "updatedBy",
    ]);

    const afterOnline = mockDocs["riderStates/rider-online-1"]!;
    expect(afterOnline.primaryMerchantId).toBe("branch-b");
    expect(afterOnline.dispatchGroupId).toBe("dg-south"); // Strictly mirrored from merchants/branch-b
    expect(afterOnline.availabilityStatus).toBe("ONLINE"); // NEVER reset to OFFLINE!
    expect(afterOnline.lastHeartbeatAt).toEqual(existingOnlineState.lastHeartbeatAt);
    expect(afterOnline.lastOnlineAt).toEqual(existingOnlineState.lastOnlineAt);
    expect(afterOnline.lastOfflineAt).toEqual(existingOnlineState.lastOfflineAt);
    expect(afterOnline.activeOrderIds).toEqual(["ord-101", "ord-102"]);
    expect(afterOnline.activeOrderCount).toBe(2);
    expect(afterOnline.deliverFirstOrderId).toBe("ord-101");
    expect(afterOnline.maxActiveOrdersOverride).toBe(5);
    expect(afterOnline.capacitySeededAt).toEqual(existingOnlineState.capacitySeededAt);
    expect(afterOnline.createdAt).toEqual(existingOnlineState.createdAt);
    expect(afterOnline.riderUid).toBe("rider-online-1");

    // 2. Existing OFFLINE rider retains OFFLINE & timestamps
    const existingOfflineState = {
      riderUid: "rider-offline-1",
      primaryMerchantId: "branch-a",
      dispatchGroupId: "dg-north",
      availabilityStatus: "OFFLINE",
      lastHeartbeatAt: { _seconds: 1_766_510_000 },
      lastOnlineAt: { _seconds: 1_766_500_000 },
      lastOfflineAt: { _seconds: 1_766_510_050 },
      activeOrderIds: [],
      activeOrderCount: 0,
      createdAt: { _seconds: 1_766_400_000 },
    };
    mockDocs["riderStates/rider-offline-1"] = cloneDeep(existingOfflineState);

    const rOffline = await rolesPOST(
      makeReq({ targetUid: "rider-offline-1", action: "assign_rider", merchantId: "branch-no-dg" })
    );
    expect(rOffline.status).toBe(200);
    const afterOffline = mockDocs["riderStates/rider-offline-1"]!;
    expect(afterOffline.availabilityStatus).toBe("OFFLINE");
    expect(afterOffline.lastHeartbeatAt).toEqual(existingOfflineState.lastHeartbeatAt);
    expect(afterOffline.dispatchGroupId).toBeNull();
    expect(afterOffline.primaryMerchantId).toBe("branch-no-dg");

    // 3. Repeated assign_rider is idempotent and non-destructive
    const rRepeat = await rolesPOST(
      makeReq({ targetUid: "rider-online-1", action: "assign_rider", merchantId: "branch-b" })
    );
    expect(rRepeat.status).toBe(200);
    expect(mockDocs["riderStates/rider-online-1"]?.availabilityStatus).toBe("ONLINE");
    expect(mockDocs["riderStates/rider-online-1"]?.activeOrderIds).toEqual(["ord-101", "ord-102"]);
  });

  it("initializes new riderStates/{uid} with safe defaults and omits activeOrderIds/activeOrderCount for capacityTx seeding", async () => {
    const res = await rolesPOST(
      makeReq({ targetUid: "rider-new-1", action: "assign_rider", merchantId: "branch-a" })
    );
    expect(res.status).toBe(200);

    expect(txOps).toHaveLength(1);
    expect(txOps[0].op).toBe("create");

    const created = mockDocs["riderStates/rider-new-1"]!;
    expect(created).toEqual({
      riderUid: "rider-new-1",
      primaryMerchantId: "branch-a",
      dispatchGroupId: "dg-north",
      availabilityStatus: "OFFLINE",
      lastHeartbeatAt: null,
      lastOnlineAt: null,
      lastOfflineAt: null,
      createdAt: "__SERVER_TS__",
      updatedAt: "__SERVER_TS__",
      updatedBy: "super-admin-1",
    });
    expect("activeOrderIds" in created).toBe(false);
    expect("activeOrderCount" in created).toBe(false);
  });

  // =========================================================================
  // 3. REVOKE_RIDER & CANONICAL REVOKE
  // =========================================================================
  it("revoke_rider preserves merchantId when hotel_admin or merchant_staff remains active, and clears it otherwise", async () => {
    // Dual-role user (rider + hotel_admin) -> preserve merchantId
    mockGetUser.mockResolvedValueOnce({
      uid: "dual-u1",
      customClaims: { rider: true, hotel_admin: true, merchantId: "branch-a" },
    });
    const rKeep = await rolesPOST(makeReq({ targetUid: "dual-u1", action: "revoke_rider" }));
    expect(rKeep.status).toBe(200);
    expect(mockSetCustomUserClaims).toHaveBeenCalledWith("dual-u1", {
      rider: false,
      hotel_admin: true,
      merchantId: "branch-a",
    });

    // Rider-only user -> remove merchantId from claims and set merchantId: null in roleAssignments
    mockGetUser.mockResolvedValueOnce({
      uid: "rider-only-u1",
      customClaims: { rider: true, merchantId: "branch-a" },
    });
    const rClear = await rolesPOST(makeReq({ targetUid: "rider-only-u1", action: "revoke_rider" }));
    expect(rClear.status).toBe(200);
    expect(mockSetCustomUserClaims).toHaveBeenCalledWith("rider-only-u1", {
      rider: false,
    });
    expect(mockDocs["roleAssignments/rider-only-u1"]?.merchantId).toBeNull();
  });

  it("revoke writes canonical all-false boolean claims (omitting merchantId and legacy role string), calls revokeRefreshTokens, and fails honestly on error", async () => {
    mockGetUser.mockResolvedValueOnce({
      uid: "revoked-u1",
      customClaims: { super_admin: true, hotel_admin: true, merchantId: "branch-a" },
    });

    const res = await rolesPOST(makeReq({ targetUid: "revoked-u1", action: "revoke" }));
    expect(res.status).toBe(200);

    // Canonical all-false boolean claims, NO merchantId, NO legacy { role: "customer" }
    expect(mockSetCustomUserClaims).toHaveBeenCalledWith("revoked-u1", {
      super_admin: false,
      support_agent: false,
      hotel_admin: false,
      merchant_staff: false,
      rider: false,
    });
    const writtenClaims = mockSetCustomUserClaims.mock.calls[0][1] as Record<string, unknown>;
    expect("merchantId" in writtenClaims).toBe(false);
    expect("role" in writtenClaims).toBe(false);

    expect(mockRevokeRefreshTokens).toHaveBeenCalledWith("revoked-u1");

    const roleDoc = mockDocs["roleAssignments/revoked-u1"]!;
    expect(roleDoc.super_admin).toBe(false);
    expect(roleDoc.support_agent).toBe(false);
    expect(roleDoc.hotel_admin).toBe(false);
    expect(roleDoc.merchant_staff).toBe(false);
    expect(roleDoc.rider).toBe(false);
    expect(roleDoc.merchantId).toBeNull();
    expect(roleDoc.revokedAt).toBeDefined();

    // Failure honesty: if revokeRefreshTokens fails, API must NOT return 200
    mockGetUser.mockResolvedValueOnce({
      uid: "revoked-fail-u1",
      customClaims: { hotel_admin: true, merchantId: "branch-a" },
    });
    mockRevokeRefreshTokens.mockRejectedValueOnce(new Error("Auth backend unavailable"));
    const failRes = await rolesPOST(makeReq({ targetUid: "revoked-fail-u1", action: "revoke" }));
    expect(failRes.status).toBe(500);
    expect(failRes.headers.get("cache-control")).toBe("private, no-store");
  });

  // =========================================================================
  // 4. AUD-16b & RT-NEW-04: REVOKE_STAFF / REVOKE_RIDER TOKEN REVOCATION + NO-STORE
  // =========================================================================
  it("AUD-16b: revokes refresh tokens on revoke_staff and revoke_rider and sets private, no-store on all responses", async () => {
    mockGetUser.mockResolvedValueOnce({
      uid: "staff-revoke-1",
      customClaims: { merchant_staff: true, merchantId: "branch-a" },
    });
    const rStaff = await rolesPOST(
      makeReq({ targetUid: "staff-revoke-1", action: "revoke_staff" })
    );
    expect(rStaff.status).toBe(200);
    expect(rStaff.headers.get("cache-control")).toBe("private, no-store");
    expect(mockRevokeRefreshTokens).toHaveBeenCalledWith("staff-revoke-1");

    mockRevokeRefreshTokens.mockClear();
    mockGetUser.mockResolvedValueOnce({
      uid: "rider-revoke-1",
      customClaims: { rider: true, merchantId: "branch-a" },
    });
    const rRider = await rolesPOST(
      makeReq({ targetUid: "rider-revoke-1", action: "revoke_rider" })
    );
    expect(rRider.status).toBe(200);
    expect(rRider.headers.get("cache-control")).toBe("private, no-store");
    expect(mockRevokeRefreshTokens).toHaveBeenCalledWith("rider-revoke-1");

    // Validation error 400 also carries Cache-Control: private, no-store
    const rBad = await rolesPOST(makeReq({ targetUid: "", action: "" }));
    expect(rBad.status).toBe(400);
    expect(rBad.headers.get("cache-control")).toBe("private, no-store");
  });
});
