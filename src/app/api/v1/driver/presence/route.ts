import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import {
  isValidMerchantId,
  normalizeActiveOrderIds,
  timestampToMillis,
  type MerchantRiderPresenceDTO,
} from "@/lib/dispatch/presence";
import {
  buildMerchantRiderPresenceDTO,
  buildSelfPresenceDTO,
  countActiveRiderDeliveries,
  getMerchantDispatchGroupId,
  hasActiveRiderDeliveries,
  loadGlobalDispatchConfig,
  loadGlobalPriorityWeights,
  loadRiderEffectiveMaxActiveOrders,
  normalizeAvailabilityStatus,
} from "@/lib/dispatch/presenceServer";
import { resolveRiderOfflineAlertsBestEffort } from "@/lib/dispatch/alerts";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    const { searchParams } = new URL(request.url);
    const requestedMerchantId = searchParams.get("merchantId");
    const requestedRiderUid = searchParams.get("riderUid");

    if (requestedRiderUid && requestedRiderUid !== user.uid && !user.isSuperAdmin) {
      return NextResponse.json(
        { error: "Forbidden: cannot view another rider's presence" },
        { status: 403 }
      );
    }

    getAdminApp();
    const db = getFirestore();

    const isMerchantOrAdminView =
      requestedMerchantId !== null ||
      ((user.isHotelAdmin || user.isMerchantStaff || user.isSuperAdmin) && !user.isRider);

    if (isMerchantOrAdminView) {
      if (!user.isHotelAdmin && !user.isMerchantStaff && !user.isSuperAdmin) {
        return NextResponse.json(
          { error: "Forbidden: merchant or admin access required" },
          { status: 403 }
        );
      }

      const targetMerchantId = requestedMerchantId ?? user.merchantId;
      if (!isValidMerchantId(targetMerchantId)) {
        return NextResponse.json({ error: "Valid merchantId is required" }, { status: 400 });
      }

      if (
        !user.isSuperAdmin &&
        (!isValidMerchantId(user.merchantId) || user.merchantId !== targetMerchantId)
      ) {
        return NextResponse.json(
          { error: "Forbidden: cross-merchant rider presence access denied" },
          { status: 403 }
        );
      }

      const [config, merchantDispatchGroupId, primarySnap] = await Promise.all([
        loadGlobalDispatchConfig(db),
        getMerchantDispatchGroupId(db, targetMerchantId),
        db.collection("riderStates").where("primaryMerchantId", "==", targetMerchantId).get(),
      ]);

      const riderDocs = new Map<string, Record<string, unknown>>();
      for (const docSnap of primarySnap.docs) {
        riderDocs.set(docSnap.id, docSnap.data() as Record<string, unknown>);
      }

      if (merchantDispatchGroupId !== null) {
        const groupSnap = await db
          .collection("riderStates")
          .where("dispatchGroupId", "==", merchantDispatchGroupId)
          .get();
        for (const docSnap of groupSnap.docs) {
          if (!riderDocs.has(docSnap.id)) {
            riderDocs.set(docSnap.id, docSnap.data() as Record<string, unknown>);
          }
        }
      }

      const nowMs = Date.now();
      const entries = Array.from(riderDocs.entries()).filter(
        ([uid]) => !requestedRiderUid || uid === requestedRiderUid
      );

      const riders: MerchantRiderPresenceDTO[] = await Promise.all(
        entries.map(async ([uid, data]) => {
          const activeDeliveries = await hasActiveRiderDeliveries(db, uid);
          return buildMerchantRiderPresenceDTO({
            riderUid: uid,
            data,
            nowMs,
            hasActiveDeliveries: activeDeliveries,
            config,
          });
        })
      );

      return NextResponse.json({
        success: true,
        merchantId: targetMerchantId,
        dispatchGroupId: merchantDispatchGroupId,
        riders,
        config,
      });
    }

    if (user.isRider) {
      if (!isValidMerchantId(user.merchantId)) {
        return NextResponse.json(
          { error: "Forbidden: valid merchant assignment required" },
          { status: 403 }
        );
      }

      const [config, priorityWeights, riderStateSnap, dispatchGroupId] = await Promise.all([
        loadGlobalDispatchConfig(db),
        loadGlobalPriorityWeights(db),
        db.collection("riderStates").doc(user.uid).get(),
        getMerchantDispatchGroupId(db, user.merchantId),
      ]);

      const data = riderStateSnap.exists ? (riderStateSnap.data() as Record<string, unknown>) : {};
      const hasInitializedCapacity = Array.isArray(data.activeOrderIds);
      const [effectiveMaxActiveOrders, activeOrderCount] = await Promise.all([
        loadRiderEffectiveMaxActiveOrders(db, data, user.merchantId),
        hasInitializedCapacity
          ? Promise.resolve(normalizeActiveOrderIds(data.activeOrderIds).length)
          : countActiveRiderDeliveries(db, user.uid),
      ]);
      const activeDeliveries = activeOrderCount > 0;
      const availabilityStatus = normalizeAvailabilityStatus(data.availabilityStatus);
      const lastHeartbeatAtMs = timestampToMillis(data.lastHeartbeatAt);
      const effectiveGroupId =
        typeof data.dispatchGroupId === "string" && data.dispatchGroupId.trim().length > 0
          ? data.dispatchGroupId
          : dispatchGroupId;

      const nowMs = Date.now();
      const presence = buildSelfPresenceDTO({
        riderUid: user.uid,
        primaryMerchantId: user.merchantId,
        dispatchGroupId: effectiveGroupId,
        availabilityStatus,
        lastHeartbeatAtMs,
        lastOnlineAt: data.lastOnlineAt,
        lastOfflineAt: data.lastOfflineAt,
        updatedAt: data.updatedAt,
        nowMs,
        hasActiveDeliveries: activeDeliveries,
        activeOrderCount,
        effectiveMaxActiveOrders,
        deliverFirstOrderId:
          typeof data.deliverFirstOrderId === "string" ? data.deliverFirstOrderId : null,
        config,
      });

      return NextResponse.json({ success: true, presence, config, priorityWeights });
    }

    return NextResponse.json({ error: "Forbidden: insufficient privileges" }, { status: 403 });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    if (!user.isRider) {
      return NextResponse.json(
        { error: "Forbidden: only riders can update presence" },
        { status: 403 }
      );
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (
      (body.riderUid !== undefined && body.riderUid !== user.uid) ||
      (body.uid !== undefined && body.uid !== user.uid)
    ) {
      return NextResponse.json(
        { error: "Forbidden: cannot modify another rider's presence" },
        { status: 403 }
      );
    }

    if (!isValidMerchantId(user.merchantId)) {
      return NextResponse.json(
        { error: "Forbidden: valid merchant assignment required" },
        { status: 403 }
      );
    }

    const nextStatus = body.status;
    if (nextStatus !== "ONLINE" && nextStatus !== "OFFLINE") {
      return NextResponse.json(
        { error: "status must be ONLINE or OFFLINE" },
        { status: 400 }
      );
    }

    getAdminApp();
    const db = getFirestore();
    const riderMerchantId = user.merchantId;

    const [config, priorityWeights, dispatchGroupId] = await Promise.all([
      loadGlobalDispatchConfig(db),
      loadGlobalPriorityWeights(db),
      getMerchantDispatchGroupId(db, riderMerchantId),
    ]);

    const riderRef = db.collection("riderStates").doc(user.uid);
    const existingData = await db.runTransaction(async (tx) => {
      const existingSnap = await tx.get(riderRef);
      const prev = existingSnap.exists ? (existingSnap.data() as Record<string, unknown>) : null;

      const writePayload: Record<string, unknown> = {
        riderUid: user.uid,
        primaryMerchantId: riderMerchantId,
        dispatchGroupId,
        availabilityStatus: nextStatus,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: user.uid,
      };

      if (!existingSnap.exists) {
        writePayload.createdAt = FieldValue.serverTimestamp();
      }

      if (nextStatus === "ONLINE") {
        writePayload.lastHeartbeatAt = FieldValue.serverTimestamp();
        writePayload.lastOnlineAt = FieldValue.serverTimestamp();
        writePayload.lastOfflineAt = prev?.lastOfflineAt ?? null;
      } else {
        writePayload.lastOfflineAt = FieldValue.serverTimestamp();
        writePayload.lastHeartbeatAt = prev?.lastHeartbeatAt ?? null;
        writePayload.lastOnlineAt = prev?.lastOnlineAt ?? null;
      }

      tx.set(riderRef, writePayload, { merge: true });
      return prev;
    });

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const hasInitializedCapacity = Array.isArray(existingData?.activeOrderIds);
    const [effectiveMaxActiveOrders, activeOrderCount] = await Promise.all([
      loadRiderEffectiveMaxActiveOrders(db, existingData, riderMerchantId),
      hasInitializedCapacity
        ? Promise.resolve(normalizeActiveOrderIds(existingData?.activeOrderIds).length)
        : countActiveRiderDeliveries(db, user.uid),
    ]);
    const activeDeliveries = activeOrderCount > 0;

    if (nextStatus === "ONLINE" && activeDeliveries) {
      const knownActiveIds = normalizeActiveOrderIds(existingData?.activeOrderIds);
      if (knownActiveIds.length > 0) {
        await resolveRiderOfflineAlertsBestEffort(
          db,
          knownActiveIds,
          user.uid,
          "Assigned rider returned ONLINE"
        );
      }
    }

    const lastHeartbeatAtMs =
      nextStatus === "ONLINE" ? nowMs : timestampToMillis(existingData?.lastHeartbeatAt);

    const presence = buildSelfPresenceDTO({
      riderUid: user.uid,
      primaryMerchantId: riderMerchantId,
      dispatchGroupId,
      availabilityStatus: nextStatus,
      lastHeartbeatAtMs,
      lastOnlineAt: nextStatus === "ONLINE" ? nowIso : existingData?.lastOnlineAt,
      lastOfflineAt: nextStatus === "OFFLINE" ? nowIso : existingData?.lastOfflineAt,
      updatedAt: nowIso,
      nowMs,
      hasActiveDeliveries: activeDeliveries,
      activeOrderCount,
      effectiveMaxActiveOrders,
      deliverFirstOrderId:
        typeof existingData?.deliverFirstOrderId === "string"
          ? existingData.deliverFirstOrderId
          : null,
      config,
    });

    return NextResponse.json({ success: true, presence, config, priorityWeights });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
