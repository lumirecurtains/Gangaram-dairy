import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/privacy",
  useParams: () => ({}),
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

const mockTierControl = {
  tier: "cinema" as "light" | "signature" | "cinema" | "flagship",
  uiMode: "auto" as "auto" | "2d" | "3d",
  effectiveUiMode: "3d" as "2d" | "3d",
  reducedMotion: false,
  safetyClamped: false,
  setUiMode: vi.fn(),
};

vi.mock("@/lib/hooks/useAdaptiveTier", () => ({
  useAdaptiveTierControl: () => mockTierControl,
}));

vi.mock("@/lib/contexts", () => ({
  useAuth: () => ({
    user: { uid: "u-1", displayName: "Rishu", phoneNumber: "+919999999999" },
    claims: {},
    claimsReady: true,
    loading: false,
    logout: vi.fn(),
    refreshClaims: vi.fn(),
  }),
  useActiveOrder: () => ({
    status: "unavailable",
    presence: "none",
    latestActiveOrder: null,
    targetHref: "/orders",
    isCustomerSurface: false,
  }),
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
  useCart: () => ({
    items: [],
    itemCount: 0,
    subTotal: 0,
    openCartDrawer: vi.fn(),
  }),
  useNotification: () => ({ unreadCount: 0, loading: false }),
}));

import { normalizeNominatimAddress } from "@/lib/location/geocodingHelpers";
import { AddressSelector } from "@/lib/components/address/AddressSelector";
import { PaymentSummary } from "@/lib/components/order/PaymentSummary";
import {
  ThermalReceiptSlip,
  isPostPaymentReceiptStatus,
} from "@/lib/components/order/ThermalReceiptSlip";
import { SuccessCelebration } from "@/lib/components/SuccessCelebration";
import {
  playReceiptPrintSound,
  playReceiptTearSound,
  readReceiptSoundMuted,
  writeReceiptSoundMuted,
} from "@/lib/audio/receiptAudio";
import {
  getLanguageCopy,
  normalizeAppLanguage,
} from "@/lib/i18n/LanguageContext";
import { Footer } from "@/lib/components/layout/Footer";
import PrivacyPolicyPage from "@/app/privacy/page";
import TermsPage from "@/app/terms/page";
import RefundPolicyPage from "@/app/refund-policy/page";
import HelpSupportPage from "@/app/help/page";

