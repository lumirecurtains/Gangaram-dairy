import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore, type DocumentSnapshot } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { isValidMerchantId } from "@/lib/dispatch/presence";
import { writeDispatchEventTx } from "@/lib/dispatch/outbox";

export const dynamic = "force-dynamic";

const REFRESH_PAGE_SIZE = 100;

export async function GET(request: NextRequest) {
  try {
    await requireSuperAdmin(request);
    getAdminApp();
    const db = getFirestore();

    const [groupsSnap, merchantsSnap] = await Promise.all([
      db.collection("dispatchGroups").limit(100).get(),
      db.collection("merchants").limit(200).get(),
    ]);

    const groups = groupsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const merchants = merchantsSnap.docs.map((d) => ({
      merchantId: d.id,
      dispatchGroupId:
        typeof d.data()?.dispatchGroupId === "string" ? d.data()!.dispatchGroupId : null,
      onboardingStatus: d.data()?.onboardingStatus ?? null,
    }));

    return NextResponse.json({ success: true, groups, merchants });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}

/**
 * Super Admin endpoint to assign/move/remove a merchant across dispatchGroups.
 * Updates merchants/{merchantId}.dispatchGroupId + dispatchGroups mirror atomically,
 * syncs primary riderStates, and paginates ALL unassigned ready orders (never capped at 100)
 * while preserving existing out_for_delivery assignments untouched.
 */
export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    const body = await request.json();
    const { merchantId, dispatchGroupId, groupName } = body ?? {};

    if (!isValidMerchantId(merchantId)) {
      return NextResponse.json({ error: "Valid merchantId is required" }, { status: 400 });
    }

    const nextGroupId =
      dispatchGroupId === null || dispatchGroupId === ""
        ? null
        : isValidMerchantId(dispatchGroupId)
          ? dispatchGroupId
          : "__INVALID__";

    if (nextGroupId === "__INVALID__") {
      return NextResponse.json({ error: "Invalid dispatchGroupId" }, { status: 400 });
    }

    getAdminApp();
    const db = getFirestore();
    const merchantRef = db.collection("merchants").doc(merchantId);

    const txOutcome = await db.runTransaction(async (tx) => {
      const merchantSnap = await tx.get(merchantRef);
      if (!merchantSnap.exists) {
        return { kind: "not_found" as const };
      }

      const prevGroupId =
        typeof merchantSnap.data()?.dispatchGroupId === "string" &&
        merchantSnap.data()!.dispatchGroupId.trim().length > 0
          ? merchantSnap.data()!.dispatchGroupId.trim()
          : null;

      const prevGroupRef = prevGroupId ? db.collection("dispatchGroups").doc(prevGroupId) : null;
      const nextGroupRef = nextGroupId ? db.collection("dispatchGroups").doc(nextGroupId) : null;

      const [prevGroupSnap, nextGroupSnap] = await Promise.all([
        prevGroupRef ? tx.get(prevGroupRef) : Promise.resolve(null),
        nextGroupRef && nextGroupId !== prevGroupId ? tx.get(nextGroupRef) : Promise.resolve(null),
      ]);

      tx.update(merchantRef, {
        dispatchGroupId: nextGroupId,
        updatedAt: FieldValue.serverTimestamp(),
      });

      if (prevGroupRef && prevGroupId !== nextGroupId && prevGroupSnap?.exists) {
        const prevMembers = Array.isArray(prevGroupSnap.data()?.merchantIds)
          ? (prevGroupSnap.data()!.merchantIds as string[])
          : [];
        tx.update(prevGroupRef, {
          merchantIds: prevMembers.filter((m) => m !== merchantId),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: admin.uid,
        });
      }

      if (nextGroupRef && nextGroupId) {
        const targetSnap = nextGroupId === prevGroupId ? prevGroupSnap : nextGroupSnap;
        const existingMembers =
          targetSnap && targetSnap.exists && Array.isArray(targetSnap.data()?.merchantIds)
            ? (targetSnap.data()!.merchantIds as string[])
            : [];
        const updatedMembers = existingMembers.includes(merchantId)
          ? existingMembers
          : [...existingMembers, merchantId];

        tx.set(
          nextGroupRef,
          {
            groupId: nextGroupId,
            name:
              typeof groupName === "string" && groupName.trim()
                ? groupName.trim()
                : targetSnap?.exists && typeof targetSnap.data()?.name === "string"
                  ? targetSnap.data()!.name
                  : nextGroupId,
            merchantIds: updatedMembers,
            isActive: true,
            ...(targetSnap?.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: admin.uid,
          },
          { merge: true }
        );
      }

      writeDispatchEventTx(tx, db, {
        orderId: null,
        merchantId,
        eventType: "DISPATCH_GROUP_UPDATED",
        actorUid: admin.uid,
        actorRole: "super_admin",
        metadata: { previousGroupId: prevGroupId, nextGroupId },
      });

      return { kind: "updated" as const, prevGroupId };
    });

    if (txOutcome.kind === "not_found") {
      return NextResponse.json({ error: "Merchant not found" }, { status: 404 });
    }

    // Sync primary riders belonging to this shop
    let ridersUpdated = 0;
    const riderSnap = await db
      .collection("riderStates")
      .where("primaryMerchantId", "==", merchantId)
      .get();
    if (!riderSnap.empty) {
      const batch = db.batch();
      for (const doc of riderSnap.docs) {
        batch.update(doc.ref, {
          dispatchGroupId: nextGroupId,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: admin.uid,
        });
        ridersUpdated += 1;
      }
      await batch.commit();
    }

    // Paginated refresh of ALL unassigned ready orders for this shop (never stops at 100).
    // Existing out_for_delivery orders remain completely untouched to preserve active assignments.
    let refreshedReadyOrders = 0;
    let lastDoc: DocumentSnapshot | null = null;
    while (true) {
      let q = db
        .collection("orders")
        .where("merchantId", "==", merchantId)
        .where("status", "==", "ready")
        .where("riderId", "==", null)
        .orderBy("createdAt", "asc")
        .limit(REFRESH_PAGE_SIZE);

      if (lastDoc) {
        q = q.startAfter(lastDoc);
      }

      const pageSnap = await q.get();
      if (pageSnap.empty) {
        break;
      }

      const batch = db.batch();
      for (const docSnap of pageSnap.docs) {
        batch.update(docSnap.ref, {
          dispatchGroupId: nextGroupId,
          updatedAt: FieldValue.serverTimestamp(),
        });
        refreshedReadyOrders += 1;
      }
      await batch.commit();

      if (pageSnap.docs.length < REFRESH_PAGE_SIZE) {
        break;
      }
      lastDoc = pageSnap.docs[pageSnap.docs.length - 1];
    }

    await writeAuditLog({
      actorUid: admin.uid,
      action: "admin.dispatch-group.update",
      targetPath: `merchants/${merchantId}`,
      beforeState: { dispatchGroupId: txOutcome.prevGroupId },
      afterState: {
        dispatchGroupId: nextGroupId,
        ridersUpdated,
        refreshedReadyOrders,
      },
    });

    return NextResponse.json({
      success: true,
      merchantId,
      previousGroupId: txOutcome.prevGroupId,
      dispatchGroupId: nextGroupId,
      ridersUpdated,
      refreshedReadyOrders,
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
