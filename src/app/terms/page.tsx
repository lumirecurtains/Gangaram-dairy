"use client";

import Link from "next/link";
import { FileText } from "lucide-react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";

export default function TermsPage() {
  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 max-w-3xl mx-auto w-full px-4 py-6 pb-24 focus:outline-none space-y-5"
      >
        <SmartBackButton
          fallbackHref="/profile"
          ariaLabel="Back"
          label="Back"
          className="inline-flex items-center gap-1.5 min-w-[44px] min-h-[44px] pr-2 text-sm rounded-lg hover:opacity-80"
        />

        <header className="space-y-2">
          <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider" style={{ color: "var(--primary)" }}>
            <FileText className="w-4 h-4" aria-hidden="true" />
            Service Terms
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold heading-tight">Terms &amp; Conditions</h1>
          <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            Clear rules governing direct food and mithai ordering through Gangaram branches.
          </p>
        </header>

        <section className="rounded-2xl p-5 space-y-4 text-sm leading-relaxed" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <div>
            <h2 className="font-bold text-base mb-1">1. Direct Storefront Ordering</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Gangaram connects you directly with verified branch kitchens for sweets, dairy, and meals at transparent branch pricing without third-party aggregator markups.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">2. Delivery Serviceability &amp; Pricing</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Orders are accepted only when your delivery pincode falls within an active branch&apos;s delivery zone and the kitchen is online. Final item prices, discounts, and delivery fees are verified server-side at checkout before payment.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">3. Handover Verification</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              To prevent misdelivery, share your delivery PIN with the rider only when receiving your parcel at your doorstep.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">4. Related Policies</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Please also review our{" "}
              <Link href="/refund-policy" className="underline font-semibold" style={{ color: "var(--primary)" }}>
                Cancellation &amp; Refund Policy
              </Link>{" "}
              and{" "}
              <Link href="/privacy" className="underline font-semibold" style={{ color: "var(--primary)" }}>
                Privacy Policy
              </Link>
              .
            </p>
          </div>
        </section>
      </main>
      <Footer />
      <BottomNav />
    </div>
  );
}
