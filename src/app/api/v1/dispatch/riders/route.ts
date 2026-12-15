import { NextRequest, NextResponse } from "next/server";
import { getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, verifyAuth } from "@/lib/api/verifyAuth";
import {
  computeRiderPresenceState,
  isValidMerchantId,
  normalizeActiveOrderIds,
  resolveEffectiveMaxActiveOrders,
  timestampToMillis,
} from "@/lib/dispatch/presence";
import {
  countActiveRiderDeliveries,
  getMerchantDispatchGroupId,
  loadGlobalDispatchConfig,
  normalizeAvailabilityStatus,
} from "@/lib/dispatch/presenceServer";
import type { SanitizedDispatchRiderDTO } from "@/lib/dispatch/dispatchServer";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    if (!user.isSuperAdmin && !user.isHotelAdmin && !user.isMerchantStaff) {
      return NextResponse.json(
        { error: "Forbidden: Merchant or Admin access required" },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const targetMerchantId = searchParams.get("merchantId") ?? user.merchantId;
    const includeAll = user.isSuperAdmin && searchParams.get("includeAll") === "true";

    if (!isValidMerchantId(targetMerchantId)) {
      return NextResponse.json({ error: "Valid merchantId is required" }, { status: 400 });
    }

    if (
      !user.isSuperAdmin &&
      (!isValidMerchantId(user.merchantId) || user.merchantId !== targetMerchantId)
    ) {
      return NextResponse.json(
        { error: "Forbidden: cross-merchant dispatch roster access denied" },
        { status: 403 }
      );
    }

    getAdminApp();
    const db = getFirestore();

    const [presenceConfig, globalCfgSnap, targetMerchantCfgSnap, merchantGroupId] =
      await Promise.all([
        loadGlobalDispatchConfig(db),
        db.collection("dispatchConfig").doc("global").get(),
        db.collection("dispatchConfig").doc(targetMerchantId).get(),
        getMerchantDispatchGroupId(db, targetMerchantId),
      ]);

    const riderDocs = new Map<string, Record<string, unknown>>();
    if (includeAll) {
      const allSnap = await db.collection("riderStates").limit(200).get();
      for (const d of allSnap.docs) {
        riderDocs.set(d.id, d.data() as Record<string, unknown>);
      }
    } else {
      const primarySnap = await db
        .collection("riderStates")
        .where("primaryMerchantId", "==", targetMerchantId)
        .get();
      for (const d of primarySnap.docs) {
        riderDocs.set(d.id, d.data() as Record<string, unknown>);
      }
      if (merchantGroupId !== null) {
        const groupSnap = await db
          .collection("riderStates")
          .where("dispatchGroupId", "==", merchantGroupId)
          .get();
        for (const d of groupSnap.docs) {
          if (!riderDocs.has(d.id)) {
            riderDocs.set(d.id, d.data() as Record<string, unknown>);
          }
        }
      }
    }

    const globalCfgData = globalCfgSnap.exists
      ? (globalCfgSnap.data() as Record<string, unknown>)
      : null;
    const nowMs = Date.now();

    // Hotel Admin DTOs strictly exclude activeOrderIds, phone numbers, and foreign PII.
    const riders: SanitizedDispatchRiderDTO[] = await Promise.all(
      Array.from(riderDocs.entries()).map(async ([uid, data]) => {
        const riderPrimaryMerchant =
          typeof data.primaryMerchantId === "string" && isValidMerchantId(data.primaryMerchantId)
            ? data.primaryMerchantId
            : "";
        const isPrimaryForShop = riderPrimaryMerchant === targetMerchantId;
        const riderGroup =
          typeof data.dispatchGroupId === "string" && data.dispatchGroupId.trim().length > 0
            ? data.dispatchGroupId.trim()
            : null;
        const eligibleForShop =
          isPrimaryForShop ||
          (merchantGroupId !== null && riderGroup !== null && riderGroup === merchantGroupId);

        const activeOrderCount = Array.isArray(data.activeOrderIds)
          ? normalizeActiveOrderIds(data.activeOrderIds).length
          : await countActiveRiderDeliveries(db, uid);

        const merchantCfgSnap = isPrimaryForShop
          ? targetMerchantCfgSnap
          : riderPrimaryMerchant
            ? await db.collection("dispatchConfig").doc(riderPrimaryMerchant).get()
            : null;
        const effectiveMaxActiveOrders = resolveEffectiveMaxActiveOrders({
          riderState: data,
          merchantConfig:
            merchantCfgSnap && merchantCfgSnap.exists
              ? (merchantCfgSnap.data() as Record<string, unknown>)
              : null,
          globalConfig: globalCfgData,
        });

        const availabilityStatus = normalizeAvailabilityStatus(data.availabilityStatus);
        const lastHeartbeatAtMs = timestampToMillis(data.lastHeartbeatAt);
        const presenceState = computeRiderPresenceState({
          availabilityStatus,
          lastHeartbeatAtMs,
          nowMs,
          hasActiveDeliveries: activeOrderCount > 0,
          isReconnecting: false,
          config: presenceConfig,
        });

        return {
          riderUid: uid,
          label: `Rider #${uid.slice(-6).toUpperCase()}`,
          isPrimaryForShop,
          dispatchGroupId: isPrimaryForShop || eligibleForShop ? riderGroup : null,
          availabilityStatus,
          presenceState,
          activeOrderCount,
          effectiveMaxActiveOrders,
          lastHeartbeatAt:
            lastHeartbeatAtMs !== null ? new Date(lastHeartbeatAtMs).toISOString() : null,
          eligibleForShop,
        };
      })
    );

    return NextResponse.json({
      success: true,
      merchantId: targetMerchantId,
      dispatchGroupId: merchantGroupId,
      riders,
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
