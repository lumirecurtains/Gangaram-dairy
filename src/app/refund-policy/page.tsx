"use client";

import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { SmartBackButton } from "@/lib/components/common/SmartBackButton";

export default function RefundPolicyPage() {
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
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            Order Protection
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold heading-tight">Cancellation &amp; Refund Policy</h1>
          <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            Transparent cancellation rules and refund timelines for fresh mithai, dairy, and hot food orders.
          </p>
        </header>

        <section className="rounded-2xl p-5 space-y-4 text-sm leading-relaxed" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <div>
            <h2 className="font-bold text-base mb-1">1. Order Cancellation</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              Because fresh dairy and hot food items enter kitchen preparation quickly after payment confirmation, cancellations are permitted only before preparation starts or if the branch cancels due to stock unavailability.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">2. Failed Payments &amp; Auto-Reversals</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              If your UPI or card is debited during a failed or timed-out payment attempt, the payment gateway automatically reverses the debit to your original bank/UPI account within 5–7 working days.
            </p>
          </div>

          <div>
            <h2 className="font-bold text-base mb-1">3. Missing or Damaged Items</h2>
            <p style={{ color: "var(--text-secondary)" }}>
              If an item arrives missing, spilled, or incorrect, keep your order receipt token ready and report it immediately via{" "}
              <Link href="/help" className="underline font-semibold" style={{ color: "var(--primary)" }}>
                Help &amp; Support
              </Link>
              . Approved refunds are processed back to the original payment method within 5–7 business days.
            </p>
          </div>
        </section>
      </main>
      <Footer />
      <BottomNav />
    </div>
  );
}
