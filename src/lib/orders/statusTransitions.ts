// ============================================================
// ORDER STATUS TRANSITION & REFUND VERIFICATION POLICY (F-003)
// Single authoritative source of truth for admin overrides,
// full-refund verification, and captured payment evidence.
// ============================================================

import type { OrderStatus } from "@/lib/firestoreSchema";

export const VALID_ORDER_STATUSES: readonly OrderStatus[] = [
  "pending_payment",
  "payment_failed",
  "paid",
  "preparing",
  "ready",
  "out_for_delivery",
  "delivered",
  "cancelled",
  "refunded",
] as const;

const VALID_ORDER_STATUS_SET = new Set<string>(VALID_ORDER_STATUSES);

export type AdminOverrideErrorCode =
  | "INVALID_ORDER_STATUS"
  | "INVALID_STATUS_TRANSITION"
  | "CANNOT_REFUND_UNPAID_ORDER"
  | "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT"
  | "PARTIAL_REFUND_CANNOT_MARK_ORDER_REFUNDED"
  | "REFUND_CURRENCY_MISMATCH"
  | "REFUND_AMOUNT_MISMATCH"
  | "REFUND_PAYMENT_MISMATCH"
  | "REFUND_REQUIRES_VERIFIED_PROVIDER_REFUND"
  | "PAYMENT_ID_REQUIRED";

export function isValidOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === "string" && VALID_ORDER_STATUS_SET.has(value);
}

export type AuthoritativeCapturedPaymentResult =
  | {
      ok: true;
      paymentId: string;
      capturedAmountPaise: number;
      capturedCurrency: "INR";
      expectedAmountPaise: number;
    }
  | {
      ok: false;
      code:
        | "PAYMENT_ID_REQUIRED"
        | "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT"
        | "REFUND_CURRENCY_MISMATCH"
        | "REFUND_AMOUNT_MISMATCH";
      error: string;
    };

/**
 * Verifies authoritative captured payment evidence on an order (AUD-01).
 * Unconditionally requires finite grandTotal > 0, non-empty paymentId,
 * integer capturedAmountPaise === Math.round(grandTotal * 100), and capturedCurrency === "INR".
 * ZERO fallback to Math.round(grandTotal * 100) when capturedAmountPaise is missing.
 */
export function getAuthoritativeCapturedPayment(
  orderData: Record<string, unknown> | null | undefined
): AuthoritativeCapturedPaymentResult {
  if (!orderData || typeof orderData !== "object") {
    return {
      ok: false,
      code: "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT",
      error: "Order data is missing",
    };
  }

  const grandTotal = orderData.grandTotal;
  if (typeof grandTotal !== "number" || !Number.isFinite(grandTotal) || grandTotal <= 0) {
    return {
      ok: false,
      code: "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT",
      error: "Order grandTotal must be a positive finite amount",
    };
  }

  const paymentId =
    typeof orderData.paymentId === "string" && orderData.paymentId.trim().length > 0
      ? orderData.paymentId.trim()
      : null;
  if (!paymentId) {
    return {
      ok: false,
      code: "PAYMENT_ID_REQUIRED",
      error: "Order does not have a captured paymentId",
    };
  }

  const capturedAmountPaise = orderData.capturedAmountPaise;
  if (
    typeof capturedAmountPaise !== "number" ||
    !Number.isInteger(capturedAmountPaise) ||
    capturedAmountPaise <= 0
  ) {
    return {
      ok: false,
      code: "MISSING_AUTHORITATIVE_CAPTURED_AMOUNT",
      error: "Authoritative captured payment amount is missing and requires provider verification",
    };
  }

  const capturedCurrency =
    typeof orderData.capturedCurrency === "string"
      ? orderData.capturedCurrency.trim().toUpperCase()
      : null;
  if (capturedCurrency !== "INR") {
    return {
      ok: false,
      code: "REFUND_CURRENCY_MISMATCH",
      error: "Captured payment currency must be INR",
    };
  }

  const expectedAmountPaise = Math.round(grandTotal * 100);
  if (capturedAmountPaise !== expectedAmountPaise) {
    return {
      ok: false,
      code: "REFUND_AMOUNT_MISMATCH",
      error: `Captured amount (${capturedAmountPaise} paise) does not match order grandTotal (${expectedAmountPaise} paise)`,
    };
  }

  return {
    ok: true,
    paymentId,
    capturedAmountPaise,
    capturedCurrency: "INR",
    expectedAmountPaise,
  };
}

export type VerifiedFullProviderRefundResult =
  | {
      ok: true;
      refundId: string;
      paymentId: string;
      amountPaise: number;
      currency: "INR";
    }
  | {
      ok: false;
      code: AdminOverrideErrorCode;
      error: string;
    };

