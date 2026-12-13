"use client";

import Link from "next/link";
import { Settings, Store, ArrowRight } from "lucide-react";

export default function HotelSettingsPage() {
  return (
    <div className="p-6 max-w-3xl mx-auto h-full flex items-center justify-center">
      <div
        className="w-full p-8 rounded-2xl border text-center space-y-5"
        style={{ background: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div
          className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center"
          style={{ background: "var(--accent-light)", color: "var(--accent)" }}
        >
          <Settings className="w-7 h-7" />
        </div>

        <div className="space-y-2">
          <span
            className="inline-block px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider"
            style={{ background: "var(--warning-light)", color: "var(--warning)" }}
          >
            Coming Soon
          </span>
          <h1 className="text-2xl font-bold">Hotel Settings</h1>
          <p className="max-w-md mx-auto text-sm" style={{ color: "var(--text-secondary)" }}>
            General Hotel Settings are not available yet. You can manage your restaurant
            profile, operating hours, contact details, branding, and storefront online/offline
            status in Branch Management.
          </p>
        </div>

        <div className="pt-2">
          <Link
            href="/hotel/branch"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold text-white transition-all hover:opacity-90"
            style={{ background: "var(--primary)" }}
          >
            <Store className="w-4 h-4" />
            Go to Branch Management
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    </div>
  );
}
