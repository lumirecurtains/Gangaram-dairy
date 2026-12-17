// ============================================================
// POST /api/v1/orders/[id]/status — Staff Order Status Transitions
// Module 4 (staff) / Kitchen Phase 1 Batch 1 — Hardened Server Cutover
// Authorizes merchant_staff, hotel_admin (own merchant), and super_admin.
// Enforces transition integrity, optional Idempotency-Key replay,
// optimistic concurrency, audit logging, and safe post-commit notifications.
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { createNotification } from "@/lib/notify/createNotification";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { resolveActorRoleLabel } from "@/lib/dispatch/outbox";

const STATUS_OPERATION = "orders:status";
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const STAFF_TRANSITIONS: Record<string, string> = {
  paid: "preparing",
  preparing: "ready",
};

const NOTIFICATION_MAP: Record<
  string,
  { type: string; title: string; body: (orderId: string) => string }
> = {
  preparing: {
    type: "order.preparing",
    title: "Preparing Your Order",
    body: () => "The restaurant is preparing your food.",
  },
  ready: {
    type: "order.ready",
    title: "Ready for Pickup",
    body: () => "Your order is ready for pickup.",
  },
};

interface RouteParams {
  params: Promise<{ id: string }>;
}

class StatusTransitionError extends Error {
  readonly httpStatus: number;
  readonly code: string;
  constructor(message: string, httpStatus: number, code = "STATUS_TRANSITION_ERROR") {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export async function POST(
  request: NextRequest,
  { params }: RouteParams
) {
  try {
    const user = await verifyAuth(request);
    const { id } = await params;

    if (!id || id.includes("/") || id.includes("..")) {
      return NextResponse.json({ error: "Invalid orderId" }, { status: 400 });
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const newStatus = typeof body.newStatus === "string" ? body.newStatus.trim() : "";
    if (!newStatus) {
      return NextResponse.json({ error: "newStatus is required" }, { status: 400 });
    }

    const expectedCurrentStatus =
      body.expectedCurrentStatus !== undefined && body.expectedCurrentStatus !== null
        ? typeof body.expectedCurrentStatus === "string" && body.expectedCurrentStatus.trim().length > 0
          ? body.expectedCurrentStatus.trim()
          : null
        : undefined;
    if (expectedCurrentStatus === null) {
      return NextResponse.json({ error: "expectedCurrentStatus must be a non-empty string" }, { status: 400 });
    }

    const rawIdemKey = request.headers.get("Idempotency-Key");
    const idempotencyKey =
      rawIdemKey !== null ? rawIdemKey.trim() : null;
    if (
      idempotencyKey !== null &&
      (idempotencyKey.length === 0 || idempotencyKey.length > 128 || idempotencyKey.includes("/"))
    ) {
      return NextResponse.json({ error: "Invalid Idempotency-Key header" }, { status: 400 });
    }

    // Rider-only accounts cannot mutate order statuses here (PIN-bypass protection).
    if (user.isRider && !user.isMerchantStaff && !user.isHotelAdmin && !user.isSuperAdmin) {
      return NextResponse.json(
        {
          error:
            "Forbidden: riders must claim via /api/v1/orders/[id]/delivery and complete via /delivery/complete with PIN",
        },
        { status: 403 }
      );
    }

    if (!user.isSuperAdmin && !user.isHotelAdmin && !user.isMerchantStaff) {
      return NextResponse.json({ error: "Forbidden: insufficient permissions" }, { status: 403 });
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(id);
    const idemRef = idempotencyKey
      ? db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`)
      : null;
    const fingerprint = `${id}:${newStatus}`;
    const actorRole = resolveActorRoleLabel(user);

    type TxOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | { kind: "noop"; response: Record<string, unknown> }
      | {
          kind: "updated";
          response: Record<string, unknown>;
          previousStatus: string;
          merchantId: string;
          notifyUserId: string | null;
        };

    const txResult = await db.runTransaction<TxOutcome>(async (tx) => {
      // Phase 1 — Read all dependencies before any write
      const [idemSnap, orderSnap] = await Promise.all([
        idemRef ? tx.get(idemRef) : Promise.resolve(null),
        tx.get(orderRef),
      ]);

      // Phase 2 — Pure validation
      if (idemSnap?.exists) {
        const record = idemSnap.data() as {
          operation?: string;
          fingerprint?: string;
          status?: string;
          result?: Record<string, unknown>;
        };
        if (record.operation !== STATUS_OPERATION || record.fingerprint !== fingerprint) {
          throw new StatusTransitionError(
            "Idempotency-Key was already used for a different status transition",
            409,
            "IDEMPOTENCY_CONFLICT"
          );
        }
        if (record.status === "completed" && record.result) {
          return { kind: "replay", response: record.result };
        }
        throw new StatusTransitionError("Request already processing", 429, "IDEMPOTENCY_BUSY");
      }

      if (!orderSnap.exists) {
        throw new StatusTransitionError("Order not found", 404, "NOT_FOUND");
      }

      const orderData = orderSnap.data()!;
      const currentStatus = String(orderData.status || "");
      const orderMerchantId = isValidMerchantId(orderData.merchantId)
        ? String(orderData.merchantId)
        : null;

      if (!user.isSuperAdmin) {
        if (!isValidMerchantId(user.merchantId) || !orderMerchantId || user.merchantId !== orderMerchantId) {
          throw new StatusTransitionError("Forbidden: insufficient permissions", 403, "FORBIDDEN_MERCHANT_SCOPE");
        }
      }

      if (currentStatus === newStatus) {
        const noopResponse = {
          status: "noop",
          orderId: id,
          currentStatus,
        };
        if (idemRef) {
          const nowTs = Timestamp.now();
          tx.set(idemRef, {
            key: idempotencyKey,
            uid: user.uid,
            operation: STATUS_OPERATION,
            fingerprint,
            status: "completed",
            result: noopResponse,
            createdAt: nowTs,
            updatedAt: nowTs,
            ttl: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS),
          });
        }
        return { kind: "noop", response: noopResponse };
      }

      if (expectedCurrentStatus && currentStatus !== expectedCurrentStatus) {
        throw new StatusTransitionError(
          `Order was already updated to '${currentStatus}'. Refresh and try again.`,
          409,
          "CONCURRENT_MODIFICATION"
        );
      }

      const allowedNextStatus = STAFF_TRANSITIONS[currentStatus];
      if (!allowedNextStatus) {
        throw new StatusTransitionError(
          `Staff cannot transition from '${currentStatus}'`,
          400,
          "INVALID_TRANSITION"
        );
      }
      if (newStatus !== allowedNextStatus) {
        throw new StatusTransitionError(
          `Expected next status to be '${allowedNextStatus}', got '${newStatus}'`,
          400,
          "INVALID_TRANSITION"
        );
      }

      // Phase 3 — Atomic writes
      const nowTs = Timestamp.now();
      const update: Record<string, unknown> = {
        status: newStatus,
        updatedBy: user.uid,
        updatedAt: nowTs,
      };
      if (newStatus === "preparing") update.acceptedAt = nowTs;
      if (newStatus === "ready") update.readyAt = nowTs;

      const updatedResponse = {
        status: "updated",
        orderId: id,
        currentStatus: newStatus,
      };

      tx.update(orderRef, update);
      if (idemRef) {
        tx.set(idemRef, {
          key: idempotencyKey,
          uid: user.uid,
          operation: STATUS_OPERATION,
          fingerprint,
          status: "completed",
          result: updatedResponse,
          createdAt: nowTs,
          updatedAt: nowTs,
          ttl: Timestamp.fromMillis(Date.now() + IDEMPOTENCY_TTL_MS),
        });
      }

      return {
        kind: "updated",
        response: updatedResponse,
        previousStatus: currentStatus,
        merchantId: orderMerchantId ?? "",
        notifyUserId: typeof orderData.userId === "string" ? orderData.userId : null,
      };
    });

    if (txResult.kind === "replay" || txResult.kind === "noop") {
      return NextResponse.json(txResult.response);
    }

    await writeAuditLog({
      actorUid: user.uid,
      action: "order.status-updated",
      targetPath: `orders/${id}`,
      beforeState: { status: txResult.previousStatus },
      afterState: {
        status: newStatus,
        merchantId: txResult.merchantId,
        actorRole,
      },
    });

    const notif = NOTIFICATION_MAP[newStatus];
    if (notif && txResult.notifyUserId) {
      try {
        await createNotification({
          userId: txResult.notifyUserId,
          type: notif.type,
          title: notif.title,
          body: notif.body(id),
          link: newStatus === "ready" ? `/track/${id}` : `/order/${id}`,
          metadata: { orderId: id },
        });
      } catch (notifErr) {
        console.error("Post-commit order status notification failed:", notifErr);
      }
    }

    return NextResponse.json(txResult.response);
  } catch (err: unknown) {
    if (err instanceof StatusTransitionError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus }
      );
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    console.error("Status update error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
