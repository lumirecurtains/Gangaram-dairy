import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { DispatchClaimError } from "@/lib/dispatch/capacityTx";
import {
  assertDispatcherForOrder,
  checkIdempotencyReplayTx,
  extractIdempotencyKey,
  parseJsonObject,
  validateIdValue,
  validateMandatoryReason,
  writeIdempotencyCompletedTx,
} from "@/lib/dispatch/dispatchServer";
import { resolveActorRoleLabel, writeDispatchEventTx } from "@/lib/dispatch/outbox";
import { normalizePriorityTier } from "@/lib/dispatch/priority";
import type { OrderPriorityTier } from "@/lib/firestoreSchema";

const OPERATION = "dispatch:priority";
const TERMINAL_ORDER_STATUSES = new Set([
  "delivered",
  "cancelled",
  "refunded",
  "payment_failed",
]);

function parseOptionalPriorityTier(raw: unknown): OrderPriorityTier | undefined {
  if (raw === undefined) return undefined;
  if (raw === "NORMAL" || raw === "HIGH" || raw === "URGENT") {
    return raw;
  }
  throw new DispatchClaimError(
    "INVALID_PRIORITY_TIER",
    "priorityTier must be NORMAL, HIGH, or URGENT",
    400
  );
}

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    if (!user.isSuperAdmin && !user.isHotelAdmin) {
      return NextResponse.json(
        { error: "Forbidden: Hotel Admin or Super Admin access required" },
        { status: 403 }
      );
    }

    const idempotencyKey = extractIdempotencyKey(request);
    const body = await parseJsonObject(request);
    const orderId = validateIdValue(body.orderId, "orderId");
    const reason = validateMandatoryReason(body.reason, 5);
    const nextPriorityTier = parseOptionalPriorityTier(body.priorityTier);
    const deliverFirst =
      body.deliverFirst === undefined
        ? undefined
        : typeof body.deliverFirst === "boolean"
          ? body.deliverFirst
          : (() => {
              throw new DispatchClaimError(
                "INVALID_DELIVER_FIRST",
                "deliverFirst must be a boolean when provided",
                400
              );
            })();

    if (nextPriorityTier === undefined && deliverFirst === undefined) {
      return NextResponse.json(
        { error: "At least one of priorityTier or deliverFirst must be provided" },
        { status: 400 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);
    const idemRef = db.collection("idempotencyKeys").doc(`${user.uid}_${idempotencyKey}`);

    type PriorityOutcome =
      | { kind: "replay"; response: Record<string, unknown> }
      | {
          kind: "updated";
          response: Record<string, unknown>;
          merchantId: string;
          overrideFromMerchantId: string | null;
          previousDeliverFirstOrderId: string | null;
        };

    const outcome = await db.runTransaction<PriorityOutcome>(async (tx) => {
      const [idemSnap, orderSnap] = await Promise.all([tx.get(idemRef), tx.get(orderRef)]);

      const replay = checkIdempotencyReplayTx({
        idemSnap,
        operation: OPERATION,
        fingerprint: `${orderId}:${nextPriorityTier ?? ""}:${deliverFirst ?? ""}`,
      });
      if (replay) {
        return { kind: "replay", response: replay };
      }

      if (!orderSnap.exists) {
        throw new DispatchClaimError("NOT_FOUND", "Order not found", 404);
      }

      const orderData = orderSnap.data()!;
      const orderMerchantId = isValidMerchantId(orderData.merchantId)
        ? String(orderData.merchantId)
        : null;
      assertDispatcherForOrder(user, orderMerchantId);

      if (TERMINAL_ORDER_STATUSES.has(String(orderData.status ?? ""))) {
        throw new DispatchClaimError(
          "INVALID_ORDER_STATUS",
          `Cannot modify priority for order in status '${String(orderData.status)}'`,
          409
        );
      }

      const currentTier = normalizePriorityTier(orderData.priorityTier);
      const effectiveRiderId =
        typeof orderData.riderId === "string" && orderData.riderId.trim().length > 0
          ? orderData.riderId.trim()
          : null;

      let overrideFromMerchantId: string | null = null;
      let previousDeliverFirstOrderId: string | null = null;
      let finalDeliverFirstOrderId: string | null | undefined = undefined;

      if (deliverFirst !== undefined) {
        if (deliverFirst && (orderData.status !== "out_for_delivery" || !effectiveRiderId)) {
          throw new DispatchClaimError(
            "DELIVER_FIRST_REQUIRES_ACTIVE_RIDER",
            "Deliver First requires an out_for_delivery order assigned to a rider",
            409
          );
        }

        if (effectiveRiderId) {
          const riderRef = db.collection("riderStates").doc(effectiveRiderId);
          const riderSnap = await tx.get(riderRef);
          const riderData = riderSnap.exists ? (riderSnap.data() as Record<string, unknown>) : null;
          const existingDeliverFirstId =
            typeof riderData?.deliverFirstOrderId === "string" &&
            riderData.deliverFirstOrderId.trim().length > 0
              ? riderData.deliverFirstOrderId.trim()
              : null;
          previousDeliverFirstOrderId = existingDeliverFirstId;

          if (deliverFirst) {
            if (existingDeliverFirstId && existingDeliverFirstId !== orderId) {
              const prevOrderSnap = await tx.get(db.collection("orders").doc(existingDeliverFirstId));
              if (prevOrderSnap.exists) {
                const prevOrderData = prevOrderSnap.data()!;
                const prevMerchantId = isValidMerchantId(prevOrderData.merchantId)
                  ? String(prevOrderData.merchantId)
                  : null;
                const isStillActiveOnSameRider =
                  prevOrderData.status === "out_for_delivery" &&
                  prevOrderData.riderId === effectiveRiderId;

                if (
                  isStillActiveOnSameRider &&
                  prevMerchantId &&
                  prevMerchantId !== orderMerchantId
                ) {
                  if (!user.isSuperAdmin) {
                    throw new DispatchClaimError(
                      "DELIVER_FIRST_OWNED_BY_OTHER_SHOP",
                      "Rider's Deliver First slot is currently owned by another shop's active order.",
                      409
                    );
                  }
                  overrideFromMerchantId = prevMerchantId;
                }
              }
            }

            tx.set(
              riderRef,
              {
                deliverFirstOrderId: orderId,
                updatedAt: FieldValue.serverTimestamp(),
                updatedBy: user.uid,
              },
              { merge: true }
            );
            finalDeliverFirstOrderId = orderId;
          } else {
            if (existingDeliverFirstId === orderId) {
              tx.set(
                riderRef,
                {
                  deliverFirstOrderId: null,
                  updatedAt: FieldValue.serverTimestamp(),
                  updatedBy: user.uid,
                },
                { merge: true }
              );
              finalDeliverFirstOrderId = null;
            } else {
              finalDeliverFirstOrderId = existingDeliverFirstId;
            }
          }
        }
      }

      if (nextPriorityTier !== undefined) {
        tx.update(orderRef, {
          priorityTier: nextPriorityTier,
          priorityUpdatedAt: FieldValue.serverTimestamp(),
          priorityUpdatedBy: user.uid,
          priorityReason: reason,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: user.uid,
        });

        writeDispatchEventTx(tx, db, {
          orderId,
          merchantId: orderMerchantId,
          eventType: "ORDER_PRIORITY_UPDATED",
          actorUid: user.uid,
          actorRole: resolveActorRoleLabel(user),
          toRiderId: effectiveRiderId,
          reason,
          metadata: {
            previousPriorityTier: currentTier,
            nextPriorityTier,
          },
        });
      }

      if (deliverFirst !== undefined && effectiveRiderId) {
        writeDispatchEventTx(tx, db, {
          orderId,
          merchantId: orderMerchantId,
          eventType: "DELIVER_FIRST_UPDATED",
          actorUid: user.uid,
          actorRole: resolveActorRoleLabel(user),
          toRiderId: effectiveRiderId,
          reason,
          crossZoneOverride: Boolean(overrideFromMerchantId),
          metadata: {
            deliverFirst,
            previousDeliverFirstOrderId,
            nextDeliverFirstOrderId: finalDeliverFirstOrderId ?? null,
            overrideFromMerchantId,
          },
        });
      }

      const response: Record<string, unknown> = {
        success: true,
        status: "updated",
        orderId,
        priorityTier: nextPriorityTier ?? currentTier,
        ...(deliverFirst !== undefined
          ? {
              riderId: effectiveRiderId,
              deliverFirstOrderId: finalDeliverFirstOrderId ?? null,
            }
          : {}),
      };

      writeIdempotencyCompletedTx(tx, db, {
        uid: user.uid,
        key: idempotencyKey,
        operation: OPERATION,
        fingerprint: `${orderId}:${nextPriorityTier ?? ""}:${deliverFirst ?? ""}`,
        result: response,
        nowMs: Date.now(),
      });

      return {
        kind: "updated",
        response,
        merchantId: orderMerchantId!,
        overrideFromMerchantId,
        previousDeliverFirstOrderId,
      };
    });

    if (outcome.kind === "replay") {
      return NextResponse.json(outcome.response, { status: 200 });
    }

    if (outcome.overrideFromMerchantId) {
      await writeAuditLog({
        actorUid: user.uid,
        action: "admin.dispatch.deliver-first.override",
        targetPath: `orders/${orderId}`,
        beforeState: {
          deliverFirstOrderId: outcome.previousDeliverFirstOrderId,
          ownerMerchantId: outcome.overrideFromMerchantId,
        },
        afterState: {
          deliverFirstOrderId: orderId,
          merchantId: outcome.merchantId,
          reason,
        },
      });
    }

    return NextResponse.json(outcome.response, { status: 200 });
  } catch (err: unknown) {
    if (err instanceof DispatchClaimError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus }
      );
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
