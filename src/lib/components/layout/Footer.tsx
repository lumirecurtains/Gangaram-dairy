"use client";

import Link from "next/link";
import { useLanguage } from "@/lib/i18n/LanguageContext";

export interface FooterProps {
  hasFloatingCart?: boolean;
  hasBottomNav?: boolean;
}

export function Footer({
  hasFloatingCart = false,
  hasBottomNav = true,
}: FooterProps) {
  const { copy } = useLanguage();
  const bottomPaddingClass = hasFloatingCart
    ? "pb-[var(--footer-floating-cart-clearance)] md:pb-8"
    : hasBottomNav
      ? "pb-[var(--footer-bottom-nav-clearance)] md:pb-8"
      : "pb-8";

  return (
    <footer
      className={`mt-auto px-4 pt-8 ${bottomPaddingClass} text-center text-sm`}
      style={{ color: "var(--text-secondary)", borderTop: "1px solid var(--border)" }}
    >
      <div className="max-w-6xl mx-auto flex flex-col md:flex-row items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 min-h-[44px] font-semibold"
          style={{ color: "var(--text)" }}
        >
          <div
            className="w-7 h-7 rounded flex items-center justify-center text-white text-xs font-bold"
            style={{ background: "var(--primary-fill)" }}
          >
            G
          </div>
          Gangaram
        </Link>

        <nav
          aria-label="Footer legal and support links"
          className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs font-medium"
        >
          <Link href="/help" className="inline-flex items-center min-h-[44px] px-1 hover:underline">
            {copy.helpSupport}
          </Link>
          <Link href="/privacy" className="inline-flex items-center min-h-[44px] px-1 hover:underline">
            {copy.privacyPolicy}
          </Link>
          <Link href="/terms" className="inline-flex items-center min-h-[44px] px-1 hover:underline">
            {copy.termsConditions}
          </Link>
          <Link href="/refund-policy" className="inline-flex items-center min-h-[44px] px-1 hover:underline">
            {copy.refundPolicy}
          </Link>
        </nav>

        <p className="text-xs">© 2027 Gangaram. Order direct, save on fees.</p>
      </div>
    </footer>
  );
}
