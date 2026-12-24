import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockGetLoyaltyAccount = vi.fn();

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/promotions/loyaltyAccrual", () => ({
  getLoyaltyAccount: (...args: unknown[]) => mockGetLoyaltyAccount(...args),
}));

import { AuthError } from "@/lib/api/verifyAuth";
import { GET } from "../route";

function makeReq() {
  return new NextRequest("http://localhost/api/v1/promotions/loyalty", {
    method: "GET",
    headers: { Authorization: "Bearer test-token" },
  });
}

describe("GET /api/v1/promotions/loyalty", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 200 with existing loyalty balance for authenticated user", async () => {
    mockVerifyAuth.mockResolvedValueOnce({ uid: "cust-1" });
    mockGetLoyaltyAccount.mockResolvedValueOnce({
      pointsBalance: 320,
      lifetimePoints: 890,
    });

    const res = await GET(makeReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: "cust-1",
      pointsBalance: 320,
      lifetimePoints: 890,
    });
    expect(mockGetLoyaltyAccount).toHaveBeenCalledWith("cust-1");
  });

  it("returns 200 with zero default when no loyalty account document exists", async () => {
    mockVerifyAuth.mockResolvedValueOnce({ uid: "cust-new" });
    mockGetLoyaltyAccount.mockResolvedValueOnce({
      pointsBalance: 0,
      lifetimePoints: 0,
    });

    const res = await GET(makeReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: "cust-new",
      pointsBalance: 0,
      lifetimePoints: 0,
    });
  });

  it("returns 401 when request is unauthorized or token is revoked", async () => {
    mockVerifyAuth.mockRejectedValueOnce(
      new AuthError("Missing or invalid Authorization header", 401)
    );

    const res = await GET(makeReq());
    expect(res.status).toBe(401);
  });

  it("returns 403 (not 500) when user is banned", async () => {
    mockVerifyAuth.mockRejectedValueOnce(new AuthError("Forbidden: User is banned", 403));

    const res = await GET(makeReq());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain("Forbidden");
  });
});
