"use client";

import Script from "next/script";

export interface RazorpayScriptProps {
  strategy?: "afterInteractive" | "lazyOnload";
}

export function RazorpayScript({ strategy = "afterInteractive" }: RazorpayScriptProps) {
  return (
    <Script
      id="razorpay-checkout-js"
      src="https://checkout.razorpay.com/v1/checkout.js"
      strategy={strategy}
    />
  );
}
