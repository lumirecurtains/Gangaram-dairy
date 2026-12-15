import { describe, it, expect, vi } from "vitest";
import { ClaimOrderApiError, claimOrderViaApi } from "../driver";

describe("driver server claim API helper (Batch 2)", () => {
  it("posts ACCEPT_JOB with Authorization and Idempotency-Key headers", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: "updated",
        orderId: "order-1",
        riderId: "rider-1",
        currentStatus: "out_for_delivery",
        activeOrderCount: 1,
        effectiveMaxActiveOrders: 3,
      }),
    }));

    const result = await claimOrderViaApi({
      orderId: "order-1",
      idToken: "token-123",
      idempotencyKey: "idem-key-12345678",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({
      status: "updated",
      orderId: "order-1",
      riderId: "rider-1",
      currentStatus: "out_for_delivery",
      activeOrderCount: 1,
      effectiveMaxActiveOrders: 3,
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/orders/order-1/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-123",
        "Idempotency-Key": "idem-key-12345678",
      },
      body: JSON.stringify({ action: "ACCEPT_JOB" }),
    });
  });

  it("throws ClaimOrderApiError with status and code on 409 capacity or claim failure", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        error: "Maximum active delivery capacity reached (3/3).",
        code: "CAPACITY_REACHED",
      }),
    }));

    await expect(
      claimOrderViaApi({
        orderId: "order-4",
        idToken: "token-123",
        idempotencyKey: "idem-key-99999999",
        fetchImpl: fetchMock as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      name: "ClaimOrderApiError",
      httpStatus: 409,
      code: "CAPACITY_REACHED",
    });
  });
});
