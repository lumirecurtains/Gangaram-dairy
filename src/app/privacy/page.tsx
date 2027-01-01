"use client";

import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";

export default function PrivacyPolicyPage() {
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
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            Privacy &amp; Data Protection
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold heading-tight">Privacy Policy</h1>
          <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            How Gangaram collects, uses, and protects your order, address, and account information in line with India&apos;s Digital Personal Data Protection (DPDP) principles.
          </p>
        </header>

        <section className="rounded-2xl p-5 space-y-4 text-sm leading-relaxed" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <div>
            <h2 className="font-bold text-base mb-1">1. Information We Collect</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              When you sign in or place a food/dairy order, we collect only the details required to fulfill your order: your name, verified phone number or Google account email, saved delivery addresses (flat/house details, area, city, pincode), and order history.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">2. Location &amp; GPS Privacy</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Browser GPS detection runs strictly when you tap &ldquo;Detect Current Location&rdquo; to prefill your city, pincode, and nearby area. Coordinates are rounded before reverse-geocode lookup and are never stored in server application logs.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">3. Payments Security</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Online UPI, card, and netbanking payments are processed directly by PCI-DSS compliant payment gateway partners (Razorpay). Gangaram never stores your card number, CVV, or UPI PIN on its servers.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">4. Account &amp; Data Deletion Requests</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              You can edit your name and saved addresses anytime on your Profile page. To request permanent account deletion or data assistance, reach out via our{" "}
              <Link href="/help" className="underline font-semibold" style={{ color: "var(--primary)" }}>
                Help &amp; Support
              </Link>{" "}
              page.
            </p>
          </div>
        </section>
      </main>
      <Footer />
      <BottomNav />
    </div>
  );
}