/**
 * Verifies that an order has a confirmed full provider refund matching its
 * authoritative captured payment (Section C.5 Option A — Full Refunds Only).
 */
export function hasVerifiedFullProviderRefund(
  orderData: Record<string, unknown> | null | undefined
): VerifiedFullProviderRefundResult {
  if (!orderData || typeof orderData !== "object") {
    return {
      ok: false,
      code: "REFUND_REQUIRES_VERIFIED_PROVIDER_REFUND",
      error: "Order data is missing",
    };
  }

  const status = typeof orderData.status === "string" ? orderData.status : "";
  if (status === "pending_payment" || status === "payment_failed") {
    return {
      ok: false,
      code: "CANNOT_REFUND_UNPAID_ORDER",
      error: `Order in status '${status}' cannot be marked refunded`,
    };
  }

  const captured = getAuthoritativeCapturedPayment(orderData);
  if (!captured.ok) {
    return captured;
  }

  const attempt =
    orderData.refundAttempt && typeof orderData.refundAttempt === "object"
      ? (orderData.refundAttempt as Record<string, unknown>)
      : null;

  if (!attempt || attempt.providerStatus !== "processed") {
    return {
      ok: false,
      code: "REFUND_REQUIRES_VERIFIED_PROVIDER_REFUND",
      error: "Marking an order refunded requires a verified processed provider refund",
    };
  }

  const refundId =
    typeof attempt.razorpayRefundId === "string" && attempt.razorpayRefundId.trim().length > 0
      ? attempt.razorpayRefundId.trim()
      : null;
  if (!refundId) {
    return {
      ok: false,
      code: "REFUND_REQUIRES_VERIFIED_PROVIDER_REFUND",
      error: "Verified provider refundId is missing",
    };
  }

  const attemptPaymentId =
    typeof attempt.paymentId === "string" ? attempt.paymentId.trim() : "";
  if (attemptPaymentId !== captured.paymentId) {
    return {
      ok: false,
      code: "REFUND_PAYMENT_MISMATCH",
      error: "Provider refund paymentId does not match order paymentId",
    };
  }

  const providerCurrency =
    typeof attempt.providerCurrency === "string"
      ? attempt.providerCurrency.trim().toUpperCase()
      : null;
  if (providerCurrency !== "INR") {
    return {
      ok: false,
      code: "REFUND_CURRENCY_MISMATCH",
      error: "Provider refund currency must be INR",
    };
  }

  const providerAmountPaise = attempt.providerAmountPaise;
  if (
    typeof providerAmountPaise !== "number" ||
    !Number.isInteger(providerAmountPaise) ||
    providerAmountPaise <= 0
  ) {
    return {
      ok: false,
      code: "REFUND_AMOUNT_MISMATCH",
      error: "Verified provider refund amount is missing",
    };
  }

  if (
    attempt.providerCoverage === "partial" ||
    providerAmountPaise < captured.capturedAmountPaise
  ) {
    return {
      ok: false,
      code: "PARTIAL_REFUND_CANNOT_MARK_ORDER_REFUNDED",
      error: "Partial refund cannot mark an order as refunded; manual accounting required",
    };
  }

  if (
    providerAmountPaise !== captured.capturedAmountPaise ||
    attempt.providerCoverage !== "full"
  ) {
    return {
      ok: false,
      code: "REFUND_AMOUNT_MISMATCH",
      error: "Provider refund amount does not match captured payment amount",
    };
  }

  return {
    ok: true,
    refundId,
    paymentId: captured.paymentId,
    amountPaise: captured.capturedAmountPaise,
    currency: "INR",
  };
}

/**
 * Returns whether a cancelled order has legitimate capture evidence
 * (either late capture recorded on a cancelled order or a paid order later cancelled)
 * that authorizes a cancelled -> refunded transition once provider refund is verified.
 */
export function hasCancelledOrderCaptureEvidence(
  orderData: Record<string, unknown> | null | undefined
): boolean {
  if (!orderData || typeof orderData !== "object") return false;
  const hasLateCaptureFlag =
    orderData.lateCaptureReconciliationRequired === true ||
    Boolean(orderData.lateCaptureOnTerminalStatusAt);
  const hasPriorPaidCapture =
    Boolean(orderData.paidAt) ||
    Boolean(
      orderData.fulfillmentEffects &&
        typeof orderData.fulfillmentEffects === "object" &&
        typeof (orderData.fulfillmentEffects as Record<string, unknown>).paymentId === "string"
    );
  const captured = getAuthoritativeCapturedPayment(orderData);
  return captured.ok && (hasLateCaptureFlag || hasPriorPaidCapture);
}

