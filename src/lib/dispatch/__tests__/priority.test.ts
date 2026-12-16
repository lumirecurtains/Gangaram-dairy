import { describe, it, expect } from "vitest";
import {
  DEFAULT_PRIORITY_WEIGHTS,
  compareDispatchPriority,
  compareRiderDeliverySequence,
  computeDispatchPriorityScore,
  computeOrderWaitMetrics,
  resolvePriorityWeights,
} from "../priority";

describe("Batch 4 Smart Priority & Deliver First Comparator", () => {
  it("resolves default priorityWeights and falls back safely on invalid/negative overrides", () => {
    expect(resolvePriorityWeights(null)).toEqual(DEFAULT_PRIORITY_WEIGHTS);
    expect(
      resolvePriorityWeights({
        NORMAL: -5,
        HIGH: Number.NaN,
        URGENT: 120,
        readyWaitWarnMin: 10,
        readyWaitCritMin: 4, // invalid: less than warnMin
        maxWaitCapMin: -1,
      })
    ).toEqual({
      ...DEFAULT_PRIORITY_WEIGHTS,
      URGENT: 120,
      readyWaitWarnMin: 10,
      readyWaitCritMin: 15,
    });
  });

  it("uses acceptedAt first, falls back to paidAt, returns 0 when both missing, and never uses createdAt", () => {
    const nowMs = 1_700_000_000_000;
    const min = 60_000;

    // 1) acceptedAt present -> 25 min prep elapsed => 25 - 15 = 10 min prepDelay
    const mAccepted = computeOrderWaitMetrics(
      {
        id: "o1",
        createdAt: nowMs - 120 * min,
        paidAt: nowMs - 60 * min,
        acceptedAt: nowMs - 25 * min,
        readyAt: nowMs - 2 * min,
      },
      nowMs
    );
    // prepElapsed = (readyAt - acceptedAt) = 23m => prepDelay = 23 - 15 = 8m
    expect(mAccepted.prepElapsedMin).toBe(23);
    expect(mAccepted.prepDelayMin).toBe(8);
    expect(mAccepted.readyWaitMin).toBe(2);

    // 2) acceptedAt missing, paidAt present -> uses paidAt fallback
    const mPaid = computeOrderWaitMetrics(
      {
        id: "o2",
        createdAt: nowMs - 120 * min,
        paidAt: nowMs - 20 * min,
        readyAt: nowMs,
      },
      nowMs
    );
    expect(mPaid.prepElapsedMin).toBe(20);
    expect(mPaid.prepDelayMin).toBe(5);

    // 3) Both acceptedAt and paidAt missing -> prepDelay MUST be 0 even if createdAt is 3 hours old
    const mLegacy = computeOrderWaitMetrics(
      {
        id: "o3",
        createdAt: nowMs - 180 * min,
        readyAt: nowMs - 5 * min,
      },
      nowMs
    );
    expect(mLegacy.prepElapsedMin).toBe(0);
    expect(mLegacy.prepDelayMin).toBe(0);
    expect(mLegacy.readyWaitMin).toBe(5);
  });

  it("caps wait scores at maxWaitCapMin and breaks ties deterministically by readyAt -> createdAt -> orderId", () => {
    const nowMs = 1_700_000_000_000;
    const min = 60_000;

    const scoreLongWait = computeDispatchPriorityScore(
      {
        id: "o-cap",
        priorityTier: "NORMAL",
        readyAt: nowMs - 90 * min, // capped at 25 * 3 = 75
        acceptedAt: nowMs - 190 * min, // capped at 25 * 1 = 25
      },
      nowMs
    );
    expect(scoreLongWait.readyScore).toBe(75);
    expect(scoreLongWait.prepScore).toBe(25);
    expect(scoreLongWait.totalScore).toBe(100);

    // Deterministic tie-breaking on equal score
    const items = [
      { id: "ord-b", priorityTier: "HIGH", readyAt: nowMs - 5 * min, createdAt: nowMs - 10 * min },
      { id: "ord-a", priorityTier: "HIGH", readyAt: nowMs - 5 * min, createdAt: nowMs - 10 * min },
      { id: "ord-early-created", priorityTier: "HIGH", readyAt: nowMs - 5 * min, createdAt: nowMs - 20 * min },
      { id: "ord-early-ready", priorityTier: "HIGH", readyAt: nowMs - 6 * min, createdAt: nowMs - 8 * min },
    ];
    const sorted = [...items].sort((a, b) => compareDispatchPriority(a, b, DEFAULT_PRIORITY_WEIGHTS, nowMs));
    // ord-early-ready has higher readyWait (6m vs 5m) -> first; remaining 3 tie on score & readyAt
    expect(sorted.map((x) => x.id)).toEqual([
      "ord-early-ready",
      "ord-early-created",
      "ord-a",
      "ord-b",
    ]);
  });

  it("separates rider delivery sequence from dispatch urgency: deliverFirstOrderId strictly pins first", () => {
    const nowMs = 1_700_000_000_000;
    const min = 60_000;

    const orders = [
      {
        id: "ord-done",
        status: "delivered",
        priorityTier: "URGENT",
        deliveredAt: nowMs - 1 * min,
        createdAt: nowMs - 30 * min,
      },
      {
        id: "ord-urgent",
        status: "out_for_delivery",
        priorityTier: "URGENT",
        readyAt: nowMs - 20 * min,
        createdAt: nowMs - 40 * min,
      },
      {
        id: "ord-deliver-first",
        status: "out_for_delivery",
        priorityTier: "NORMAL",
        readyAt: nowMs - 1 * min,
        createdAt: nowMs - 5 * min,
      },
    ];

    const sorted = [...orders].sort((a, b) =>
      compareRiderDeliverySequence(a, b, "ord-deliver-first", DEFAULT_PRIORITY_WEIGHTS, nowMs)
    );
    expect(sorted.map((o) => o.id)).toEqual([
      "ord-deliver-first",
      "ord-urgent",
      "ord-done",
    ]);
  });
});
