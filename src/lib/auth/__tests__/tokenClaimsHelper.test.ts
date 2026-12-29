import { describe, it, expect } from "vitest";
import type { IdTokenResult } from "firebase/auth";
import {
  canAccessDriverDashboard,
  getAccessibleDashboards,
  parseClaims,
  parseRawClaims,
} from "../tokenClaimsHelper";

function makeTokenResult(claims: Record<string, unknown>): IdTokenResult {
  return {
    token: "mock-token",
    authTime: "2026-12-23T00:00:00Z",
    issuedAtTime: "2026-12-23T00:00:00Z",
    expirationTime: "2026-12-23T01:00:00Z",
    signInProvider: "phone",
    signInSecondFactor: null,
    claims,
  };
}

describe("tokenClaimsHelper — getAccessibleDashboards & strict parsing", () => {
  it("returns no dashboard shortcuts for a customer with no staff roles", () => {
    expect(getAccessibleDashboards({})).toEqual([]);
    expect(getAccessibleDashboards(null)).toEqual([]);
    expect(getAccessibleDashboards(undefined)).toEqual([]);
    expect(getAccessibleDashboards(parseClaims(null))).toEqual([]);
    expect(getAccessibleDashboards(parseClaims(makeTokenResult({})))).toEqual([]);
  });

  it("returns only authorized portals and scope labels for each single-role claim", () => {
    expect(canAccessDriverDashboard(parseRawClaims({ super_admin: true }))).toBe(false);
    expect(canAccessDriverDashboard(parseRawClaims({ rider: true }))).toBe(true);
    expect(canAccessDriverDashboard(parseRawClaims({ super_admin: true, rider: true }))).toBe(true);

    const superDashboards = getAccessibleDashboards({ super_admin: true });
    expect(superDashboards.map((d) => ({ href: d.href, scopeLabel: d.scopeLabel }))).toEqual([
      { href: "/admin", scopeLabel: "All branches" },
      { href: "/hotel", scopeLabel: "All branches (switchable)" },
      { href: "/kitchen", scopeLabel: "All branches (switchable)" },
    ]);

    expect(
      getAccessibleDashboards({ support_agent: true }).map((d) => ({
        href: d.href,
        scopeLabel: d.scopeLabel,
      }))
    ).toEqual([{ href: "/admin", scopeLabel: "All branches" }]);

    expect(
      getAccessibleDashboards({ hotel_admin: true }).map((d) => ({
        href: d.href,
        scopeLabel: d.scopeLabel,
      }))
    ).toEqual([
      { href: "/hotel", scopeLabel: "Assigned branch" },
      { href: "/kitchen", scopeLabel: "Assigned branch" },
    ]);

    expect(
      getAccessibleDashboards({ merchant_staff: true }).map((d) => ({
        href: d.href,
        scopeLabel: d.scopeLabel,
      }))
    ).toEqual([{ href: "/kitchen", scopeLabel: "Assigned branch" }]);

    expect(
      getAccessibleDashboards({ rider: true }).map((d) => ({
        href: d.href,
        scopeLabel: d.scopeLabel,
      }))
    ).toEqual([{ href: "/driver", scopeLabel: "Your deliveries" }]);
  });

  it("returns deduplicated authorized portals for multi-role users", () => {
    expect(
      getAccessibleDashboards({ hotel_admin: true, rider: true }).map((d) => d.href)
    ).toEqual(["/hotel", "/kitchen", "/driver"]);

    expect(
      getAccessibleDashboards({ support_agent: true, merchant_staff: true }).map((d) => d.href)
    ).toEqual(["/admin", "/kitchen"]);

    expect(
      getAccessibleDashboards({
        super_admin: true,
        hotel_admin: true,
        merchant_staff: true,
        rider: true,
      }).map((d) => d.href)
    ).toEqual(["/admin", "/hotel", "/kitchen", "/driver"]);
  });

  it("works identically whether passed ParsedClaims or raw token claims", () => {
    const parsed = parseClaims(
      makeTokenResult({ hotel_admin: true, rider: true, merchantId: "demo-merchant-1" })
    );
    expect(parsed.merchantId).toBe("demo-merchant-1");
    expect(getAccessibleDashboards(parsed).map((d) => d.href)).toEqual([
      "/hotel",
      "/kitchen",
      "/driver",
    ]);
  });

  it("fails closed on stale claims.role strings and malformed/unknown claim values", () => {
    expect(getAccessibleDashboards({ role: "super_admin" })).toEqual([]);
    expect(getAccessibleDashboards({ role: "hotel_admin" })).toEqual([]);
    expect(
      getAccessibleDashboards({
        super_admin: "true",
        hotel_admin: 1,
        merchant_staff: {},
        rider: "yes",
        support_agent: ["true"],
        unknown_admin: true,
      })
    ).toEqual([]);

    const malformedParsed = parseRawClaims({
      super_admin: "true",
      hotel_admin: 1,
      merchantId: "   ",
    });
    expect(malformedParsed).toEqual({
      isSuperAdmin: false,
      isSupportAgent: false,
      isHotelAdmin: false,
      isMerchantStaff: false,
      isRider: false,
      merchantId: null,
    });

    expect(getAccessibleDashboards([] as unknown as Record<string, unknown>)).toEqual([]);
  });
});
