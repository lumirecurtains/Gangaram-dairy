import { describe, it, expect, vi, beforeEach } from "vitest";

const mockTxUpdate = vi.fn();
let mockOrderData: Record<string, unknown> | undefined;

vi.mock("@/lib/firebase", () => ({
  getFirebaseFirestore: () => ({ __db: true }),
}));

vi.mock("firebase/firestore", () => ({
  collection: () => ({}),
  query: () => ({}),
  where: () => ({}),
  onSnapshot: vi.fn(),
  Timestamp: { fromMillis: (ms: number) => ({ ms }) },
  serverTimestamp: () => "__CLIENT_SERVER_TIMESTAMP__",
  doc: (_db: unknown, col: string, id: string) => ({ col, id }),
  runTransaction: async (_db: unknown, cb: (tx: unknown) => Promise<void>) => {
    const tx = {
      get: async () => ({
        exists: () => Boolean(mockOrderData),
        data: () => mockOrderData,
      }),
      update: (ref: { col: string; id: string }, payload: Record<string, unknown>) => {
        mockTxUpdate(ref, payload);
      },
    };
    return cb(tx);
  },
}));

import { acceptJobTransaction } from "../driver";

describe("existing driver self-claim transaction compatibility (Batch 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOrderData = undefined;
  });

  it("claims an unclaimed ready order without depending on riderStates", async () => {
    mockOrderData = {
      status: "ready",
      riderId: null,
      merchantId: "demo-merchant-1",
    };

    await acceptJobTransaction("order-1", "rider-1");

    expect(mockTxUpdate).toHaveBeenCalledTimes(1);
    expect(mockTxUpdate).toHaveBeenCalledWith(
      { col: "orders", id: "order-1" },
      {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: "__CLIENT_SERVER_TIMESTAMP__",
        updatedBy: "rider-1",
      }
    );
  });

  it("rejects already-claimed orders unchanged", async () => {
    mockOrderData = {
      status: "ready",
      riderId: "rider-other",
      merchantId: "demo-merchant-1",
    };

    await expect(acceptJobTransaction("order-1", "rider-1")).rejects.toThrow(
      "This order is no longer available."
    );
    expect(mockTxUpdate).not.toHaveBeenCalled();
  });
});
