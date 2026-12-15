// ============================================================
// POST /api/v1/orders/[id]/delivery/complete — Verify PIN & Deliver
// Module 5 / Phase 1 Batch 2 — Releases rider capacity atomically on delivery
// Module 18 — Sends order.delivered notification strictly post-commit
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { verifyAuth, getAuthErrorStatus } from "@/lib/api/verifyAuth";
import { claimIdempotencyKey, storeIdempotencyResult } from "@/lib/security/idempotencyGuard";
import { createNotification } from "@/lib/notify/createNotification";
import {
  readRiderCapacitySnapshotTx,
  writeReleasedRiderSlotTx,
} from "@/lib/dispatch/capacityTx";
import * as crypto from "crypto";
import { getStorage } from "firebase-admin/storage";
import { v4 as uuidv4 } from "uuid";

const MAX_PROOF_BYTES = 5 * 1024 * 1024; // 5MB
const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function parseImageDataUri(dataUri: string): { buffer: Buffer; contentType: string; ext: string } {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUri.trim());
  if (!match) {
    throw new Error("INVALID_PROOF_FORMAT");
  }
  const contentType = match[1];
  const ext = MIME_TO_EXT[contentType];
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length === 0 || buffer.length > MAX_PROOF_BYTES) {
    throw new Error("INVALID_PROOF_SIZE");
  }
  return { buffer, contentType, ext };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let claimedIdempotency = false;
  let claimedKey = "";
  let claimedUid = "";

  const clearUnfinishedIdempotencyLock = async () => {
    if (!claimedIdempotency || !claimedKey || !claimedUid) return;
    try {
      await getFirestore().collection("idempotencyKeys").doc(`${claimedUid}_${claimedKey}`).delete();
    } catch {
      // Best-effort cleanup so failed validation/PIN attempts do not stay stuck processing
    }
  };

  try {
    const user = await verifyAuth(request);

    if (!user.isRider) {
      return NextResponse.json({ error: "Forbidden: Rider access required" }, { status: 403 });
    }

    const { id: orderId } = await params;
    if (!orderId || orderId.includes("/") || orderId.includes("..")) {
      return NextResponse.json({ error: "Invalid orderId" }, { status: 400 });
    }

    const idempotencyKey = request.headers.get("Idempotency-Key");
    if (!idempotencyKey || !idempotencyKey.trim() || idempotencyKey.includes("/")) {
      return NextResponse.json({ error: "Idempotency-Key header is required" }, { status: 400 });
    }

    const idemResult = await claimIdempotencyKey(idempotencyKey, user.uid, {
      operation: "orders:delivery-complete",
      fingerprint: orderId,
    });
    if (idemResult.isDuplicate) {
      const maybeConflict = idemResult.existingResult as { __idempotencyConflict?: boolean } | null;
      if (maybeConflict?.__idempotencyConflict) {
        return NextResponse.json(
          { error: "Idempotency-Key was used for a different order" },
          { status: 409 }
        );
      }
      if (idemResult.isProcessing) {
        return NextResponse.json({ error: "Request already processing" }, { status: 429 });
      }
      return NextResponse.json(idemResult.existingResult);
    }

    claimedIdempotency = true;
    claimedKey = idempotencyKey;
    claimedUid = user.uid;

    const body = await request.json();
    const { deliveryPin, proofImageUri } = body ?? {};

    // At least one of PIN or proof image is required
    if ((!deliveryPin || String(deliveryPin).length !== 4) && !proofImageUri) {
      await clearUnfinishedIdempotencyLock();
      return NextResponse.json({ error: "PIN or delivery proof required" }, { status: 400 });
    }

    getAdminApp();
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);

    type CompleteOutcome =
      | { kind: "invalid_pin"; remaining: number }
      | {
          kind: "delivered";
          proofUploadRequired: boolean;
          notifyUserId: string | null;
          activeOrderCount: number | null;
        };

    const result = await db.runTransaction<CompleteOutcome>(async (transaction) => {
      // Phase 1 — Read order + rider capacity state before any write
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists) throw new Error("NOT_FOUND");

      const orderData = orderSnap.data()!;

      if (orderData.status !== "out_for_delivery") {
        throw new Error(
          `Cannot deliver: order is in '${orderData.status}' state, expected 'out_for_delivery'`
        );
      }

      if (orderData.riderId !== user.uid) {
        throw new Error("UNAUTHORIZED_RIDER");
      }

      const capacitySnapshot = await readRiderCapacitySnapshotTx(
        transaction,
        db,
        user.uid,
        typeof orderData.merchantId === "string" ? orderData.merchantId : user.merchantId
      );

      // Phase 2 — Validation (never touch riderStates on PIN failure or lockout)
      if ((orderData.failedPinAttempts || 0) >= 5) {
        throw new Error("LOCKED_OUT");
      }

      if (deliveryPin && String(deliveryPin).length === 4) {
        const [salt, hash] = (orderData.deliveryPinHash || ":").split(":");
        const computedHash = crypto.scryptSync(String(deliveryPin), salt, 64).toString("hex");

        if (hash !== computedHash) {
          transaction.update(orderRef, {
            failedPinAttempts: FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          });

          const attempts = (orderData.failedPinAttempts || 0) + 1;
          return { kind: "invalid_pin", remaining: 5 - attempts };
        }
      }

      // Phase 3 — Atomic writes: mark delivered and release capacity slot together
      transaction.update(orderRef, {
        status: "delivered",
        deliveredAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      const released = writeReleasedRiderSlotTx(transaction, db, {
        riderUid: user.uid,
        riderExists: capacitySnapshot.riderExists,
        currentOrderIds: capacitySnapshot.currentOrderIds,
        orderId,
        wasSeeded: capacitySnapshot.wasSeeded,
        actorUid: user.uid,
      });

      return {
        kind: "delivered",
        proofUploadRequired: Boolean(proofImageUri),
        notifyUserId: typeof orderData.userId === "string" ? orderData.userId : null,
        activeOrderCount: released ? released.activeOrderCount : null,
      };
    });

    if (result.kind === "invalid_pin") {
      await clearUnfinishedIdempotencyLock();
      return NextResponse.json(
        { error: `Invalid PIN. ${result.remaining} attempts remaining.` },
        { status: 400 }
      );
    }

    // Post-commit notification strictly outside transaction
    if (result.notifyUserId) {
      await createNotification({
        userId: result.notifyUserId,
        type: "order.delivered",
        title: "Delivered!",
        body: "Your order has been delivered. Enjoy your meal!",
        link: `/order/${orderId}`,
        metadata: { orderId },
      });
    }

    // Upload delivery proof AFTER transaction succeeds via Admin SDK
    let proofStoragePath: string | null = null;
    if (proofImageUri && result.proofUploadRequired) {
      try {
        const bucketName = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
        if (!bucketName) {
          console.warn("Delivery proof upload skipped: NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET not configured");
        } else {
          const { buffer, contentType, ext } = parseImageDataUri(String(proofImageUri));
          const storagePath = `delivery-proofs/${orderId}/${uuidv4()}.${ext}`;
          const file = getStorage(getAdminApp()).bucket(bucketName).file(storagePath);

          await file.save(buffer, {
            contentType,
            resumable: false,
            metadata: {
              metadata: {
                orderId,
                uploadedBy: user.uid,
                uploadedAt: new Date().toISOString(),
              },
            },
          });

          proofStoragePath = storagePath;
          await orderRef.update({
            deliveryProofUrl: proofStoragePath,
            proofUploadedAt: FieldValue.serverTimestamp(),
          });
        }
      } catch (uploadErr: unknown) {
        const msg = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
        console.error("Delivery proof upload error:", msg);
      }
    }

    const finalResult = {
      success: true,
      orderId,
      currentStatus: "delivered",
      proofUploaded: !!proofStoragePath,
      ...(typeof result.activeOrderCount === "number"
        ? { activeOrderCount: result.activeOrderCount }
        : {}),
    };
    await storeIdempotencyResult(idempotencyKey, user.uid, finalResult);

    return NextResponse.json(finalResult);
  } catch (err: unknown) {
    await clearUnfinishedIdempotencyLock();

    const message = err instanceof Error ? err.message : "Internal server error";
    if (message === "NOT_FOUND") {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    if (message.startsWith("Cannot deliver")) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    if (message === "UNAUTHORIZED_RIDER") {
      return NextResponse.json(
        { error: "Unauthorized: order assigned to another rider" },
        { status: 403 }
      );
    }
    if (message === "LOCKED_OUT") {
      return NextResponse.json(
        { error: "Too many failed PIN attempts. Contact admin." },
        { status: 429 }
      );
    }
    console.error("Delivery complete error:", err);
    return NextResponse.json({ error: message }, { status: getAuthErrorStatus(err) });
  }
}