const NORMAL_ADMIN_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending_payment: ["cancelled"],
  payment_failed: ["cancelled"],
  paid: ["preparing", "ready", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["preparing", "out_for_delivery", "cancelled"],
  out_for_delivery: ["ready", "delivered", "cancelled"],
  delivered: [],
  cancelled: [],
  refunded: [],
};

function hasAssignedRider(orderData: Record<string, unknown>): boolean {
  return typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0;
}

/**
 * Returns the exact set of valid admin override target statuses for an order row.
 * Excludes invalid/legacy statuses, simulated payment transitions, riderless ready -> out_for_delivery,
 * and "refunded" unless verified full provider refund evidence exists.
 */
export function getAllowedAdminOverrideTargets(
  orderData: Record<string, unknown> | null | undefined
): OrderStatus[] {
  if (!orderData || typeof orderData !== "object") return [];
  const currentStatus = orderData.status;
  if (!isValidOrderStatus(currentStatus)) return [];

  const targets: OrderStatus[] = [];

  for (const candidate of NORMAL_ADMIN_TRANSITIONS[currentStatus]) {
    if (
      currentStatus === "ready" &&
      candidate === "out_for_delivery" &&
      !hasAssignedRider(orderData)
    ) {
      continue;
    }
    targets.push(candidate);
  }

  if (currentStatus !== "refunded") {
    const canRefundFromCurrent =
      currentStatus === "cancelled"
        ? hasCancelledOrderCaptureEvidence(orderData) && hasVerifiedFullProviderRefund(orderData).ok
        : hasVerifiedFullProviderRefund(orderData).ok;
    if (canRefundFromCurrent) {
      targets.push("refunded");
    }
  }

  return targets;
}

export type AdminOverrideValidationResult =
  | { ok: true; isNoop: true; previousStatus: OrderStatus }
  | {
      ok: true;
      isNoop: false;
      previousStatus: OrderStatus;
      targetStatus: OrderStatus;
      verifiedRefund?: {
        refundId: string;
        paymentId: string;
        amountPaise: number;
        currency: "INR";
      };
    }
  | {
      ok: false;
      code: AdminOverrideErrorCode;
      error: string;
    };

/**
 * Authoritative validation gate for POST /api/v1/admin/orders/override-status.
 */
export function validateAdminStatusOverride(
  orderData: Record<string, unknown>,
  newStatus: unknown
): AdminOverrideValidationResult {
  if (!isValidOrderStatus(newStatus)) {
    return {
      ok: false,
      code: "INVALID_ORDER_STATUS",
      error: `Invalid order status '${String(newStatus)}'`,
    };
  }

  const rawPrev = orderData.status;
  if (!isValidOrderStatus(rawPrev)) {
    return {
      ok: false,
      code: "INVALID_ORDER_STATUS",
      error: `Order has unrecognized current status '${String(rawPrev)}'`,
    };
  }

  if (rawPrev === newStatus) {
    return { ok: true, isNoop: true, previousStatus: rawPrev };
  }

  if (newStatus === "refunded") {
    if (rawPrev === "pending_payment" || rawPrev === "payment_failed") {
      return {
        ok: false,
        code: "CANNOT_REFUND_UNPAID_ORDER",
        error: `Unpaid order in status '${rawPrev}' cannot be marked refunded`,
      };
    }

    const verified = hasVerifiedFullProviderRefund(orderData);
    if (!verified.ok) {
      return verified;
    }

    if (rawPrev === "cancelled" && !hasCancelledOrderCaptureEvidence(orderData)) {
      return {
        ok: false,
        code: "INVALID_STATUS_TRANSITION",
        error: "Cancelled order without late-capture or prior capture evidence cannot transition to refunded",
      };
    }

    return {
      ok: true,
      isNoop: false,
      previousStatus: rawPrev,
      targetStatus: "refunded",
      verifiedRefund: {
        refundId: verified.refundId,
        paymentId: verified.paymentId,
        amountPaise: verified.amountPaise,
        currency: verified.currency,
      },
    };
  }

  const normalTargets = NORMAL_ADMIN_TRANSITIONS[rawPrev];
  if (!normalTargets.includes(newStatus)) {
    return {
      ok: false,
      code: "INVALID_STATUS_TRANSITION",
      error: `Cannot transition order from '${rawPrev}' to '${newStatus}'`,
    };
  }

  if (rawPrev === "ready" && newStatus === "out_for_delivery" && !hasAssignedRider(orderData)) {
    return {
      ok: false,
      code: "INVALID_STATUS_TRANSITION",
      error: "Cannot override ready order to out_for_delivery without an assigned rider",
    };
  }

  return {
    ok: true,
    isNoop: false,
    previousStatus: rawPrev,
    targetStatus: newStatus,
  };
}
