import { Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  getFailureScope,
  getResponsibleRoleForFailure,
} from "@/lib/business-layer/failure-mapping";
import { computeRiderPresenceState, timestampToMillis } from "@/lib/dispatch/presence";
import { loadGlobalDispatchConfig, loadGlobalPriorityWeights, normalizeAvailabilityStatus } from "@/lib/dispatch/presenceServer";

export type AlertSeverity = "WARN" | "CRITICAL";

export interface AlertEvaluationSummary {
  evaluatedReadyCount: number;
  evaluatedTransitCount: number;
  readyTruncated: boolean;
  transitTruncated: boolean;
  backlogTruncated: boolean;
  alertsTriggered: number;
  locksResolved: number;
}

export const BACKLOG_EVAL_LIMIT = 50;
export const BACKLOG_FETCH_LIMIT = BACKLOG_EVAL_LIMIT + 1;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
const HANDOFF_STUCK_MIN = 10;

export async function upsertAlertLockAndIncidentTx(
  db: Firestore,
  params: {
    dedupKey: string;
    failureId: string;
    severity: AlertSeverity;
    merchantId: string | null;
    orderId: string | null;
    riderId?: string | null;
    description: string;
    nowMs: number;
    cooldownMs?: number;
  }
): Promise<boolean> {
  const lockRef = db.collection("activeAlertLocks").doc(params.dedupKey);
  const cooldownMs = params.cooldownMs ?? DEFAULT_COOLDOWN_MS;

  return db.runTransaction(async (tx) => {
    const lockSnap = await tx.get(lockRef);
    const existing = lockSnap.exists ? (lockSnap.data() as Record<string, unknown>) : null;
    const isActive = existing?.status === "active";
    const existingSeverity = existing?.severity as AlertSeverity | undefined;
    const cooldownUntilMs = timestampToMillis(existing?.cooldownUntil);

    const isEscalation = isActive && existingSeverity === "WARN" && params.severity === "CRITICAL";
    if (isActive && !isEscalation && cooldownUntilMs !== null && cooldownUntilMs > params.nowMs) {
      return false;
    }

    const nowTs = Timestamp.fromMillis(params.nowMs);
    const cooldownUntilTs = Timestamp.fromMillis(params.nowMs + cooldownMs);

    let incidentId =
      isActive && typeof existing?.incidentId === "string" && existing.incidentId
        ? existing.incidentId
        : null;

    if (!incidentId) {
      const incidentRef = db.collection("incidents").doc();
      incidentId = incidentRef.id;
      const scope = getFailureScope(params.failureId) ?? "PLATFORM";
      const responsibleRole = getResponsibleRoleForFailure(params.failureId) ?? "PLATFORM_OWNER";

      tx.set(incidentRef, {
        failureId: params.failureId,
        scope,
        responsibleRole,
        merchantId: params.merchantId,
        orderId: params.orderId,
        riderId: params.riderId ?? null,
        severity: params.severity,
        dedupKey: params.dedupKey,
        description: params.description,
        status: "open",
        createdAt: nowTs,
        updatedAt: nowTs,
      });
    } else if (isEscalation) {
      tx.update(db.collection("incidents").doc(incidentId), {
        severity: params.severity,
        description: params.description,
        updatedAt: nowTs,
      });
    }

    tx.set(
      lockRef,
      {
        dedupKey: params.dedupKey,
        failureId: params.failureId,
        severity: params.severity,
        status: "active",
        incidentId,
        merchantId: params.merchantId,
        orderId: params.orderId,
        riderId: params.riderId ?? null,
        cooldownUntil: cooldownUntilTs,
        lastTriggeredAt: nowTs,
        updatedAt: nowTs,
        ...(lockSnap.exists ? {} : { createdAt: nowTs }),
      },
      { merge: true }
    );

    return true;
  });
}

/**
 * Transactionally resolves an active alert lock and auto-resolves its linked incident if still open.
 */
export async function resolveAlertLock(
  db: Firestore,
  dedupKey: string,
  actorUid: string,
  resolutionReason: string
): Promise<boolean> {
  const lockRef = db.collection("activeAlertLocks").doc(dedupKey);
  return db.runTransaction(async (tx) => {
    const lockSnap = await tx.get(lockRef);
    if (!lockSnap.exists) return false;
    const data = lockSnap.data()!;
    if (data.status !== "active") return false;

    const incidentId =
      typeof data.incidentId === "string" && data.incidentId ? data.incidentId : null;
    const incRef = incidentId ? db.collection("incidents").doc(incidentId) : null;
    const incSnap = incRef ? await tx.get(incRef) : null;

    const nowTs = Timestamp.now();
    tx.update(lockRef, {
      status: "resolved",
      resolvedAt: nowTs,
      resolvedBy: actorUid,
      resolutionReason,
      updatedAt: nowTs,
    });

    if (incRef && incSnap?.exists && incSnap.data()?.status !== "resolved") {
      tx.update(incRef, {
        status: "resolved",
        resolvedAt: nowTs,
        resolvedBy: actorUid,
        resolutionReason,
        updatedAt: nowTs,
      });
    }

    return true;
  });
}