describe("Stage 5 Polish — GPS Fix, Hotel Paper Bill, Thermal Tear-Off, Language & Legal Pages", () => {
  beforeEach(() => {
    mockTierControl.tier = "cinema";
    mockTierControl.reducedMotion = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("drops duplicate city-in-street in normalizeNominatimAddress while keeping village fallback", () => {
    const cityOnly = normalizeNominatimAddress({
      address: {
        city: "Begusarai",
        state_district: "Begusarai",
        state: "Bihar",
        postcode: "851101",
      },
    });
    expect(cityOnly).toEqual({
      street: "",
      city: "Begusarai",
      state: "Bihar",
      pincode: "851101",
    });

    const village = normalizeNominatimAddress({
      address: {
        village: "Panhas",
        state_district: "Begusarai",
        state: "Bihar",
        postcode: "851218",
      },
    });
    expect(village).toEqual({
      street: "Panhas",
      city: "Panhas",
      state: "Bihar",
      pincode: "851218",
    });
  });

  it("deduplicates adjacent repeated segments in AddressSelector and hides legacy notice when showLegacyNotice=false", () => {
    const summaryHtml = renderToStaticMarkup(
      React.createElement(AddressSelector, {
        defaultAddress: {
          flat: "Ward 12",
          street: "Panhas",
          city: "Panhas",
          pincode: "851218",
          landmark: "",
        },
        onChange: vi.fn(),
      })
    );
    expect(summaryHtml).toContain("Ward 12, Panhas, 851218");
    expect(summaryHtml).not.toContain("Panhas, Panhas");

    const addFormHtml = renderToStaticMarkup(
      React.createElement(AddressSelector, {
        addresses: [],
        legacyDraft: {
          label: "Home",
          flat: "",
          street: "",
          city: "Begusarai",
          pincode: "851117",
        },
        showLegacyNotice: false,
        onSaveAddress: vi.fn(),
      })
    );
    expect(addFormHtml).not.toContain("We prefilled your previous address text below");
  });

  it("renders PaymentSummary with explicit dark ink on paper Ivory #FFFDF8 and Taxes Included", () => {
    const html = renderToStaticMarkup(
      React.createElement(PaymentSummary, {
        subTotal: 450,
        deliveryFee: 30,
        discount: 50,
        grandTotal: 430,
        merchantName: "Gangaram Restaurant",
      })
    );
    expect(html).toContain("#FFFDF8");
    expect(html).toContain("#1E1916");
    expect(html).toContain("Gangaram Restaurant");
    expect(html).toContain("Hotel Bill");
    expect(html).toContain("Included");
    expect(html).toContain("To Pay");
    expect(html).toContain("430");
  });

  it("gates ThermalReceiptSlip strictly to post-payment statuses and hides cleanly on unpaid/cancelled", () => {
    for (const allowed of ["paid", "preparing", "ready", "out_for_delivery", "delivered"]) {
      expect(isPostPaymentReceiptStatus(allowed)).toBe(true);
    }
    for (const blocked of ["pending_payment", "payment_failed", "cancelled", "refunded"]) {
      expect(isPostPaymentReceiptStatus(blocked)).toBe(false);
      const blockedHtml = renderToStaticMarkup(
        React.createElement(ThermalReceiptSlip, {
          orderId: "order-abc123",
          status: blocked,
          items: [{ name: "Rasmalai", qty: 2, ourPrice: 100 }],
          subTotal: 200,
          deliveryFee: 30,
          grandTotal: 230,
          deliverySummary: "Ward 12, Begusarai",
        })
      );
      expect(blockedHtml).toBe("");
    }

    const paidHtml = renderToStaticMarkup(
      React.createElement(ThermalReceiptSlip, {
        orderId: "order-abc123",
        status: "paid",
        items: [{ name: "Rasmalai", qty: 2, ourPrice: 100 }],
        subTotal: 200,
        deliveryFee: 30,
        grandTotal: 230,
        deliverySummary: "Ward 12, Begusarai",
      })
    );
    expect(paidHtml).toContain("#ABC123");
    expect(paidHtml).toContain("Tear off receipt");
    expect(paidHtml).toContain("Paid");
  });

  it("handles receiptAudio gracefully in SSR/jsdom and respects mute/reducedMotion", () => {
    expect(playReceiptPrintSound({ muted: true })).toBe(false);
    expect(playReceiptTearSound({ reducedMotion: true })).toBe(false);
    expect(playReceiptPrintSound()).toBe(false);
    expect(playReceiptTearSound()).toBe(false);

    const store = new Map<string, string>();
    const mem = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    expect(readReceiptSoundMuted(mem)).toBe(false);
    writeReceiptSoundMuted(true, mem);
    expect(readReceiptSoundMuted(mem)).toBe(true);
  });

  it("gates SuccessCelebration on light tier and reducedMotion", () => {
    mockTierControl.tier = "light";
    expect(renderToStaticMarkup(React.createElement(SuccessCelebration))).toBe("");

    mockTierControl.tier = "cinema";
    mockTierControl.reducedMotion = true;
    expect(renderToStaticMarkup(React.createElement(SuccessCelebration))).toBe("");

    mockTierControl.reducedMotion = false;
    const html = renderToStaticMarkup(React.createElement(SuccessCelebration));
    expect(html).toContain("confetti-particle");
  });

  it("normalizes LanguageContext copy, renders legal links in Footer, and renders all 4 legal/support pages", () => {
    expect(normalizeAppLanguage("hi")).toBe("hi");
    expect(normalizeAppLanguage("fr")).toBe("en");
    expect(getLanguageCopy("en").privacyPolicy).toBe("Privacy Policy");
    expect(getLanguageCopy("hi").languageValueLabel).toBe("हिन्दी");

    const footerHtml = renderToStaticMarkup(React.createElement(Footer));
    expect(footerHtml).toContain('href="/help"');
    expect(footerHtml).toContain('href="/privacy"');
    expect(footerHtml).toContain('href="/terms"');
    expect(footerHtml).toContain('href="/refund-policy"');
    expect(footerHtml).toContain("min-h-[44px]");
    expect(footerHtml).toContain("--footer-bottom-nav-clearance");

    const cartFooterHtml = renderToStaticMarkup(
      React.createElement(Footer, { hasFloatingCart: true })
    );
    expect(cartFooterHtml).toContain("--footer-floating-cart-clearance");

    for (const [PageComp, expectedHeading] of [
      [PrivacyPolicyPage, "Privacy Policy"],
      [TermsPage, "Terms &amp; Conditions"],
      [RefundPolicyPage, "Cancellation &amp; Refund Policy"],
      [HelpSupportPage, "Help &amp; Support"],
    ] as const) {
      const pageHtml = renderToStaticMarkup(React.createElement(PageComp));
      expect(pageHtml).toContain('id="main-content"');
      expect(pageHtml).toContain(expectedHeading);
    }
  });
});
