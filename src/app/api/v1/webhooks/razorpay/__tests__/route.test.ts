import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as crypto from "crypto";
import { NextRequest } from "next/server";

const {
  INCREMENT_SYMBOL,
  DELETE_SYMBOL,
  MockTimestamp,
  notifyMerchantMock,
} = vi.hoisted(() => {
  const incSym = Symbol("FieldValue.increment");
  const delSym = Symbol("FieldValue.delete");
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
  if (INCREMENT_SYMBOL in value || DELETE_SYMBOL in value) return value;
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
  },
}));

vi.mock("@/lib/notify/merchantNotifier", () => ({
  notifyMerchantOnOrderPaid: (...args: unknown[]) => notifyMerchantMock(...args),
}));

vi.mock("@/lib/notify/createNotification", () => ({
  createNotification: vi.fn(async () => undefined),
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
});
