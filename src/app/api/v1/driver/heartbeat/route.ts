import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import {
  isDuplicateHeartbeat,
  isValidMerchantId,
  normalizeActiveOrderIds,
  timestampToMillis,
} from "@/lib/dispatch/presence";
import {
  buildSelfPresenceDTO,
  countActiveRiderDeliveries,
  getMerchantDispatchGroupId,
  loadGlobalDispatchConfig,
  loadRiderEffectiveMaxActiveOrders,
} from "@/lib/dispatch/presenceServer";
import { resolveRiderOfflineAlertsBestEffort } from "@/lib/dispatch/alerts";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    if (!user.isRider) {
      return NextResponse.json(
        { error: "Forbidden: only riders can send heartbeats" },
        { status: 403 }
      );
    }

    let body: Record<string, unknown> = {};
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      try {
        const parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      }
    }

    if (
      (body.riderUid !== undefined && body.riderUid !== user.uid) ||
      (body.uid !== undefined && body.uid !== user.uid)
    ) {
      return NextResponse.json(
        { error: "Forbidden: cannot send heartbeat for another rider" },
        { status: 403 }
      );
    }

    if (!isValidMerchantId(user.merchantId)) {
      return NextResponse.json(
        { error: "Forbidden: valid merchant assignment required" },
        { status: 403 }
      );
    }

    const riderMerchantId = user.merchantId;

    getAdminApp();
    const db = getFirestore();

    const [config, fallbackGroupId] = await Promise.all([
      loadGlobalDispatchConfig(db),
      getMerchantDispatchGroupId(db, riderMerchantId),
    ]);

    const nowMs = Date.now();
    const riderRef = db.collection("riderStates").doc(user.uid);

    const txResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(riderRef);
      if (!snap.exists || snap.data()?.availabilityStatus !== "ONLINE") {
        throw new Error("RIDER_OFFLINE");
      }

      const data = snap.data() as Record<string, unknown>;
      const lastHeartbeatAtMs = timestampToMillis(data.lastHeartbeatAt);

      if (isDuplicateHeartbeat(lastHeartbeatAtMs, nowMs, config)) {
        return {
          deduplicated: true,
          data,
          effectiveHeartbeatMs: lastHeartbeatAtMs,
        };
      }

      tx.update(riderRef, {
        lastHeartbeatAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      });

      return {
        deduplicated: false,
        data,
        effectiveHeartbeatMs: nowMs,
      };
    });

    const hasInitializedCapacity = Array.isArray(txResult.data.activeOrderIds);
    const [effectiveMaxActiveOrders, activeOrderCount] = await Promise.all([
      loadRiderEffectiveMaxActiveOrders(db, txResult.data, riderMerchantId),
      hasInitializedCapacity
        ? Promise.resolve(normalizeActiveOrderIds(txResult.data.activeOrderIds).length)
        : countActiveRiderDeliveries(db, user.uid),
    ]);
    const activeDeliveries = activeOrderCount > 0;

    if (!txResult.deduplicated && activeDeliveries) {
      const knownActiveIds = normalizeActiveOrderIds(txResult.data.activeOrderIds);
      if (knownActiveIds.length > 0) {
        await resolveRiderOfflineAlertsBestEffort(
          db,
          knownActiveIds,
          user.uid,
          "Assigned rider heartbeat recovered"
        );
      }
    }
    const effectiveGroupId =
      typeof txResult.data.dispatchGroupId === "string" &&
      txResult.data.dispatchGroupId.trim().length > 0
        ? txResult.data.dispatchGroupId
        : fallbackGroupId;

    const presence = buildSelfPresenceDTO({
      riderUid: user.uid,
      primaryMerchantId: riderMerchantId,
      dispatchGroupId: effectiveGroupId,
      availabilityStatus: "ONLINE",
      lastHeartbeatAtMs: txResult.effectiveHeartbeatMs,
      lastOnlineAt: txResult.data.lastOnlineAt,
      lastOfflineAt: txResult.data.lastOfflineAt,
      updatedAt: txResult.deduplicated ? txResult.data.updatedAt : new Date(nowMs).toISOString(),
      nowMs,
      hasActiveDeliveries: activeDeliveries,
      activeOrderCount,
      effectiveMaxActiveOrders,
      config,
    });

    return NextResponse.json({
      success: true,
      deduplicated: txResult.deduplicated,
      presence,
      config,
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.message === "RIDER_OFFLINE") {
      return NextResponse.json(
        { error: "Rider must be ONLINE to send heartbeats", code: "RIDER_OFFLINE" },
        { status: 409 }
      );
    }
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
