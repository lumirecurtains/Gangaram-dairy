import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";

const mockAuthState: {
  user: { uid: string; getIdToken: () => Promise<string> } | null;
  claims: Record<string, unknown> | null;
  claimsReady: boolean;
  loading: boolean;
  logout: ReturnType<typeof vi.fn>;
} = {
  user: { uid: "u-1", getIdToken: async () => "tok" },
  claims: null,
  claimsReady: true,
  loading: false,
  logout: vi.fn(),
};

vi.mock("@/lib/contexts/AuthContext", () => ({
  useAuth: () => mockAuthState,
}));

vi.mock("@/lib/contexts", async () => {
  const actual = await vi.importActual<typeof import("@/lib/contexts/MerchantContext")>(
    "@/lib/contexts/MerchantContext"
  );
  return {
    useAuth: () => mockAuthState,
    useActiveOrder: () => ({
      status: "unavailable",
      presence: "none",
      latestActiveOrder: null,
      targetHref: "/orders",
      isCustomerSurface: false,
    }),
    MerchantProvider: actual.MerchantProvider,
    useMerchant: actual.useMerchant,
  };
});

vi.mock("@/lib/components/auth/WithRoleGuard", () => ({
  WithRoleGuard: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
}));

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  query: vi.fn(),
  limit: vi.fn(),
  getDocs: vi.fn(async () => ({ docs: [] })),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/hotel",
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

import {
  MerchantProvider,
  resolveScopedMerchantId,
  useMerchant,
} from "@/lib/contexts/MerchantContext";
import HotelAdminLayout from "@/app/hotel/layout";
import KitchenLayout from "@/app/kitchen/layout";