/**
 * Best-effort event-driven auto-resolution hook for order transitions (assigned, delivered, handoff confirmed).
 */
export async function resolveOrderAlertLocksBestEffort(
  db: Firestore,
  orderId: string,
  actorUid: string,
  prefixes: Array<"ready_unclaimed" | "rider_offline" | "handoff_stuck">,
  reason: string
): Promise<void> {
  await Promise.all(
    prefixes.map((prefix) =>
      resolveAlertLock(db, `${prefix}:${orderId}`, actorUid, reason).catch(() => false)
    )
  );
}

/**
 * Best-effort event-driven auto-resolution hook when an offline rider returns ONLINE or recovers heartbeat.
 */
export async function resolveRiderOfflineAlertsBestEffort(
  db: Firestore,
  orderIds: string[],
  actorUid: string,
  reason: string
): Promise<void> {
  if (orderIds.length === 0) return;
  await Promise.all(
    orderIds.map((orderId) =>
      resolveAlertLock(db, `rider_offline:${orderId}`, actorUid, reason).catch(() => false)
    )
  );
}

/**
 * Evaluates oldest-first (limit 50 evaluated, 51 fetched) dispatch bottlenecks transactionally
 * with activeAlertLocks dedup. Escalates CRITICAL only when more than 50 records exist.
 */
