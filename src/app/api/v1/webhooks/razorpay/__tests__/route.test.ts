import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as crypto from "crypto";
import { NextRequest } from "next/server";

const {
  INCREMENT_SYMBOL,
  DELETE_SYMBOL,
  SERVER_TS_SYMBOL,
  MockTimestamp,
  notifyMerchantMock,
} = vi.hoisted(() => {
  const incSym = Symbol("FieldValue.increment");
  const delSym = Symbol("FieldValue.delete");
  const srvSym = Symbol("FieldValue.serverTimestamp");
  class HoistedTimestamp {
    private ms: number;
    constructor(ms: number) {
      this.ms = ms;
    }
    toMillis() {
      return this.ms;
    }
    static now() {
      return new HoistedTimestamp(Date.now());
    }
    static fromMillis(ms: number) {
      return new HoistedTimestamp(ms);
    }
  }
  return {
    INCREMENT_SYMBOL: incSym,
    DELETE_SYMBOL: delSym,
    SERVER_TS_SYMBOL: srvSym,
    MockTimestamp: HoistedTimestamp,
    notifyMerchantMock: vi.fn(),
  };
});

const WEBHOOK_SECRET = "test_webhook_secret_key_123";

type DocData = Record<string, unknown>;

interface FaultHooks {
  failMainTransaction?: boolean;
  failEffectCollection?: string;
  mismatchWinningPaymentId?: string;
}

function applyFieldMutation(target: DocData, updates: DocData): DocData {
  const clone: DocData = structuredCloneCompat(target);
  for (const [key, value] of Object.entries(updates)) {
    const parts = key.split(".");
    let cursor: DocData = clone;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!cursor[part] || typeof cursor[part] !== "object") {
        cursor[part] = {};
      }
      cursor = cursor[part] as DocData;
    }
    const leaf = parts[parts.length - 1];
    if (value && typeof value === "object" && (value as { [DELETE_SYMBOL]?: boolean })[DELETE_SYMBOL]) {
      delete cursor[leaf];
    } else if (value && typeof value === "object" && INCREMENT_SYMBOL in value) {
      const delta = (value as { [INCREMENT_SYMBOL]: number })[INCREMENT_SYMBOL];
      const existing = typeof cursor[leaf] === "number" ? (cursor[leaf] as number) : 0;
      cursor[leaf] = existing + delta;
    } else {
      cursor[leaf] = structuredCloneCompat(value);
    }
  }
  return clone;
}

function structuredCloneCompat<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof MockTimestamp) return new MockTimestamp(value.toMillis()) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => structuredCloneCompat(item)) as unknown as T;
  if (INCREMENT_SYMBOL in value || DELETE_SYMBOL in value || SERVER_TS_SYMBOL in value) return value;
  const out: DocData = {};
  for (const [k, v] of Object.entries(value as DocData)) {
    out[k] = structuredCloneCompat(v);
  }
  return out as T;
}

class InMemoryFirestore {
  docs = new Map<string, DocData>();
  hooks: FaultHooks = {};
  autoIdCounter = 0;

  seed(path: string, data: DocData) {
    this.docs.set(path, structuredCloneCompat(data));
  }

  getDocData(path: string): DocData | undefined {
    const d = this.docs.get(path);
    return d ? structuredCloneCompat(d) : undefined;
  }

  collection(name: string) {
    return new CollectionRef(this, name);
  }

  async runTransaction<T>(fn: (tx: TransactionMock) => Promise<T>): Promise<T> {
    if (this.hooks.failMainTransaction) {
      throw new Error("Simulated Firestore transaction failure");
    }
    const staging = new Map<string, DocData>();
    for (const [k, v] of this.docs.entries()) {
      staging.set(k, structuredCloneCompat(v));
    }
    const tx = new TransactionMock(this, staging);
    const result = await fn(tx);
    this.docs = staging;
    return result;
  }
}

class DocRef {
  constructor(
    public db: InMemoryFirestore,
    public path: string,
    public id: string
  ) {}

  collection(subName: string) {
    return new CollectionRef(this.db, `${this.path}/${subName}`);
  }