describe("Batch 6 — MerchantContext Fail-Closed Scope & Hotel/Kitchen Layout Gating", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = { uid: "u-1", getIdToken: async () => "tok" };
    mockAuthState.claims = null;
    mockAuthState.claimsReady = true;
    mockAuthState.loading = false;
  });

  it("removes DEMO_MERCHANT_ID fallback completely and fails closed on missing/invalid merchantId", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/lib/contexts/MerchantContext.tsx"),
      "utf8"
    );
    expect(src).not.toContain("DEMO_MERCHANT_ID");
    expect(src).not.toContain("demo-merchant-1");

    // Missing claims / customer -> null
    expect(resolveScopedMerchantId({ claims: null }).merchantId).toBeNull();
    expect(resolveScopedMerchantId({ claims: {} }).merchantId).toBeNull();
    expect(
      resolveScopedMerchantId({ claims: { merchantId: "branch-1" } }).merchantId
    ).toBeNull();

    // hotel_admin / merchant_staff with missing or malformed merchantId -> null
    expect(
      resolveScopedMerchantId({ claims: { hotel_admin: true } }).merchantId
    ).toBeNull();
    expect(
      resolveScopedMerchantId({ claims: { merchant_staff: true, merchantId: "" } }).merchantId
    ).toBeNull();
    expect(
      resolveScopedMerchantId({
        claims: { hotel_admin: true, merchantId: " branch-1 " },
      }).merchantId
    ).toBeNull();
    expect(
      resolveScopedMerchantId({
        claims: { merchant_staff: true, merchantId: "branch/bad" },
      }).merchantId
    ).toBeNull();

    // Valid merchant-scoped roles return exact merchantId
    expect(
      resolveScopedMerchantId({
        claims: { hotel_admin: true, merchantId: "branch-patna" },
      })
    ).toEqual({
      merchantId: "branch-patna",
      isSuperAdmin: false,
      hasFixedMerchantClaim: true,
    });

    expect(
      resolveScopedMerchantId({
        claims: { merchant_staff: true, merchantId: "branch-begusarai" },
      })
    ).toEqual({
      merchantId: "branch-begusarai",
      isSuperAdmin: false,
      hasFixedMerchantClaim: true,
    });
  });

  it("requires explicit Super Admin branch selection and rejects malformed branch selection", () => {
    // Super Admin with no fixed merchantId and no explicit selection -> null
    expect(
      resolveScopedMerchantId({
        claims: { super_admin: true },
        selectedSuperAdminBranchId: null,
      })
    ).toEqual({
      merchantId: null,
      isSuperAdmin: true,
      hasFixedMerchantClaim: false,
    });

    // Super Admin with malformed explicit selection -> null
    expect(
      resolveScopedMerchantId({
        claims: { super_admin: true },
        selectedSuperAdminBranchId: " bad/id ",
      }).merchantId
    ).toBeNull();

    // Super Admin with valid explicit branch selection -> selected branch
    expect(
      resolveScopedMerchantId({
        claims: { super_admin: true },
        selectedSuperAdminBranchId: "branch-gaya",
      })
    ).toEqual({
      merchantId: "branch-gaya",
      isSuperAdmin: true,
      hasFixedMerchantClaim: false,
    });

    // A1: Super Admin WITH claims.merchantId defaults to claim branch AND can switch branches
    expect(
      resolveScopedMerchantId({
        claims: { super_admin: true, merchant_staff: true, merchantId: "branch-patna" },
        selectedSuperAdminBranchId: null,
      })
    ).toEqual({
      merchantId: "branch-patna",
      isSuperAdmin: true,
      hasFixedMerchantClaim: false,
    });

    expect(
      resolveScopedMerchantId({
        claims: { super_admin: true, merchant_staff: true, merchantId: "branch-patna" },
        selectedSuperAdminBranchId: "branch-gaya",
      })
    ).toEqual({
      merchantId: "branch-gaya",
      isSuperAdmin: true,
      hasFixedMerchantClaim: false,
    });

    // Malformed selection falls back to valid claim branch for Super Admin
    expect(
      resolveScopedMerchantId({
        claims: { super_admin: true, merchantId: "branch-patna" },
        selectedSuperAdminBranchId: " bad/id ",
      })
    ).toEqual({
      merchantId: "branch-patna",
      isSuperAdmin: true,
      hasFixedMerchantClaim: false,
    });

    // Non-super-admin CANNOT override branch via selectedSuperAdminBranchId
    expect(
      resolveScopedMerchantId({
        claims: { hotel_admin: true },
        selectedSuperAdminBranchId: "branch-gaya",
      })
    ).toEqual({
      merchantId: null,
      isSuperAdmin: false,
      hasFixedMerchantClaim: false,
    });
    expect(
      resolveScopedMerchantId({
        claims: { merchant_staff: true, merchantId: "branch-patna" },
        selectedSuperAdminBranchId: "branch-gaya",
      })
    ).toEqual({
      merchantId: "branch-patna",
      isSuperAdmin: false,
      hasFixedMerchantClaim: true,
    });
  });

  it("blocks HotelAdminLayout and KitchenLayout children when merchantId is missing and renders Super Admin branch selector", () => {
    // 1. Unready claims fail closed even if stale staff claims object exists
    mockAuthState.claims = { hotel_admin: true, merchantId: "branch-patna" };
    mockAuthState.claimsReady = false;
    const hotelPending = renderToStaticMarkup(
      React.createElement(
        HotelAdminLayout,
        null,
        React.createElement("div", null, "SECRET_HOTEL_CHILDREN")
      )
    );
    expect(hotelPending).toContain("No branch assigned to your account");
    expect(hotelPending).not.toContain("SECRET_HOTEL_CHILDREN");
    mockAuthState.claimsReady = true;

    // 2. Hotel Admin missing merchantId -> blocked with exact non-operational message
    mockAuthState.claims = { hotel_admin: true };
    const hotelBlocked = renderToStaticMarkup(
      React.createElement(
        HotelAdminLayout,
        null,
        React.createElement("div", null, "SECRET_HOTEL_CHILDREN")
      )
    );
    expect(hotelBlocked).toContain("No branch assigned to your account");
    expect(hotelBlocked).not.toContain("SECRET_HOTEL_CHILDREN");

    // 2. Kitchen Staff missing merchantId -> blocked with exact non-operational message
    mockAuthState.claims = { merchant_staff: true };
    const kitchenBlocked = renderToStaticMarkup(
      React.createElement(
        KitchenLayout,
        null,
        React.createElement("div", null, "SECRET_KITCHEN_CHILDREN")
      )
    );
    expect(kitchenBlocked).toContain("No branch assigned to your account");
    expect(kitchenBlocked).not.toContain("SECRET_KITCHEN_CHILDREN");

    // 3. Super Admin without fixed branch -> renders explicit branch selector and blocks children until selected
    mockAuthState.claims = { super_admin: true };
    const hotelSuper = renderToStaticMarkup(
      React.createElement(
        HotelAdminLayout,
        null,
        React.createElement("div", null, "SECRET_HOTEL_CHILDREN")
      )
    );
    expect(hotelSuper).toContain('aria-label="Select branch"');
    expect(hotelSuper).toContain("No branch assigned to your account");
    expect(hotelSuper).not.toContain("SECRET_HOTEL_CHILDREN");

    const kitchenSuper = renderToStaticMarkup(
      React.createElement(
        KitchenLayout,
        null,
        React.createElement("div", null, "SECRET_KITCHEN_CHILDREN")
      )
    );
    expect(kitchenSuper).toContain('aria-label="Select branch"');
    expect(kitchenSuper).toContain("No branch assigned to your account");
    expect(kitchenSuper).not.toContain("SECRET_KITCHEN_CHILDREN");

    // 4. Valid assigned hotel_admin & merchant_staff -> children render cleanly
    mockAuthState.claims = { hotel_admin: true, merchantId: "branch-patna" };
    const hotelAllowed = renderToStaticMarkup(
      React.createElement(
        HotelAdminLayout,
        null,
        React.createElement("div", null, "ALLOWED_HOTEL_CHILDREN")
      )
    );
    expect(hotelAllowed).toContain("ALLOWED_HOTEL_CHILDREN");
    expect(hotelAllowed).not.toContain("No branch assigned to your account");

    mockAuthState.claims = { merchant_staff: true, merchantId: "branch-patna" };
    const kitchenAllowed = renderToStaticMarkup(
      React.createElement(
        KitchenLayout,
        null,
        React.createElement("div", null, "ALLOWED_KITCHEN_CHILDREN")
      )
    );
    expect(kitchenAllowed).toContain("ALLOWED_KITCHEN_CHILDREN");
    expect(kitchenAllowed).not.toContain("No branch assigned to your account");

    // 5. A1: Multi-role Super Admin WITH claims.merchantId still gets branch selector AND renders default branch
    mockAuthState.claims = { super_admin: true, merchant_staff: true, merchantId: "branch-patna" };
    const hotelSuperWithClaim = renderToStaticMarkup(
      React.createElement(
        HotelAdminLayout,
        null,
        React.createElement("div", null, "SUPER_HOTEL_DEFAULT")
      )
    );
    expect(hotelSuperWithClaim).toContain('aria-label="Select branch"');
    expect(hotelSuperWithClaim).toContain("SUPER_HOTEL_DEFAULT");

    const kitchenSuperWithClaim = renderToStaticMarkup(
      React.createElement(
        KitchenLayout,
        null,
        React.createElement("div", null, "SUPER_KITCHEN_DEFAULT")
      )
    );
    expect(kitchenSuperWithClaim).toContain('aria-label="Select branch"');
    expect(kitchenSuperWithClaim).toContain("SUPER_KITCHEN_DEFAULT");

    // 6. A2: Both layouts key {children} by merchantId via Fragment
    const hotelSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/hotel/layout.tsx"),
      "utf8"
    );
    const kitchenSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/kitchen/layout.tsx"),
      "utf8"
    );
    expect(hotelSrc).toContain("<Fragment key={merchantId}>{children}</Fragment>");
    expect(kitchenSrc).toContain("<Fragment key={merchantId}>{children}</Fragment>");
  });

  it("provides merchantId through MerchantProvider hook cleanly", () => {
    mockAuthState.claims = { hotel_admin: true, merchantId: "branch-1" };
    function Probe() {
      const { merchantId } = useMerchant();
      return React.createElement("span", null, merchantId ?? "NONE");
    }
    const html = renderToStaticMarkup(
      React.createElement(MerchantProvider, null, React.createElement(Probe))
    );
    expect(html).toContain("branch-1");
  });
});
