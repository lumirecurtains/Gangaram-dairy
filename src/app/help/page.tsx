"use client";

import Link from "next/link";
import { HelpCircle, Package, ShieldCheck, FileText, RotateCcw } from "lucide-react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";

export default function HelpSupportPage() {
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
            <HelpCircle className="w-4 h-4" aria-hidden="true" />
            Customer Care
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold heading-tight">Help &amp; Support</h1>
          <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            Quick answers for live deliveries, payment status, saved addresses, and account requests.
          </p>
        </header>

        <section className="rounded-2xl p-5 space-y-4 text-sm leading-relaxed" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <div>
            <h2 className="font-bold text-base mb-1">Check Live Order &amp; Delivery PIN</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Open{" "}
              <Link href="/orders" className="underline font-semibold" style={{ color: "var(--primary)" }}>
                My Orders
              </Link>{" "}
              and tap any active order to inspect its live kitchen timeline, 4-digit delivery PIN, and thermal order token.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">Account Switching &amp; Contact Number</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Phone OTP and Google login identities are locked for security. To switch accounts, tap Logout on your{" "}
              <Link href="/profile" className="underline font-semibold" style={{ color: "var(--primary)" }}>
                Profile
              </Link>{" "}
              page and sign in with the other account.
            </p>
          </div>

          <div className="grid sm:grid-cols-2 gap-2.5 pt-2">
            <Link
              href="/orders"
              className="flex items-center gap-2.5 min-h-[48px] px-4 py-3 rounded-xl border font-semibold text-sm hover:opacity-85"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <Package className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
              View My Orders
            </Link>
            <Link
              href="/refund-policy"
              className="flex items-center gap-2.5 min-h-[48px] px-4 py-3 rounded-xl border font-semibold text-sm hover:opacity-85"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <RotateCcw className="w-4 h-4" style={{ color: "var(--accent)" }} aria-hidden="true" />
              Refund Policy
            </Link>
            <Link
              href="/privacy"
              className="flex items-center gap-2.5 min-h-[48px] px-4 py-3 rounded-xl border font-semibold text-sm hover:opacity-85"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <ShieldCheck className="w-4 h-4" style={{ color: "var(--primary)" }} aria-hidden="true" />
              Privacy Policy
            </Link>
            <Link
              href="/terms"
              className="flex items-center gap-2.5 min-h-[48px] px-4 py-3 rounded-xl border font-semibold text-sm hover:opacity-85"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            >
              <FileText className="w-4 h-4" style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
              Terms &amp; Conditions
            </Link>
          </div>
        </section>
      </main>
      <Footer />
      <BottomNav />
    </div>
  );
}