  async get() {
    const data = this.db.docs.get(this.path);
    return new DocSnapshot(this, data);
  }

  async update(updates: DocData) {
    const current = this.db.docs.get(this.path);
    if (current) {
      this.db.docs.set(this.path, applyFieldMutation(current, updates));
    }
  }
}

class DocSnapshot {
  constructor(
    public ref: DocRef,
    private _data: DocData | undefined
  ) {}

  get id() {
    return this.ref.id;
  }
  get exists() {
    return this._data !== undefined;
  }
  data() {
    return this._data ? structuredCloneCompat(this._data) : undefined;
  }
}

class CollectionRef {
  constructor(
    private db: InMemoryFirestore,
    private basePath: string
  ) {}

  doc(id?: string) {
    const docId = id ?? `auto_${++this.db.autoIdCounter}`;
    return new DocRef(this.db, `${this.basePath}/${docId}`, docId);
  }

  where(field: string, op: string, value: unknown) {
    return new QueryRef(this.db, this.basePath, [{ field, op, value }], undefined);
  }
}

class QueryRef {
  constructor(
    private db: InMemoryFirestore,
    private basePath: string,
    private filters: Array<{ field: string; op: string; value: unknown }>,
    private maxLimit?: number
  ) {}

  limit(n: number) {
    return new QueryRef(this.db, this.basePath, this.filters, n);
  }

  async get() {
    const prefix = `${this.basePath}/`;
    const matched: DocSnapshot[] = [];
    for (const [path, data] of this.db.docs.entries()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest.includes("/")) continue;
      const matchesAll = this.filters.every((f) => f.op === "==" && data[f.field] === f.value);
      if (matchesAll) {
        const ref = new DocRef(this.db, path, rest);
        let snapData = structuredCloneCompat(data);
        if (this.db.hooks.mismatchWinningPaymentId && path.startsWith("orders/") && snapData.status === "paid") {
          snapData = { ...snapData, paymentId: this.db.hooks.mismatchWinningPaymentId };
        }
        matched.push(new DocSnapshot(ref, snapData));
        if (this.maxLimit && matched.length >= this.maxLimit) break;
      }
    }
    return {
      empty: matched.length === 0,
      size: matched.length,
      docs: matched,
    };
  }
}

class TransactionMock {
  constructor(
    private db: InMemoryFirestore,
    private staging: Map<string, DocData>
  ) {}

  async get(target: DocRef | QueryRef): Promise<unknown> {
    if (target instanceof DocRef) {
      if (this.db.hooks.failEffectCollection && target.path.startsWith(this.db.hooks.failEffectCollection)) {
        throw new Error(`Simulated failure reading ${target.path}`);
      }
      const data = this.staging.get(target.path);
      return new DocSnapshot(target, data);
    }
    const prefix = (target as unknown as { basePath: string }).basePath + "/";
    const filters = (target as unknown as { filters: Array<{ field: string; op: string; value: unknown }> }).filters;
    const maxLimit = (target as unknown as { maxLimit?: number }).maxLimit;
    const matched: DocSnapshot[] = [];
    for (const [path, data] of this.staging.entries()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest.includes("/")) continue;
      if (filters.every((f) => f.op === "==" && data[f.field] === f.value)) {
        matched.push(new DocSnapshot(new DocRef(this.db, path, rest), data));
        if (maxLimit && matched.length >= maxLimit) break;
      }
    }
    return {
      empty: matched.length === 0,
      size: matched.length,
      docs: matched,
    };
  }

  update(ref: DocRef, updates: DocData) {
    const current = this.staging.get(ref.path);
    if (!current) throw new Error(`Missing document on update: ${ref.path}`);
    this.staging.set(ref.path, applyFieldMutation(current, updates));
  }

  set(ref: DocRef, data: DocData, options?: { merge?: boolean }) {
    if (options?.merge) {
      const current = this.staging.get(ref.path) ?? {};
      this.staging.set(ref.path, applyFieldMutation(current, data));
    } else {
      this.staging.set(ref.path, applyFieldMutation({}, data));
    }
  }

  create(ref: DocRef, data: DocData) {
    if (this.staging.has(ref.path)) {
      throw new Error(`Document already exists: ${ref.path}`);
    }
    this.staging.set(ref.path, applyFieldMutation({}, data));
  }
}

