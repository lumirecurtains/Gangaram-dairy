"use client";

import { IndianRupee, Receipt } from "lucide-react";
import { RollingNumber } from "@/lib/components/common/RollingNumber";

interface PaymentSummaryProps {
  subTotal: number;
  deliveryFee: number;
  grandTotal: number;
  discount?: number;
  merchantName?: string;
}

export function PaymentSummary({
  subTotal,
  deliveryFee,
  discount = 0,
  grandTotal,
  merchantName,
}: PaymentSummaryProps) {
  return (
    <div
      className="relative overflow-hidden rounded-2xl shadow-md"
      style={{
        background: "#FFFDF8",
        color: "#1E1916",
        border: "1px solid #E4DBD0",
      }}
    >
      {/* Top thermal hairline accent */}
      <div
        className="px-4 sm:px-5 pt-4 pb-3 border-b border-dashed flex items-center justify-between gap-2"
        style={{ borderColor: "#D8CEC1" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Receipt className="w-4 h-4 flex-shrink-0" style={{ color: "#BC340E" }} aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="font-bold text-sm tracking-tight" style={{ color: "#1E1916" }}>
              Bill Details
            </h3>
            {merchantName && (
              <p className="text-xs truncate" style={{ color: "#5A5049" }}>
                {merchantName}
              </p>
            )}
          </div>
        </div>
        <span
          className="px-2 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wider flex-shrink-0"
          style={{ background: "#F3ECE2", color: "#5A5049" }}
        >
          Hotel Bill
        </span>
      </div>

      <div className="p-4 sm:px-5 space-y-2.5">
        <div className="flex justify-between text-sm">
          <span style={{ color: "#5A5049" }}>Item Total</span>
          <span className="font-semibold flex items-center tabular-nums" style={{ color: "#1E1916" }}>
            <IndianRupee className="w-3 h-3" aria-hidden="true" />
            {subTotal}
          </span>
        </div>

        {discount > 0 && (
          <div className="flex justify-between text-sm font-bold" style={{ color: "#146C32" }}>
            <span>Item Discount</span>
            <span className="flex items-center tabular-nums">
              -<IndianRupee className="w-3 h-3" aria-hidden="true" />
              {discount}
            </span>
          </div>
        )}

        <div className="flex justify-between text-sm">
          <span style={{ color: "#5A5049" }}>Delivery Partner Fee</span>
          <span className="font-semibold flex items-center tabular-nums" style={{ color: "#1E1916" }}>
            <IndianRupee className="w-3 h-3" aria-hidden="true" />
            {deliveryFee}
          </span>
        </div>

        <div className="flex justify-between text-xs">
          <span style={{ color: "#5A5049" }}>Taxes &amp; Charges</span>
          <span className="font-semibold" style={{ color: "#146C32" }}>
            Included
          </span>
        </div>

        <div
          className="flex justify-between items-center font-extrabold text-lg pt-3 border-t border-dashed mt-2 tabular-nums"
          style={{ borderColor: "#D8CEC1" }}
        >
          <span style={{ color: "#1E1916" }}>To Pay</span>
          <span className="flex items-center" style={{ color: "#146C32" }}>
            <IndianRupee className="w-4 h-4" aria-hidden="true" />
            <RollingNumber value={grandTotal} />
          </span>
        </div>
      </div>

      {/* Serrated thermal receipt bottom edge */}
      <div className="h-2.5 w-full receipt-paper-edge" aria-hidden="true" />
    </div>
  );
}
