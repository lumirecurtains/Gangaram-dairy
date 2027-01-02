import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/lib/firebase", () => ({
  getFirebaseApp: () => ({ name: "mock-app" }),
  getFirebaseAuth: () => ({}),
  getFirebaseFirestore: () => ({}),
}));

vi.mock("firebase/storage", () => ({
  getStorage: vi.fn(() => ({ bucket: "mock-bucket" })),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/lib/contexts", () => ({
  useAuth: () => ({ user: null, claims: null, claimsReady: true, loading: false, logout: vi.fn() }),
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useCart: () => ({
    items: [],
    merchantId: null,
    addItems: vi.fn(),
    queueLocationBranchSwitch: vi.fn(),
  }),
  useLocation: () => ({
    status: "unset",
    location: null,
    resolvedBranch: null,
    selectLocation: vi.fn(),
    clearLocation: vi.fn(),
    stageBranchSwitch: vi.fn(),
  }),
}));

import { getFirebaseStorage } from "@/lib/firebaseStorage";
import {
  checkReorderBranchCompatibility as directCheckReorder,
  revalidateOrderItemsForReorder as directRevalidateReorder,
  formatReorderFeedback as directFormatFeedback,
} from "@/lib/order/reorderHelpers";
import {
  checkReorderBranchCompatibility as cardCheckReorder,
  revalidateOrderItemsForReorder as cardRevalidateReorder,
  formatReorderFeedback as cardFormatFeedback,
} from "@/lib/components/order/CustomerOrderCard";
import {
  evaluateCheckoutBranchEligibility as directEvaluateCheckout,
  orchestrateLocationSelection as directOrchestrateLocation,
} from "@/lib/location/branchSwitchHelpers";
import {
  evaluateCheckoutBranchEligibility as modalEvaluateCheckout,
  orchestrateLocationSelection as modalOrchestrateLocation,
} from "@/lib/components/location/LocationPickerModal";

const repoRoot = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

describe("Stage 5 Batch 2A — Bundle Diet, Helper Extraction & Scoped Razorpay Guard", () => {
  it("isolates firebase/storage out of src/lib/firebase.ts into src/lib/firebaseStorage.ts", () => {
    const firebaseSrc = readSrc("src/lib/firebase.ts");
    expect(firebaseSrc).not.toContain("firebase/storage");
    expect(firebaseSrc).not.toContain("getFirebaseStorage");
    expect(firebaseSrc).not.toContain("RecaptchaVerifier");
    expect(firebaseSrc).not.toContain("signInWithPhoneNumber");
    expect(firebaseSrc).toMatch(/export function getFirebaseApp\s*\(/);

    const storageSrc = readSrc("src/lib/firebaseStorage.ts");
    expect(storageSrc).toContain('from "firebase/storage"');
    expect(storageSrc).toContain("getFirebaseApp");
    expect(typeof getFirebaseStorage).toBe("function");
    expect(getFirebaseStorage()).toEqual({ bucket: "mock-bucket" });
  });

  it("scopes RazorpayScript out of RootLayout into /checkout and /order/[id] with runtime load guards", () => {
    const layoutSrc = readSrc("src/app/layout.tsx");
    expect(layoutSrc).not.toContain("<RazorpayScript");
    expect(layoutSrc).not.toContain("RazorpayScript");

    const checkoutSrc = readSrc("src/app/checkout/page.tsx");
    expect(checkoutSrc).toContain("<RazorpayScript");
    expect(checkoutSrc).not.toContain("CustomerOrderCard");
    expect(checkoutSrc).not.toContain("LocationPickerModal");

    const orderSrc = readSrc("src/app/order/[id]/page.tsx");
    expect(orderSrc).toContain("<RazorpayScript");
    const preCreateGuardIdx = orderSrc.indexOf('Razorpay !== "function"');
    const createOrderFetchIdx = orderSrc.indexOf('"/api/v1/payments/create-order"');
    const postCreateGuardIdx = orderSrc.indexOf('typeof RazorpayCtor !== "function"');
    const newRazorpayIdx = orderSrc.indexOf("new RazorpayCtor(");

    expect(preCreateGuardIdx).toBeGreaterThan(-1);
    expect(createOrderFetchIdx).toBeGreaterThan(preCreateGuardIdx);
    expect(postCreateGuardIdx).toBeGreaterThan(createOrderFetchIdx);
    expect(newRazorpayIdx).toBeGreaterThan(postCreateGuardIdx);
  });

  it("lazy-loads LocationPickerModal via next/dynamic on / and /together only when open, and removes dead dynamic export in /cart", () => {
    for (const routeFile of ["src/app/page.tsx", "src/app/together/page.tsx"]) {
      const src = readSrc(routeFile);
      expect(src).toContain('import dynamic from "next/dynamic"');
      expect(src).toContain("const LocationPickerModal = dynamic(");
      expect(src).toContain("ssr: false");
      expect(src).not.toMatch(/^import\s+\{\s*LocationPickerModal\s*\}/m);
      expect(src).toMatch(/&&\s*\(\s*<LocationPickerModal/);
    }

    const cartSrc = readSrc("src/app/cart/page.tsx");
    expect(cartSrc).not.toContain("export const dynamic");
  });

  it("preserves exact backward-compatible re-exports between pure helper modules and UI components", () => {
    // Reference equality proves zero duplicate logic & full backward compatibility
    expect(cardCheckReorder).toBe(directCheckReorder);
    expect(cardRevalidateReorder).toBe(directRevalidateReorder);
    expect(cardFormatFeedback).toBe(directFormatFeedback);

    expect(modalEvaluateCheckout).toBe(directEvaluateCheckout);
    expect(modalOrchestrateLocation).toBe(directOrchestrateLocation);

    // Behavioral smoke check on extracted reorder helper
    const compat = directCheckReorder({
      orderMerchantId: "branch-a",
      locationStatus: "unserviceable",
      resolvedBranch: null,
    });
    expect(compat.compatible).toBe(false);

    // Behavioral smoke check on extracted checkout eligibility helper
    const elig = directEvaluateCheckout({
      locationStatus: "serviceable",
      resolvedBranch: {
        merchantId: "branch-b",
        branchName: "Gangaram Patna",
        slug: "gangaram-patna",
        city: "Patna",
        isOnline: true,
        zoneId: "z-2",
        zoneName: "Patna",
        matchType: "pincode",
        distanceKm: null,
      },
      cartMerchantId: "branch-a",
      cartItemCount: 2,
    });
    expect(elig.allowed).toBe(false);
    if (!elig.allowed) {
      expect(elig.reason).toBe("BRANCH_MISMATCH");
    }
  });
});