let mockDb: InMemoryFirestore;

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", () => ({
  getFirestore: () => mockDb,
  Timestamp: MockTimestamp,
  FieldValue: {
    increment: (n: number) => ({ [INCREMENT_SYMBOL]: n }),
    delete: () => ({ [DELETE_SYMBOL]: true }),
    serverTimestamp: () => ({ [SERVER_TS_SYMBOL]: true }),
  },
}));

vi.mock("@/lib/notify/merchantNotifier", () => ({
  notifyMerchantOnOrderPaid: (...args: unknown[]) => notifyMerchantMock(...args),
}));

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: vi.fn(async () => undefined),
  createNotificationOrThrow: vi.fn(async () => undefined),
}));

import { POST } from "../route";

function signPayload(body: string, secret = WEBHOOK_SECRET) {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

function makeWebhookRequest(
  payload: Record<string, unknown>,
  options: { signature?: string | null; rawBody?: string } = {}
) {
  const body = options.rawBody ?? JSON.stringify(payload);
  const headers = new Headers({ "Content-Type": "application/json" });
  if (options.signature !== null) {
    headers.set("x-razorpay-signature", options.signature ?? signPayload(body));
  }
  return new NextRequest("https://preview.example.com/api/v1/webhooks/razorpay", {
    method: "POST",
    headers,
    body,
  });
}

function buildCapturedPayload(overrides: Record<string, unknown> = {}) {
  return {
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_test_001",
          order_id: "order_rp_001",
          amount: 7000,
          currency: "INR",
          status: "captured",
          created_at: 1797191487,
          ...overrides,
        },
      },
    },
  };
}

function seedPendingOrder(overrides: DocData = {}) {
  mockDb.seed("orders/order_1", {
    merchantId: "demo-merchant-1",
    userId: "user_1",
    status: "pending_payment",
    paymentId: null,
    razorpayOrderId: "order_rp_001",
    subTotal: 40,
    deliveryFee: 30,
    hotelShare: 28,
    riderShare: 30,
    grandTotal: 70,
    items: [{ ourPrice: 40, aggregatorPrice: 60, qty: 1 }],
    ...overrides,
  });
}

