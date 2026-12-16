import { NextRequest, NextResponse } from "next/server";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getAuthErrorStatus, requireSuperAdmin } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { normalizeActiveOrderIds } from "@/lib/dispatch/presence";
import { writeDispatchEventTx } from "@/lib/dispatch/outbox";

interface DriftReportEntry {
  riderUid: string;
  previousIds: string[];
  expectedIds: string[];
  repaired: boolean;
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireSuperAdmin(request);
    const body = await request.json().catch(() => ({}));
    const targetRiderUid =
      typeof body?.riderUid === "string" && body.riderUid.trim() ? body.riderUid.trim() : null;

    getAdminApp();
    const db = getFirestore();

    const riderUids: string[] = [];
    if (targetRiderUid) {
      const snap = await db.collection("riderStates").doc(targetRiderUid).get();
      if (!snap.exists) {
        return NextResponse.json({ error: "Rider state not found" }, { status: 404 });
      }
      riderUids.push(targetRiderUid);
    } else {
      const allRiders = await db.collection("riderStates").limit(200).get();
      for (const d of allRiders.docs) {
        riderUids.push(d.id);
      }
    }

    const reports: DriftReportEntry[] = [];

    for (const riderUid of riderUids) {
      const entry = await db.runTransaction(async (tx) => {
        const riderRef = db.collection("riderStates").doc(riderUid);
        const [riderSnap, directActiveSnap, inboundHandoffSnap] = await Promise.all([
          tx.get(riderRef),
          tx.get(
            db
              .collection("orders")
              .where("riderId", "==", riderUid)
              .where("status", "==", "out_for_delivery")
          ),
          tx.get(
            db
              .collection("orders")
              .where("status", "==", "out_for_delivery")
              .where("handoff.status", "==", "PENDING")
              .where("handoff.toRiderId", "==", riderUid)
          ),
        ]);

        if (!riderSnap.exists) {
          return { riderUid, previousIds: [], expectedIds: [], repaired: false };
        }

        const riderData = riderSnap.data()!;
        const previousIds = normalizeActiveOrderIds(riderData.activeOrderIds);
        const expectedIds = normalizeActiveOrderIds([
          ...directActiveSnap.docs.map((d) => d.id),
          ...inboundHandoffSnap.docs.map((d) => d.id),
        ]);

        const prevSorted = [...previousIds].sort();
        const expSorted = [...expectedIds].sort();
        const sameSet =
          Array.isArray(riderData.activeOrderIds) &&
          Number(riderData.activeOrderCount) === expectedIds.length &&
          prevSorted.length === expSorted.length &&
          prevSorted.every((v, idx) => v === expSorted[idx]);

        const currentDeliverFirst =
          typeof riderData.deliverFirstOrderId === "string" &&
          riderData.deliverFirstOrderId.trim().length > 0
            ? riderData.deliverFirstOrderId.trim()
            : null;
        const staleDeliverFirst =
          currentDeliverFirst !== null && !expectedIds.includes(currentDeliverFirst);

        if (sameSet && !staleDeliverFirst) {
          return { riderUid, previousIds, expectedIds, repaired: false };
        }

        tx.set(
          riderRef,
          {
            activeOrderIds: expectedIds,
            activeOrderCount: expectedIds.length,
            ...(staleDeliverFirst ? { deliverFirstOrderId: null } : {}),
            capacitySeededAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: admin.uid,
          },
          { merge: true }
        );

        writeDispatchEventTx(tx, db, {
          orderId: null,
          merchantId:
            typeof riderData.primaryMerchantId === "string"
              ? riderData.primaryMerchantId
              : null,
          eventType: "CAPACITY_RECONCILED",
          actorUid: admin.uid,
          actorRole: "super_admin",
          toRiderId: riderUid,
          metadata: { previousIds, expectedIds },
        });

        return { riderUid, previousIds, expectedIds, repaired: true };
      });

      if (entry.repaired) {
        await writeAuditLog({
          actorUid: admin.uid,
          action: "admin.dispatch.reconcile-capacity",
          targetPath: `riderStates/${riderUid}`,
          beforeState: { activeOrderIds: entry.previousIds },
          afterState: { activeOrderIds: entry.expectedIds },
        });
      }
      reports.push(entry);
    }

    return NextResponse.json({
      success: true,
      checkedCount: reports.length,
      repairedCount: reports.filter((r) => r.repaired).length,
      reports,
    });
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