export async function evaluateDispatchBottlenecks(
  db: Firestore,
  nowMs: number = Date.now()
): Promise<AlertEvaluationSummary> {
  const [presenceConfig, priorityWeights, readySnap, transitSnap] = await Promise.all([
    loadGlobalDispatchConfig(db),
    loadGlobalPriorityWeights(db),
    db
      .collection("orders")
      .where("status", "==", "ready")
      .orderBy("createdAt", "asc")
      .limit(BACKLOG_FETCH_LIMIT)
      .get(),
    db
      .collection("orders")
      .where("status", "==", "out_for_delivery")
      .orderBy("createdAt", "asc")
      .limit(BACKLOG_FETCH_LIMIT)
      .get(),
  ]);

  let alertsTriggered = 0;
  let locksResolved = 0;

  const readyTruncated = readySnap.docs.length > BACKLOG_EVAL_LIMIT;
  const transitTruncated = transitSnap.docs.length > BACKLOG_EVAL_LIMIT;
  const backlogTruncated = readyTruncated || transitTruncated;
  const readyDocs = readySnap.docs.slice(0, BACKLOG_EVAL_LIMIT);
  const transitDocs = transitSnap.docs.slice(0, BACKLOG_EVAL_LIMIT);

  if (readyTruncated) {
    const fired = await upsertAlertLockAndIncidentTx(db, {
      dedupKey: "platform:backlog_truncated:ready",
      failureId: "DISPATCH_BACKLOG_TRUNCATED",
      severity: "CRITICAL",
      merchantId: null,
      orderId: null,
      description: `Unassigned ready order backlog exceeded evaluation cap (>${BACKLOG_EVAL_LIMIT} orders oldest-first).`,
      nowMs,
    });
    if (fired) alertsTriggered += 1;
  } else {
    if (
      await resolveAlertLock(
        db,
        "platform:backlog_truncated:ready",
        "system:cron",
        "Ready backlog dropped within evaluation limit"
      )
    ) {
      locksResolved += 1;
    }
  }

  if (transitTruncated) {
    const fired = await upsertAlertLockAndIncidentTx(db, {
      dedupKey: "platform:backlog_truncated:out_for_delivery",
      failureId: "DISPATCH_BACKLOG_TRUNCATED",
      severity: "CRITICAL",
      merchantId: null,
      orderId: null,
      description: `Active out_for_delivery backlog exceeded evaluation cap (>${BACKLOG_EVAL_LIMIT} orders oldest-first).`,
      nowMs,
    });
    if (fired) alertsTriggered += 1;
  } else {
    if (
      await resolveAlertLock(
        db,
        "platform:backlog_truncated:out_for_delivery",
        "system:cron",
        "In-transit backlog dropped within evaluation limit"
      )
    ) {
      locksResolved += 1;
    }
  }

  // Evaluate only the first 50 ready orders waiting unassigned
  for (const docSnap of readyDocs) {
    const data = docSnap.data();
    const merchantId = typeof data.merchantId === "string" ? data.merchantId : null;
    if (data.riderId) continue;

    const readyMs = timestampToMillis(data.readyAt) ?? timestampToMillis(data.createdAt);
    if (readyMs === null) continue;

    const waitMin = Math.max(0, Math.floor((nowMs - readyMs) / 60_000));
    if (waitMin >= priorityWeights.readyWaitWarnMin) {
      const severity: AlertSeverity =
        waitMin >= priorityWeights.readyWaitCritMin ? "CRITICAL" : "WARN";
      const fired = await upsertAlertLockAndIncidentTx(db, {
        dedupKey: `ready_unclaimed:${docSnap.id}`,
        failureId: "READY_ORDER_UNCLAIMED_BOTTLENECK",
        severity,
        merchantId,
        orderId: docSnap.id,
        description: `Order #${docSnap.id.slice(-6).toUpperCase()} has waited ${waitMin}m ready without rider assignment.`,
        nowMs,
      });
      if (fired) alertsTriggered += 1;
    }
  }

  // Evaluate only the first 50 active out_for_delivery orders for stuck handoffs or offline/stale riders
  const uniqueRiderUids = Array.from(
    new Set(
      transitDocs
        .map((d) => d.data().riderId)
        .filter((uid): uid is string => typeof uid === "string" && uid.length > 0)
    )
  );
  const riderStateEntries = await Promise.all(
    uniqueRiderUids.map(async (uid) => {
      const snap = await db.collection("riderStates").doc(uid).get();
      return [uid, snap.exists ? (snap.data() as Record<string, unknown>) : null] as const;
    })
  );
  const riderStateMap = new Map(riderStateEntries);

  for (const docSnap of transitDocs) {
    const data = docSnap.data();
    const merchantId = typeof data.merchantId === "string" ? data.merchantId : null;
    const riderId = typeof data.riderId === "string" ? data.riderId : null;

    // 1) Stuck pending handoff check
    const handoff =
      data.handoff && typeof data.handoff === "object"
        ? (data.handoff as Record<string, unknown>)
        : null;
    if (handoff?.status === "PENDING") {
      const initiatedMs = timestampToMillis(handoff.initiatedAt);
      const expiresMs = timestampToMillis(handoff.expiresAt);
      const isExpired = expiresMs !== null && nowMs > expiresMs;
      const stuckMin =
        initiatedMs !== null ? Math.max(0, Math.floor((nowMs - initiatedMs) / 60_000)) : 0;

      if (isExpired || stuckMin >= HANDOFF_STUCK_MIN) {
        const fired = await upsertAlertLockAndIncidentTx(db, {
          dedupKey: `handoff_stuck:${docSnap.id}`,
          failureId: "HANDOFF_STUCK_PENDING",
          severity: isExpired ? "CRITICAL" : "WARN",
          merchantId,
          orderId: docSnap.id,
          riderId,
          description: `Physical handoff for #${docSnap.id.slice(-6).toUpperCase()} has been pending ${stuckMin}m${isExpired ? " (EXPIRED)" : ""}.`,
          nowMs,
        });
        if (fired) alertsTriggered += 1;
      }
    } else {
      if (
        await resolveAlertLock(
          db,
          `handoff_stuck:${docSnap.id}`,
          "system:cron",
          "Handoff no longer pending"
        )
      ) {
        locksResolved += 1;
      }
    }

    // 2) Rider offline/stale while holding active order check
    if (riderId) {
      const rData = riderStateMap.get(riderId);
      const presence = computeRiderPresenceState({
        availabilityStatus: normalizeAvailabilityStatus(rData?.availabilityStatus),
        lastHeartbeatAtMs: timestampToMillis(rData?.lastHeartbeatAt),
        nowMs,
        hasActiveDeliveries: true,
        isReconnecting: false,
        config: presenceConfig,
      });

      if (presence === "OFFLINE_WITH_ACTIVE_ORDERS" || presence === "OFFLINE") {
        const fired = await upsertAlertLockAndIncidentTx(db, {
          dedupKey: `rider_offline:${docSnap.id}`,
          failureId: "RIDER_OFFLINE_WITH_ACTIVE_ORDER",
          severity: "CRITICAL",
          merchantId,
          orderId: docSnap.id,
          riderId,
          description: `Rider ${riderId} is OFFLINE while holding active order #${docSnap.id.slice(-6).toUpperCase()}.`,
          nowMs,
        });
        if (fired) alertsTriggered += 1;
      } else if (presence === "ONLINE") {
        if (
          await resolveAlertLock(
            db,
            `rider_offline:${docSnap.id}`,
            "system:cron",
            "Assigned rider returned ONLINE"
          )
        ) {
          locksResolved += 1;
        }
      }
    }
  }

  return {
    evaluatedReadyCount: readyDocs.length,
    evaluatedTransitCount: transitDocs.length,
    readyTruncated,
    transitTruncated,
    backlogTruncated,
    alertsTriggered,
    locksResolved,
  };
}