describe("POST /api/v1/webhooks/razorpay — payment.captured regression suite", () => {
  const originalWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  beforeEach(() => {
    process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    mockDb = new InMemoryFirestore();
    notifyMerchantMock.mockReset();
    notifyMerchantMock.mockResolvedValue({ success: true, attempts: 1 });
  });

  afterEach(() => {
    if (originalWebhookSecret === undefined) {
      delete process.env.RAZORPAY_WEBHOOK_SECRET;
    } else {
      process.env.RAZORPAY_WEBHOOK_SECRET = originalWebhookSecret;
    }
  });

  it("returns HTTP 200, transitions order to paid with paymentId, and completes all fulfillment effects", async () => {
    seedPendingOrder();

    const res = await POST(makeWebhookRequest(buildCapturedPayload()));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("ok");
    expect(json.sideEffects).toEqual([
      { name: "notification", status: "completed" },
      { name: "coupon", status: "completed" },
      { name: "analytics", status: "completed" },
      { name: "loyalty", status: "completed" },
      { name: "merchantNotification", status: "sent" },
    ]);

    const order = mockDb.getDocData("orders/order_1")!;
    expect(order.status).toBe("paid");
    expect(order.paymentId).toBe("pay_test_001");
    expect(order.fulfillmentEffects).toMatchObject({
      paymentId: "pay_test_001",
      notification: "completed",
      coupon: "not_required",
      analytics: "completed",
      loyalty: "completed",
      merchantNotification: "sent",
    });

    // Verify actual side-effect records in Firestore
    const notif = mockDb.getDocData("notifications/user_1/items/payment_order_1_pay_test_001");
    expect(notif).toMatchObject({ type: "payment.success", title: "Payment Successful" });

    const day = new Date(1797191487 * 1000).toISOString().slice(0, 10);
    expect(mockDb.getDocData(`merchantDailyStats/demo-merchant-1_${day}`)).toMatchObject({
      orderCount: 1,
      grossRevenue: 70,
      hotelShareTotal: 28,
      riderShareTotal: 30,
    });
    expect(mockDb.getDocData(`platformMetrics/${day}`)).toMatchObject({
      totalOrders: 1,
      totalGMV: 70,
      aggregatorSavingsTotal: 20,
    });
    expect(mockDb.getDocData("loyaltyAccounts/user_1")).toMatchObject({
      pointsBalance: 70,
      lifetimePoints: 70,
    });
    expect(notifyMerchantMock).toHaveBeenCalledTimes(1);
    expect(notifyMerchantMock).toHaveBeenCalledWith("order_1", "demo-merchant-1");

    const auditLogs = [...mockDb.docs.entries()].filter(([k]) => k.startsWith("auditLogs/"));
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0][1]).toMatchObject({
      actorUid: "razorpay-webhook",
      action: "payment.captured",
      targetPath: "orders/order_1",
      afterState: { status: "paid", paymentId: "pay_test_001" },
    });
  });

  it("handles duplicate webhook delivery idempotently with HTTP 200 and no duplicate effects", async () => {
    seedPendingOrder();
    const payload = buildCapturedPayload();

    const firstRes = await POST(makeWebhookRequest(payload));
    expect(firstRes.status).toBe(200);

    const secondRes = await POST(makeWebhookRequest(payload));
    const secondJson = await secondRes.json();

    expect(secondRes.status).toBe(200);
    expect(secondJson.status).toBe("ok");
    expect(notifyMerchantMock).toHaveBeenCalledTimes(1);

    const day = new Date(1797191487 * 1000).toISOString().slice(0, 10);
    expect(mockDb.getDocData(`merchantDailyStats/demo-merchant-1_${day}`)?.orderCount).toBe(1);
    expect(mockDb.getDocData(`platformMetrics/${day}`)?.totalOrders).toBe(1);
    expect(mockDb.getDocData("loyaltyAccounts/user_1")?.pointsBalance).toBe(70);

    const auditLogs = [...mockDb.docs.entries()].filter(([k]) => k.startsWith("auditLogs/"));
    expect(auditLogs).toHaveLength(1);
  });

  it("rejects duplicate/conflicting payment ID after payment_failed with HTTP 409", async () => {
    seedPendingOrder({
      status: "payment_failed",
      paymentFailure: {
        paymentId: "pay_test_001",
        providerCreatedAt: 1797191487,
      },
    });

    const res = await POST(makeWebhookRequest(buildCapturedPayload()));
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error).toContain("ambiguous");
    expect(mockDb.getDocData("orders/order_1")?.status).toBe("payment_failed");
  });

  it("ignores mismatched winning paymentId on duplicate check without running fulfillment effects", async () => {
    seedPendingOrder({
      status: "paid",
      paymentId: "pay_other_winning",
      fulfillmentEffects: {
        paymentId: "pay_other_winning",
        notification: "completed",
        coupon: "not_required",
        analytics: "completed",
        loyalty: "completed",
        merchantNotification: "sent",
      },
    });
    mockDb.hooks.mismatchWinningPaymentId = "pay_other_winning";

    const res = await POST(makeWebhookRequest(buildCapturedPayload({ id: "pay_test_001" })));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.status).toBe("already_processed");
    expect(notifyMerchantMock).not.toHaveBeenCalled();
  });

  it("rejects invalid and missing Razorpay webhook signatures with HTTP 401", async () => {
    seedPendingOrder();
    const payload = buildCapturedPayload();

    const invalidSigRes = await POST(makeWebhookRequest(payload, { signature: "bad_signature" }));
    expect(invalidSigRes.status).toBe(401);

    const missingSigRes = await POST(makeWebhookRequest(payload, { signature: null }));
    expect(missingSigRes.status).toBe(401);

    expect(mockDb.getDocData("orders/order_1")?.status).toBe("pending_payment");
    expect(notifyMerchantMock).not.toHaveBeenCalled();
  });

  it("returns HTTP 500 when the Firestore payment transaction fails", async () => {
    seedPendingOrder();
    mockDb.hooks.failMainTransaction = true;

    const res = await POST(makeWebhookRequest(buildCapturedPayload()));
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.error).toBe("Transaction failed");
    expect(mockDb.getDocData("orders/order_1")?.status).toBe("pending_payment");
  });

  it("returns HTTP 500 fulfillment_pending on individual effect failure and completes only remaining effects on retry", async () => {
    seedPendingOrder();
    mockDb.hooks.failEffectCollection = "loyaltyAccounts/";
    notifyMerchantMock
      .mockRejectedValueOnce(new Error("WhatsApp gateway timeout"))
      .mockResolvedValueOnce({ success: true, attempts: 1 });

    const firstRes = await POST(makeWebhookRequest(buildCapturedPayload()));
    const firstJson = await firstRes.json();

    expect(firstRes.status).toBe(500);
    expect(firstJson.status).toBe("fulfillment_pending");

    const orderAfterPartial = mockDb.getDocData("orders/order_1")!;
    expect(orderAfterPartial.status).toBe("paid");
    expect(orderAfterPartial.paymentId).toBe("pay_test_001");
    expect(orderAfterPartial.fulfillmentEffects).toMatchObject({
      notification: "completed",
      coupon: "not_required",
      analytics: "completed",
      loyalty: "pending",
      merchantNotification: "pending",
    });

    // Clear fault and retry webhook delivery
    mockDb.hooks.failEffectCollection = undefined;

    const retryRes = await POST(makeWebhookRequest(buildCapturedPayload()));
    const retryJson = await retryRes.json();

    expect(retryRes.status).toBe(200);
    expect(retryJson.status).toBe("ok");

    const orderFinal = mockDb.getDocData("orders/order_1")!;
    expect(orderFinal.fulfillmentEffects).toMatchObject({
      notification: "completed",
      coupon: "not_required",
      analytics: "completed",
      loyalty: "completed",
      merchantNotification: "sent",
    });

    // Analytics must NOT double-increment on retry
    const day = new Date(1797191487 * 1000).toISOString().slice(0, 10);
    expect(mockDb.getDocData(`merchantDailyStats/demo-merchant-1_${day}`)?.orderCount).toBe(1);
    expect(mockDb.getDocData(`platformMetrics/${day}`)?.totalOrders).toBe(1);
    expect(mockDb.getDocData("loyaltyAccounts/user_1")?.pointsBalance).toBe(70);
    expect(notifyMerchantMock).toHaveBeenCalledTimes(2); // 1 failed + 1 retry
  });

  it("returns HTTP 400 on payment amount mismatch without marking order paid", async () => {
    seedPendingOrder();

    const res = await POST(makeWebhookRequest(buildCapturedPayload({ amount: 5000 })));
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toBe("Amount mismatch");
    expect(mockDb.getDocData("orders/order_1")?.status).toBe("pending_payment");
  });

  describe("F-003 Hardening — RT-NEW-01, RT-NEW-02 & RT-NEW-03", () => {
    it("RT-NEW-02: fails closed with HTTP 500 across development/test/production when RAZORPAY_WEBHOOK_SECRET is missing or blank (0 Firestore ops)", async () => {
      seedPendingOrder();
      const txSpy = vi.spyOn(mockDb, "runTransaction");

      for (const secretVal of [undefined, "", "   "]) {
        if (secretVal === undefined) {
          delete process.env.RAZORPAY_WEBHOOK_SECRET;
        } else {
          process.env.RAZORPAY_WEBHOOK_SECRET = secretVal;
        }
        const res = await POST(makeWebhookRequest(buildCapturedPayload(), { signature: null }));
        expect(res.status).toBe(500);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(await res.json()).toEqual({ error: "Webhook secret not configured" });
      }

      expect(txSpy).not.toHaveBeenCalled();
      expect(mockDb.getDocData("orders/order_1")?.status).toBe("pending_payment");
    });

    it("RT-NEW-01: late payment.captured on cancelled order never resurrects status, records evidence + CRITICAL incident, handles mismatch & duplicates, and allows subsequent refund.processed", async () => {
      seedPendingOrder({ status: "cancelled" });

      // 1. Mismatch on late capture -> 400 + CRITICAL incident
      const mismatchRes = await POST(
        makeWebhookRequest(buildCapturedPayload({ id: "pay_late_bad", amount: 5000 }))
      );
      expect(mismatchRes.status).toBe(400);
      expect((await mismatchRes.json()).code).toBe("LATE_CAPTURE_AMOUNT_OR_CURRENCY_MISMATCH");
      expect(mockDb.getDocData("incidents/late_capture_mismatch_order_1_pay_late_bad")).toMatchObject({
        severity: "CRITICAL",
        code: "LATE_CAPTURE_AMOUNT_OR_CURRENCY_MISMATCH",
      });
      expect(mockDb.getDocData("orders/order_1")?.status).toBe("cancelled");

      // 2. Valid late capture -> stays cancelled, records evidence & CRITICAL incident
      const lateRes = await POST(
        makeWebhookRequest(buildCapturedPayload({ id: "pay_late_1", amount: 7000 }))
      );
      expect(lateRes.status).toBe(200);
      expect(await lateRes.json()).toMatchObject({
        status: "reconciliation_required",
        code: "PAYMENT_CAPTURED_ON_CANCELLED_ORDER",
        orderId: "order_1",
        paymentId: "pay_late_1",
      });
      const afterLate = mockDb.getDocData("orders/order_1")!;
      expect(afterLate.status).toBe("cancelled");
      expect(afterLate.paymentId).toBe("pay_late_1");
      expect(afterLate.capturedAmountPaise).toBe(7000);
      expect(afterLate.capturedCurrency).toBe("INR");
      expect(afterLate.lateCaptureReconciliationRequired).toBe(true);
      expect(mockDb.getDocData("auditLogs/late_capture_order_1_pay_late_1")).toBeDefined();
      expect(mockDb.getDocData("incidents/late_capture_order_1_pay_late_1")).toMatchObject({
        severity: "CRITICAL",
        code: "PAYMENT_CAPTURED_ON_CANCELLED_ORDER",
      });

      // 3. Duplicate delivery -> 200 already_recorded
      const dupRes = await POST(
        makeWebhookRequest(buildCapturedPayload({ id: "pay_late_1", amount: 7000 }))
      );
      expect(dupRes.status).toBe(200);
      expect(await dupRes.json()).toEqual({ status: "already_recorded" });

      // 4. Subsequent refund.processed (without notes!) finalizes cancelled -> refunded atomically
      const refundRes = await POST(
        makeWebhookRequest({
          event: "refund.processed",
          payload: {
            refund: {
              entity: {
                id: "rfnd_late_1",
                payment_id: "pay_late_1",
                amount: 7000,
                currency: "INR",
                status: "processed",
              },
            },
          },
        })
      );
      expect(refundRes.status).toBe(200);
      expect(mockDb.getDocData("orders/order_1")?.status).toBe("refunded");
      expect(mockDb.getDocData("orders/order_1")?.lateCaptureReconciliationRequired).toBe(false);
      expect(mockDb.getDocData("dispatchEvents/refund_finalized:order_1:rfnd_late_1")).toBeDefined();
      expect(mockDb.getDocData("auditLogs/refund_finalized_order_1_rfnd_late_1")).toBeDefined();
      expect(mockDb.getDocData("dispatchOutbox/refund_notify_order_1_rfnd_late_1")).toBeDefined();
      expect(mockDb.getDocData("dispatchOutbox/refund_alerts_order_1_rfnd_late_1")).toBeDefined();

      // 5. Duplicate refund.processed -> 200 already_processed
      const dupRefundRes = await POST(
        makeWebhookRequest({
          event: "refund.processed",
          payload: {
            refund: {
              entity: {
                id: "rfnd_late_1",
                payment_id: "pay_late_1",
                amount: 7000,
                currency: "INR",
                status: "processed",
              },
            },
          },
        })
      );
      expect(dupRefundRes.status).toBe(200);
      expect(await dupRefundRes.json()).toEqual({ status: "already_processed" });
    });

    it("RT-NEW-03: handles duplicate paymentId mapping (409), unknown payment (200), unpaid note (409), and notes.orderId mismatch (0 business mutations)", async () => {
      // 1. Duplicate paymentId mapping across 2 orders -> 409 DUPLICATE_PAYMENT_ID_MAPPING
      seedPendingOrder({ status: "paid", paymentId: "pay_dup", capturedAmountPaise: 7000, capturedCurrency: "INR" });
      mockDb.seed("orders/order_2", {
        merchantId: "demo-merchant-1",
        userId: "user_2",
        status: "paid",
        paymentId: "pay_dup",
        grandTotal: 70,
        capturedAmountPaise: 7000,
        capturedCurrency: "INR",
      });

      const dupMapRes = await POST(
        makeWebhookRequest({
          event: "refund.processed",
          payload: {
            refund: {
              entity: { id: "rfnd_dup", payment_id: "pay_dup", amount: 7000, currency: "INR", status: "processed" },
            },
          },
        })
      );
      expect(dupMapRes.status).toBe(409);
      expect((await dupMapRes.json()).code).toBe("DUPLICATE_PAYMENT_ID_MAPPING");
      expect(mockDb.getDocData("orders/order_1")?.status).toBe("paid");
      expect(mockDb.getDocData("orders/order_2")?.status).toBe("paid");
      expect(mockDb.getDocData("incidents/dup_payment_pay_dup_rfnd_dup")).toBeDefined();

      // 2. Unknown paymentId -> 200 ignored_unknown_payment
      const unknownRes = await POST(
        makeWebhookRequest({
          event: "refund.processed",
          payload: {
            refund: {
              entity: { id: "rfnd_unk", payment_id: "pay_never_seen", amount: 5000, currency: "INR", status: "processed" },
            },
          },
        })
      );
      expect(unknownRes.status).toBe(200);
      expect(await unknownRes.json()).toEqual({ status: "ignored_unknown_payment" });

      // 3. Unknown paymentId with notes.orderId pointing to unpaid order -> 409 CANNOT_REFUND_UNPAID_ORDER
      mockDb.seed("orders/order_unpaid", {
        merchantId: "demo-merchant-1",
        userId: "user_3",
        status: "pending_payment",
        paymentId: null,
        grandTotal: 100,
      });
      const unpaidNoteRes = await POST(
        makeWebhookRequest({
          event: "refund.processed",
          payload: {
            refund: {
              entity: {
                id: "rfnd_unp",
                payment_id: "pay_unknown_2",
                amount: 10000,
                currency: "INR",
                status: "processed",
                notes: { orderId: "order_unpaid" },
              },
            },
          },
        })
      );
      expect(unpaidNoteRes.status).toBe(409);
      expect((await unpaidNoteRes.json()).code).toBe("CANNOT_REFUND_UNPAID_ORDER");

      // 4. notes.orderId mismatch on matched order -> reconciliation_required, 0 status/coupon/rider/outbox mutations
      mockDb.seed("orders/order_match", {
        merchantId: "demo-merchant-1",
        userId: "user_4",
        status: "paid",
        paymentId: "pay_match_1",
        grandTotal: 70,
        capturedAmountPaise: 7000,
        capturedCurrency: "INR",
      });
      const noteMismatchRes = await POST(
        makeWebhookRequest({
          event: "refund.processed",
          payload: {
            refund: {
              entity: {
                id: "rfnd_nm",
                payment_id: "pay_match_1",
                amount: 7000,
                currency: "INR",
                status: "processed",
                notes: { orderId: "order_different" },
              },
            },
          },
        })
      );
      expect(noteMismatchRes.status).toBe(200);
      expect(await noteMismatchRes.json()).toEqual({
        status: "reconciliation_required",
        code: "REFUND_ORDER_NOTE_MISMATCH",
      });
      expect(mockDb.getDocData("orders/order_match")?.status).toBe("paid");
      expect(mockDb.getDocData("dispatchOutbox/refund_notify_order_match_rfnd_nm")).toBeUndefined();
      expect(mockDb.getDocData("incidents/refund_note_mismatch_order_match_rfnd_nm")).toMatchObject({
        severity: "CRITICAL",
        code: "REFUND_ORDER_NOTE_MISMATCH",
      });
    });

    it("ignores stale refund.failed without overwriting active pending or processed refund attempts and rejects refund.processed on unpaid pending_payment orders", async () => {
      // 1. Stale refund.failed against an active pending refund attempt with a different refundId
      mockDb.seed("orders/order_pending_rfnd", {
        merchantId: "demo-merchant-1",
        userId: "user_5",
        status: "paid",
        paymentId: "pay_active_1",
        grandTotal: 100,
        capturedAmountPaise: 10000,
        capturedCurrency: "INR",
        refundAttempt: {
          idempotencyKey: "idem-active",
          paymentId: "pay_active_1",
          providerStatus: "pending",
          razorpayRefundId: "rfnd_new_2",
          providerAmountPaise: 10000,
          providerCurrency: "INR",
          providerCoverage: "full",
          lease: null,
        },
      });

      const stalePendingRes = await POST(
        makeWebhookRequest({
          event: "refund.failed",
          payload: {
            refund: {
              entity: {
                id: "rfnd_old_1",
                payment_id: "pay_active_1",
                amount: 10000,
                currency: "INR",
                status: "failed",
              },
            },
          },
        })
      );
      expect(stalePendingRes.status).toBe(200);
      expect(await stalePendingRes.json()).toEqual({ status: "already_processed" });
      expect(
        (mockDb.getDocData("orders/order_pending_rfnd")?.refundAttempt as Record<string, unknown>)
          ?.providerStatus
      ).toBe("pending");
      expect(
        (mockDb.getDocData("orders/order_pending_rfnd")?.refundAttempt as Record<string, unknown>)
          ?.razorpayRefundId
      ).toBe("rfnd_new_2");

      // 2. Stale refund.failed against a processed refund attempt (even same or different refundId)
      mockDb.seed("orders/order_proc_rfnd", {
        merchantId: "demo-merchant-1",
        userId: "user_6",
        status: "paid",
        paymentId: "pay_proc_1",
        grandTotal: 100,
        capturedAmountPaise: 10000,
        capturedCurrency: "INR",
        refundAttempt: {
          idempotencyKey: "idem-proc",
          paymentId: "pay_proc_1",
          providerStatus: "processed",
          razorpayRefundId: "rfnd_proc_2",
          providerAmountPaise: 10000,
          providerCurrency: "INR",
          providerCoverage: "full",
          lease: null,
        },
      });

      const staleProcRes = await POST(
        makeWebhookRequest({
          event: "refund.failed",
          payload: {
            refund: {
              entity: {
                id: "rfnd_old_0",
                payment_id: "pay_proc_1",
                amount: 10000,
                currency: "INR",
                status: "failed",
              },
            },
          },
        })
      );
      expect(staleProcRes.status).toBe(200);
      expect(await staleProcRes.json()).toEqual({ status: "already_processed" });
      expect(
        (mockDb.getDocData("orders/order_proc_rfnd")?.refundAttempt as Record<string, unknown>)
          ?.providerStatus
      ).toBe("processed");

      // 3. Defense-in-depth: refund.processed on a pending_payment order returns 409 CANNOT_REFUND_UNPAID_ORDER
      mockDb.seed("orders/order_unpaid_matched", {
        merchantId: "demo-merchant-1",
        userId: "user_7",
        status: "pending_payment",
        paymentId: "pay_unpaid_1",
        grandTotal: 100,
        capturedAmountPaise: 10000,
        capturedCurrency: "INR",
      });

      const unpaidProcRes = await POST(
        makeWebhookRequest({
          event: "refund.processed",
          payload: {
            refund: {
              entity: {
                id: "rfnd_unpaid_1",
                payment_id: "pay_unpaid_1",
                amount: 10000,
                currency: "INR",
                status: "processed",
              },
            },
          },
        })
      );
      expect(unpaidProcRes.status).toBe(409);
      expect((await unpaidProcRes.json()).code).toBe("CANNOT_REFUND_UNPAID_ORDER");
      expect(mockDb.getDocData("orders/order_unpaid_matched")?.status).toBe("pending_payment");
    });
  });
});
