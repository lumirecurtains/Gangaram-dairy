import { describe, it, beforeAll, afterAll, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from "firebase/firestore";

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST;

function parseEmulatorHost(raw: string): { host: string; port: number } {
  const [host, portStr] = raw.split(":");
  return { host: host || "127.0.0.1", port: Number(portStr || "8080") };
}

describe.runIf(Boolean(EMULATOR_HOST))("Firestore Security Rules — FND-014 Rider & Staff Order Authorization", () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const { host, port } = parseEmulatorHost(EMULATOR_HOST!);
    const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
    testEnv = await initializeTestEnvironment({
      projectId: "demo-gangaram-rules-test",
      firestore: { host, port, rules },
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  async function seedOrder(orderId: string, data: Record<string, unknown>) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "orders", orderId), data);
    });
  }

  async function seedMenuItem(merchantId: string, itemId: string, data: Record<string, unknown>) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "merchants", merchantId, "menus", itemId), data);
    });
  }

  it("1. denies direct client order claim by same-merchant rider after Batch 2B server-claim cutover", async () => {
    await seedOrder("order-ready-m1", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-ready-m1"), {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  it("1b. denies direct client delivery completion by assigned rider", async () => {
    await seedOrder("order-transit-m1", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "out_for_delivery",
      riderId: "rider-1",
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-transit-m1"), {
        status: "delivered",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  it("2. denies cross-merchant rider from accepting another merchant's ready order", async () => {
    await seedOrder("order-ready-m2", {
      userId: "customer-1",
      merchantId: "other-merchant-2",
      status: "ready",
      riderId: null,
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-ready-m2"), {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  it("3. denies rider with missing or empty merchantId claim", async () => {
    await seedOrder("order-ready-m1", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    });

    const riderMissingClaimDb = testEnv
      .authenticatedContext("rider-no-merchant", { rider: true })
      .firestore();
    const riderEmptyClaimDb = testEnv
      .authenticatedContext("rider-empty-merchant", { rider: true, merchantId: "   " })
      .firestore();

    await assertFails(
      updateDoc(doc(riderMissingClaimDb, "orders", "order-ready-m1"), {
        status: "out_for_delivery",
        riderId: "rider-no-merchant",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-no-merchant",
      })
    );

    await assertFails(
      updateDoc(doc(riderEmptyClaimDb, "orders", "order-ready-m1"), {
        status: "out_for_delivery",
        riderId: "rider-empty-merchant",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-empty-merchant",
      })
    );
  });

  it("4. denies rider when order document has missing or empty merchantId", async () => {
    await seedOrder("order-missing-merchant", {
      userId: "customer-1",
      status: "ready",
      riderId: null,
    });
    await seedOrder("order-empty-merchant", {
      userId: "customer-1",
      merchantId: "",
      status: "ready",
      riderId: null,
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-missing-merchant"), {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-empty-merchant"), {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  it("5. denies rider from claiming an already-assigned order", async () => {
    await seedOrder("order-assigned", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: "rider-other",
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-assigned"), {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  it("6. denies rider from claiming a non-ready order", async () => {
    await seedOrder("order-paid", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "paid",
      riderId: null,
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-paid"), {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  it("7. denies rider from assigning an order to another UID", async () => {
    await seedOrder("order-ready-m1", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-ready-m1"), {
        status: "out_for_delivery",
        riderId: "rider-other",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  it("8. denies direct client merchant_staff order status updates after Kitchen Batch 3 server cutover (own and cross-merchant)", async () => {
    await seedOrder("order-paid-m1", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "paid",
      riderId: null,
    });
    await seedOrder("order-paid-m2", {
      userId: "customer-1",
      merchantId: "other-merchant-2",
      status: "paid",
      riderId: null,
    });

    const staffDb = testEnv
      .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
      .firestore();

    // Positive read still works for own merchant, cross-merchant read denied
    await assertSucceeds(getDoc(doc(staffDb, "orders", "order-paid-m1")));
    await assertFails(getDoc(doc(staffDb, "orders", "order-paid-m2")));

    // Direct client order updates denied for both own-merchant and cross-merchant (must use POST /api/v1/orders/[id]/status)
    await assertFails(
      updateDoc(doc(staffDb, "orders", "order-paid-m1"), {
        status: "preparing",
        updatedAt: new Date().toISOString(),
        updatedBy: "staff-1",
        acceptedAt: new Date().toISOString(),
      })
    );

    await assertFails(
      updateDoc(doc(staffDb, "orders", "order-paid-m1"), {
        status: "ready",
        updatedAt: new Date().toISOString(),
        updatedBy: "staff-1",
        readyAt: new Date().toISOString(),
      })
    );

    await assertFails(
      updateDoc(doc(staffDb, "orders", "order-paid-m2"), {
        status: "preparing",
        updatedAt: new Date().toISOString(),
        updatedBy: "staff-1",
        acceptedAt: new Date().toISOString(),
      })
    );
  });

  it("verifies rider read isolation across own assigned, unclaimed ready, pending_payment, other rider, and other merchant", async () => {
    await seedOrder("order-own", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "out_for_delivery",
      riderId: "rider-1",
    });
    await seedOrder("order-ready-m1", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    });
    await seedOrder("order-pending", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "pending_payment",
      riderId: null,
    });
    await seedOrder("order-other-rider", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "delivered",
      riderId: "rider-2",
    });
    await seedOrder("order-other-merchant", {
      userId: "customer-1",
      merchantId: "other-merchant-2",
      status: "ready",
      riderId: null,
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertSucceeds(getDoc(doc(riderDb, "orders", "order-own")));
    await assertSucceeds(getDoc(doc(riderDb, "orders", "order-ready-m1")));
    await assertFails(getDoc(doc(riderDb, "orders", "order-pending")));
    await assertFails(getDoc(doc(riderDb, "orders", "order-other-rider")));
    await assertFails(getDoc(doc(riderDb, "orders", "order-other-merchant")));
  });

  it("denies rider update when rider token merchantId is whitespace-padded", async () => {
    await seedOrder("order-ready-m1", {
      userId: "customer-1",
      merchantId: "demo-merchant-1",
      status: "ready",
      riderId: null,
    });

    const paddedRiderDb = testEnv
      .authenticatedContext("rider-padded", { rider: true, merchantId: " demo-merchant-1 " })
      .firestore();

    await assertFails(
      updateDoc(doc(paddedRiderDb, "orders", "order-ready-m1"), {
        status: "out_for_delivery",
        riderId: "rider-padded",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-padded",
      })
    );
  });

  it("denies rider update when order document merchantId is whitespace-padded", async () => {
    await seedOrder("order-padded-merchant", {
      userId: "customer-1",
      merchantId: " demo-merchant-1 ",
      status: "ready",
      riderId: null,
    });

    const riderDb = testEnv
      .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
      .firestore();

    await assertFails(
      updateDoc(doc(riderDb, "orders", "order-padded-merchant"), {
        status: "out_for_delivery",
        riderId: "rider-1",
        updatedAt: new Date().toISOString(),
        updatedBy: "rider-1",
      })
    );
  });

  describe("FND-005 Menu Availability & Field/Tenant Isolation", () => {
    const baseMenuItem = {
      name: "Naan",
      ourPrice: 40,
      isAvailable: true,
      category: "Breads",
    };

    it("allows same-merchant merchant_staff to toggle isAvailable boolean only", async () => {
      await seedMenuItem("demo-merchant-1", "naan-1", baseMenuItem);

      const staffDb = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();

      await assertSucceeds(
        updateDoc(doc(staffDb, "merchants", "demo-merchant-1", "menus", "naan-1"), {
          isAvailable: false,
        })
      );

      await assertSucceeds(
        updateDoc(doc(staffDb, "merchants", "demo-merchant-1", "menus", "naan-1"), {
          isAvailable: true,
        })
      );
    });

    it("denies same-merchant merchant_staff from updating ourPrice, name, or extra fields with isAvailable", async () => {
      await seedMenuItem("demo-merchant-1", "naan-1", baseMenuItem);

      const staffDb = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const menuRef = doc(staffDb, "merchants", "demo-merchant-1", "menus", "naan-1");

      await assertFails(updateDoc(menuRef, { ourPrice: 99 }));
      await assertFails(updateDoc(menuRef, { name: "Tampered Naan" }));
      await assertFails(updateDoc(menuRef, { isAvailable: false, ourPrice: 99 }));
      await assertFails(updateDoc(menuRef, { isAvailable: false, name: "Tampered Naan" }));
    });

    it("denies same-merchant merchant_staff from setting isAvailable to a non-boolean value", async () => {
      await seedMenuItem("demo-merchant-1", "naan-1", baseMenuItem);

      const staffDb = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const menuRef = doc(staffDb, "merchants", "demo-merchant-1", "menus", "naan-1");

      await assertFails(updateDoc(menuRef, { isAvailable: "false" as unknown as boolean }));
      await assertFails(updateDoc(menuRef, { isAvailable: 0 as unknown as boolean }));
    });

    it("denies cross-merchant merchant_staff, rider, and unauthenticated users from updating menu items", async () => {
      await seedMenuItem("demo-merchant-1", "naan-1", baseMenuItem);

      const otherStaffDb = testEnv
        .authenticatedContext("staff-other", { merchant_staff: true, merchantId: "other-merchant-2" })
        .firestore();
      const riderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const anonDb = testEnv.unauthenticatedContext().firestore();

      await assertFails(
        updateDoc(doc(otherStaffDb, "merchants", "demo-merchant-1", "menus", "naan-1"), {
          isAvailable: false,
        })
      );
      await assertFails(
        updateDoc(doc(riderDb, "merchants", "demo-merchant-1", "menus", "naan-1"), {
          isAvailable: false,
        })
      );
      await assertFails(
        updateDoc(doc(anonDb, "merchants", "demo-merchant-1", "menus", "naan-1"), {
          isAvailable: false,
        })
      );
    });
  });

  describe("Phase 1 Batch 1 — Rider Presence & Dispatch Config Rules", () => {
    it("allows rider and super_admin to read riderStates while denying other riders, hotel_admin, merchant_staff, and anon", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "riderStates", "rider-1"), {
          riderUid: "rider-1",
          primaryMerchantId: "demo-merchant-1",
          dispatchGroupId: null,
          availabilityStatus: "ONLINE",
        });
      });

      const ownerRiderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const otherRiderDb = testEnv
        .authenticatedContext("rider-2", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelDb = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const staffDb = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superDb = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();
      const anonDb = testEnv.unauthenticatedContext().firestore();

      await assertSucceeds(getDoc(doc(ownerRiderDb, "riderStates", "rider-1")));
      await assertSucceeds(getDoc(doc(superDb, "riderStates", "rider-1")));
      await assertFails(getDoc(doc(otherRiderDb, "riderStates", "rider-1")));
      await assertFails(getDoc(doc(hotelDb, "riderStates", "rider-1")));
      await assertFails(getDoc(doc(staffDb, "riderStates", "rider-1")));
      await assertFails(getDoc(doc(anonDb, "riderStates", "rider-1")));
    });

    it("denies all direct client create, update, and delete operations on riderStates", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "riderStates", "rider-1"), {
          riderUid: "rider-1",
          primaryMerchantId: "demo-merchant-1",
          dispatchGroupId: null,
          availabilityStatus: "OFFLINE",
        });
      });

      const ownerRiderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelDb = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superDb = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();
      const anonDb = testEnv.unauthenticatedContext().firestore();

      await assertFails(
        setDoc(doc(ownerRiderDb, "riderStates", "rider-new"), {
          riderUid: "rider-new",
          availabilityStatus: "ONLINE",
        })
      );
      await assertFails(
        updateDoc(doc(ownerRiderDb, "riderStates", "rider-1"), {
          availabilityStatus: "ONLINE",
        })
      );
      await assertFails(deleteDoc(doc(ownerRiderDb, "riderStates", "rider-1")));
      await assertFails(
        updateDoc(doc(hotelDb, "riderStates", "rider-1"), { availabilityStatus: "ONLINE" })
      );
      await assertFails(
        updateDoc(doc(superDb, "riderStates", "rider-1"), { availabilityStatus: "ONLINE" })
      );
      await assertFails(
        updateDoc(doc(anonDb, "riderStates", "rider-1"), { availabilityStatus: "ONLINE" })
      );
    });

    it("denies all direct client reads and writes on dispatchConfig", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "dispatchConfig", "global"), {
          heartbeatIntervalSeconds: 60,
          offlineThresholdSeconds: 150,
          staleThresholdSeconds: 30,
        });
      });

      const riderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelDb = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superDb = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();
      const anonDb = testEnv.unauthenticatedContext().firestore();

      await assertFails(getDoc(doc(riderDb, "dispatchConfig", "global")));
      await assertFails(getDoc(doc(hotelDb, "dispatchConfig", "global")));
      await assertFails(getDoc(doc(superDb, "dispatchConfig", "global")));
      await assertFails(getDoc(doc(anonDb, "dispatchConfig", "global")));

      await assertFails(
        setDoc(doc(riderDb, "dispatchConfig", "global"), { heartbeatIntervalSeconds: 10 })
      );
      await assertFails(
        updateDoc(doc(superDb, "dispatchConfig", "global"), { heartbeatIntervalSeconds: 10 })
      );
      await assertFails(deleteDoc(doc(superDb, "dispatchConfig", "global")));
      await assertFails(
        setDoc(doc(anonDb, "dispatchConfig", "global"), { heartbeatIntervalSeconds: 10 })
      );
    });
  });

  describe("Batch 3 Manual Dispatch, Handoff Read Scope & Collections", () => {
    it("allows receiving rider (handoff.toRiderId) to read HANDOFF_PENDING order while denying unrelated riders", async () => {
      await seedOrder("order-handoff-1", {
        userId: "customer-1",
        merchantId: "demo-merchant-1",
        status: "out_for_delivery",
        riderId: "rider-a",
        custodyState: "HANDOFF_PENDING",
        handoff: {
          status: "PENDING",
          fromRiderId: "rider-a",
          toRiderId: "rider-b",
        },
      });

      const fromRiderDb = testEnv
        .authenticatedContext("rider-a", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const toRiderDb = testEnv
        .authenticatedContext("rider-b", { rider: true, merchantId: "other-merchant-2" })
        .firestore();
      const unrelatedRiderDb = testEnv
        .authenticatedContext("rider-c", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();

      await assertSucceeds(getDoc(doc(fromRiderDb, "orders", "order-handoff-1")));
      await assertSucceeds(getDoc(doc(toRiderDb, "orders", "order-handoff-1")));
      await assertFails(getDoc(doc(unrelatedRiderDb, "orders", "order-handoff-1")));
    });

    it("locks dispatchGroups reads to super_admin and denies all client writes", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "dispatchGroups", "zone-west"), {
          name: "West Zone",
          merchantIds: ["demo-merchant-1"],
        });
      });

      const superDb = testEnv.authenticatedContext("super-1", { super_admin: true }).firestore();
      const hotelDb = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const riderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();

      await assertSucceeds(getDoc(doc(superDb, "dispatchGroups", "zone-west")));
      await assertFails(getDoc(doc(hotelDb, "dispatchGroups", "zone-west")));
      await assertFails(getDoc(doc(riderDb, "dispatchGroups", "zone-west")));
      await assertFails(setDoc(doc(superDb, "dispatchGroups", "zone-west"), { name: "Tampered" }));
      await assertFails(deleteDoc(doc(superDb, "dispatchGroups", "zone-west")));
    });

    it("scopes dispatchEvents reads to own-merchant staff/hotel_admin or super_admin and denies all writes", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "dispatchEvents", "evt-1"), {
          orderId: "order-1",
          merchantId: "demo-merchant-1",
          eventType: "MANUAL_ASSIGNED",
        });
      });

      const superDb = testEnv.authenticatedContext("super-1", { super_admin: true }).firestore();
      const hotelOwnDb = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelOtherDb = testEnv
        .authenticatedContext("hotel-2", { hotel_admin: true, merchantId: "other-merchant-2" })
        .firestore();
      const riderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();

      await assertSucceeds(getDoc(doc(superDb, "dispatchEvents", "evt-1")));
      await assertSucceeds(getDoc(doc(hotelOwnDb, "dispatchEvents", "evt-1")));
      await assertFails(getDoc(doc(hotelOtherDb, "dispatchEvents", "evt-1")));
      await assertFails(getDoc(doc(riderDb, "dispatchEvents", "evt-1")));
      await assertFails(
        setDoc(doc(hotelOwnDb, "dispatchEvents", "evt-new"), { merchantId: "demo-merchant-1" })
      );
      await assertFails(deleteDoc(doc(superDb, "dispatchEvents", "evt-1")));
    });

    it("denies all direct client reads and writes on dispatchOutbox", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "dispatchOutbox", "out-1"), {
          orderId: "order-1",
          status: "PENDING",
        });
      });

      const superDb = testEnv.authenticatedContext("super-1", { super_admin: true }).firestore();
      const hotelDb = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const riderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();

      await assertFails(getDoc(doc(superDb, "dispatchOutbox", "out-1")));
      await assertFails(getDoc(doc(hotelDb, "dispatchOutbox", "out-1")));
      await assertFails(getDoc(doc(riderDb, "dispatchOutbox", "out-1")));
      await assertFails(setDoc(doc(superDb, "dispatchOutbox", "out-1"), { status: "SENT" }));
    });
  });

  describe("Batch 5 Bottleneck Alert Locks Security Rules", () => {
    it("denies direct client reads and writes on activeAlertLocks for Rider, Hotel Admin, Super Admin, and Unauthenticated users", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "activeAlertLocks", "ready_unclaimed:order-1"), {
          dedupKey: "ready_unclaimed:order-1",
          failureId: "READY_ORDER_UNCLAIMED_BOTTLENECK",
          status: "active",
          severity: "WARN",
        });
      });

      const riderDb = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelDb = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superDb = testEnv.authenticatedContext("super-1", { super_admin: true }).firestore();
      const anonDb = testEnv.unauthenticatedContext().firestore();

      const lockId = "ready_unclaimed:order-1";

      for (const db of [riderDb, hotelDb, superDb, anonDb]) {
        await assertFails(getDoc(doc(db, "activeAlertLocks", lockId)));
        await assertFails(
          setDoc(doc(db, "activeAlertLocks", "custom-lock"), {
            dedupKey: "custom-lock",
            status: "active",
          })
        );
        await assertFails(updateDoc(doc(db, "activeAlertLocks", lockId), { status: "resolved" }));
        await assertFails(deleteDoc(doc(db, "activeAlertLocks", lockId)));
      }
    });
  });

  describe("Kitchen Phase 1 Batch 3 — Final Firestore Security Lockdown", () => {
    beforeEach(async () => {
      await seedOrder("order-m1-active", {
        userId: "customer-1",
        merchantId: "demo-merchant-1",
        status: "preparing",
        riderId: null,
        assignedChefId: "staff-1",
        assignedChefName: "Chef Ravi",
      });
      await seedOrder("order-m1-pickup", {
        userId: "customer-1",
        merchantId: "demo-merchant-1",
        status: "out_for_delivery",
        riderId: "rider-1",
        custodyState: "ASSIGNED_AT_SHOP",
      });
      await seedOrder("order-m2-active", {
        userId: "customer-2",
        merchantId: "other-merchant-2",
        status: "paid",
        riderId: null,
      });
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "orders", "order-m1-active", "private", "secrets"), {
          deliveryPin: "4821",
        });
        await setDoc(
          doc(ctx.firestore(), "orders", "order-m1-active", "private", "customerContact"),
          {
            customerName: "Rohan",
            customerPhone: "+919800112233",
          }
        );
        await setDoc(doc(ctx.firestore(), "riderStates", "rider-1"), {
          riderUid: "rider-1",
          primaryMerchantId: "demo-merchant-1",
          availabilityStatus: "ONLINE",
          activeOrderIds: ["order-m1-pickup"],
          activeOrderCount: 1,
          maxActiveOrders: 3,
        });
        await setDoc(doc(ctx.firestore(), "roleAssignments", "staff-1"), {
          merchant_staff: true,
          merchantId: "demo-merchant-1",
        });
      });
    });

    it("1. denies unauthenticated access to orders, private contact, secrets, and riderStates", async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore();
      await assertFails(getDoc(doc(anonDb, "orders", "order-m1-active")));
      await assertFails(
        updateDoc(doc(anonDb, "orders", "order-m1-active"), { status: "ready" })
      );
      await assertFails(
        getDoc(doc(anonDb, "orders", "order-m1-active", "private", "customerContact"))
      );
      await assertFails(getDoc(doc(anonDb, "orders", "order-m1-active", "private", "secrets")));
      await assertFails(getDoc(doc(anonDb, "riderStates", "rider-1")));
    });

    it("2. allows authorized same-merchant Kitchen/Hotel Admin/Super Admin reads while denying cross-merchant & whitespace-padded reads", async () => {
      const staffM1 = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelM1 = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superAdmin = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();
      const staffM2 = testEnv
        .authenticatedContext("staff-2", { merchant_staff: true, merchantId: "other-merchant-2" })
        .firestore();
      const hotelM2 = testEnv
        .authenticatedContext("hotel-2", { hotel_admin: true, merchantId: "other-merchant-2" })
        .firestore();
      const paddedStaff = testEnv
        .authenticatedContext("staff-pad", { merchant_staff: true, merchantId: " demo-merchant-1 " })
        .firestore();

      // Positive reads: own merchant paid/preparing + out_for_delivery (Awaiting Pickup)
      await assertSucceeds(getDoc(doc(staffM1, "orders", "order-m1-active")));
      await assertSucceeds(getDoc(doc(staffM1, "orders", "order-m1-pickup")));
      await assertSucceeds(getDoc(doc(hotelM1, "orders", "order-m1-active")));
      await assertSucceeds(getDoc(doc(hotelM1, "orders", "order-m1-pickup")));
      await assertSucceeds(getDoc(doc(superAdmin, "orders", "order-m1-active")));
      await assertSucceeds(getDoc(doc(superAdmin, "orders", "order-m2-active")));

      // Negative reads: cross-merchant and whitespace-padded merchantId denied
      await assertFails(getDoc(doc(staffM1, "orders", "order-m2-active")));
      await assertFails(getDoc(doc(hotelM1, "orders", "order-m2-active")));
      await assertFails(getDoc(doc(staffM2, "orders", "order-m1-active")));
      await assertFails(getDoc(doc(hotelM2, "orders", "order-m1-active")));
      await assertFails(getDoc(doc(paddedStaff, "orders", "order-m1-active")));
    });

    it("3. denies direct client mutations to order status, chef ownership, and custodyState across all roles", async () => {
      const staffM1 = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelM1 = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const rider1 = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superAdmin = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();
      const customer1 = testEnv.authenticatedContext("customer-1", {}).firestore();

      for (const db of [staffM1, hotelM1, rider1, superAdmin, customer1]) {
        // Direct status mutation denied
        await assertFails(
          updateDoc(doc(db, "orders", "order-m1-active"), { status: "ready" })
        );
        // Direct chef ownership mutation denied
        await assertFails(
          updateDoc(doc(db, "orders", "order-m1-active"), {
            assignedChefId: "hijacker",
            assignedChefName: "Hijacker",
          })
        );
        // Direct custodyState mutation denied
        await assertFails(
          updateDoc(doc(db, "orders", "order-m1-pickup"), {
            custodyState: "PICKED_UP_IN_TRANSIT",
          })
        );
        // Direct order delete denied
        await assertFails(deleteDoc(doc(db, "orders", "order-m1-active")));
      }
    });

    it("4. denies all direct client reads and writes on orders/{id}/private/customerContact while preserving customer own secrets read", async () => {
      const customer1 = testEnv.authenticatedContext("customer-1", {}).firestore();
      const staffM1 = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelM1 = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const assignedRider = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const otherRider = testEnv
        .authenticatedContext("rider-2", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superAdmin = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();

      // Legitimate customer read of own order & own PIN secrets remains intact
      await assertSucceeds(getDoc(doc(customer1, "orders", "order-m1-active")));
      await assertSucceeds(
        getDoc(doc(customer1, "orders", "order-m1-active", "private", "secrets"))
      );

      // Rider cannot read customer's private/secrets or another rider's order
      await assertFails(
        getDoc(doc(assignedRider, "orders", "order-m1-active", "private", "secrets"))
      );
      await assertFails(getDoc(doc(otherRider, "orders", "order-m1-pickup")));

      // Private customerContact doc is strictly Admin-SDK projected via GET /api/v1/orders/[id]/customer-contact
      for (const db of [customer1, staffM1, hotelM1, assignedRider, otherRider, superAdmin]) {
        await assertFails(
          getDoc(doc(db, "orders", "order-m1-active", "private", "customerContact"))
        );
        await assertFails(
          setDoc(doc(db, "orders", "order-m1-active", "private", "customerContact"), {
            customerPhone: "+911111111111",
          })
        );
      }
    });

    it("5. protects riderStates activeOrderIds[] & maxActiveOrders and roleAssignments against client tampering", async () => {
      const rider1 = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelM1 = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const staffM1 = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superAdmin = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();

      // Positive read: assigned rider reads own riderStates & assigned order
      await assertSucceeds(getDoc(doc(rider1, "riderStates", "rider-1")));
      await assertSucceeds(getDoc(doc(rider1, "orders", "order-m1-pickup")));

      // Negative writes: activeOrderIds[] and maxActiveOrders cannot be manipulated via client writes
      for (const db of [rider1, hotelM1, staffM1, superAdmin]) {
        await assertFails(
          updateDoc(doc(db, "riderStates", "rider-1"), {
            activeOrderIds: [],
            activeOrderCount: 0,
          })
        );
        await assertFails(
          updateDoc(doc(db, "riderStates", "rider-1"), {
            maxActiveOrders: 99,
          })
        );
        await assertFails(
          updateDoc(doc(db, "roleAssignments", "staff-1"), {
            merchantId: "other-merchant-2",
          })
        );
      }
    });

    it("6. preserves hotel_admin & merchant_staff menus.isAvailable boolean-only toggle while rejecting whitespace-padded merchantId", async () => {
      await seedMenuItem("demo-merchant-1", "paneer-1", {
        name: "Paneer Tikka",
        ourPrice: 220,
        isAvailable: true,
        category: "Starters",
      });

      const hotelM1 = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const paddedHotel = testEnv
        .authenticatedContext("hotel-pad", { hotel_admin: true, merchantId: " demo-merchant-1 " })
        .firestore();

      await assertSucceeds(
        updateDoc(doc(hotelM1, "merchants", "demo-merchant-1", "menus", "paneer-1"), {
          isAvailable: false,
        })
      );
      await assertFails(
        updateDoc(doc(paddedHotel, "merchants", "demo-merchant-1", "menus", "paneer-1"), {
          isAvailable: true,
        })
      );
    });
  });

  describe("/together Batch 2 & 3 — togetherRooms & partnerShare Lockdown", () => {
    it("denies all direct client reads and writes on togetherRooms for anon, customer, staff, rider, and super_admin", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "togetherRooms", "room-test-1"), {
          merchantId: "demo-merchant-1",
          joinTokenHash: "deadbeef",
          memberCount: 1,
          actionCount: 0,
        });
      });

      const anon = testEnv.unauthenticatedContext().firestore();
      const customer = testEnv.authenticatedContext("cust-1", {}).firestore();
      const staff = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const rider = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superAdmin = testEnv.authenticatedContext("super-1", { super_admin: true }).firestore();

      for (const db of [anon, customer, staff, rider, superAdmin]) {
        await assertFails(getDoc(doc(db, "togetherRooms", "room-test-1")));
        await assertFails(
          setDoc(doc(db, "togetherRooms", "room-new-1"), {
            merchantId: "demo-merchant-1",
          })
        );
        await assertFails(
          updateDoc(doc(db, "togetherRooms", "room-test-1"), {
            actionCount: 0,
          })
        );
        await assertFails(deleteDoc(doc(db, "togetherRooms", "room-test-1")));
      }
    });

    it("denies all direct client reads and writes on orders/{orderId}/private/partnerShare", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "orders", "order-partner-1"), {
          userId: "cust-1",
          merchantId: "demo-merchant-1",
          status: "preparing",
        });
        await setDoc(doc(ctx.firestore(), "orders", "order-partner-1", "private", "partnerShare"), {
          userId: "cust-1",
          tokenHash: "0123456789abcdef",
          surpriseNote: "Secret note",
        });
      });

      const anon = testEnv.unauthenticatedContext().firestore();
      const owner = testEnv.authenticatedContext("cust-1", {}).firestore();
      const staff = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superAdmin = testEnv.authenticatedContext("super-1", { super_admin: true }).firestore();

      for (const db of [anon, owner, staff, superAdmin]) {
        await assertFails(
          getDoc(doc(db, "orders", "order-partner-1", "private", "partnerShare"))
        );
        await assertFails(
          setDoc(doc(db, "orders", "order-partner-1", "private", "partnerShare"), {
            tokenHash: "tampered",
          })
        );
      }
    });
  });

  describe("Step 2 Batch 1 — deliveryZones Isolation & Write Lockdown", () => {
    it("allows super_admin and same-merchant hotel_admin/merchant_staff reads, denies cross-merchant/customer/rider/anon reads, and denies ALL client writes", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "deliveryZones", "patna-central"), {
          zoneId: "patna-central",
          merchantId: "demo-merchant-1",
          name: "Patna Central",
          city: "Patna",
          isActive: true,
          priority: 100,
          geoFence: { lat: 25.5941, lng: 85.1376, radiusKm: 8 },
          serviceablePincodes: ["800001"],
          configurationStatus: "CONFIGURED",
          source: "admin",
        });
      });

      const anon = testEnv.unauthenticatedContext().firestore();
      const customer = testEnv.authenticatedContext("cust-1", {}).firestore();
      const support = testEnv
        .authenticatedContext("support-1", { support_agent: true })
        .firestore();
      const rider = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const sameStaff = testEnv
        .authenticatedContext("staff-1", {
          merchant_staff: true,
          merchantId: "demo-merchant-1",
        })
        .firestore();
      const sameHotelAdmin = testEnv
        .authenticatedContext("hotel-1", {
          hotel_admin: true,
          merchantId: "demo-merchant-1",
        })
        .firestore();
      const otherHotelAdmin = testEnv
        .authenticatedContext("hotel-2", {
          hotel_admin: true,
          merchantId: "other-merchant-2",
        })
        .firestore();
      const paddedHotelAdmin = testEnv
        .authenticatedContext("hotel-pad", {
          hotel_admin: true,
          merchantId: " demo-merchant-1 ",
        })
        .firestore();
      const superAdmin = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();

      // Allowed reads: super_admin + valid same-merchant hotel_admin & merchant_staff
      await assertSucceeds(getDoc(doc(superAdmin, "deliveryZones", "patna-central")));
      await assertSucceeds(getDoc(doc(sameHotelAdmin, "deliveryZones", "patna-central")));
      await assertSucceeds(getDoc(doc(sameStaff, "deliveryZones", "patna-central")));

      // Denied reads: anon, customer, support_agent, rider, cross-merchant, padded claim
      for (const db of [anon, customer, support, rider, otherHotelAdmin, paddedHotelAdmin]) {
        await assertFails(getDoc(doc(db, "deliveryZones", "patna-central")));
      }

      // Denied writes (create, update, delete): ALL roles including super_admin & hotel_admin
      for (const db of [anon, customer, rider, sameStaff, sameHotelAdmin, superAdmin]) {
        await assertFails(
          setDoc(doc(db, "deliveryZones", "new-zone-1"), {
            zoneId: "new-zone-1",
            merchantId: "demo-merchant-1",
            isActive: true,
          })
        );
        await assertFails(
          updateDoc(doc(db, "deliveryZones", "patna-central"), {
            isActive: false,
          })
        );
        await assertFails(deleteDoc(doc(db, "deliveryZones", "patna-central")));
      }
    });
  });

  describe("Step 2 Batch 3 — locationGeocodeCache Lockdown", () => {
    it("denies ALL client reads and writes (create/update/delete) across every role including super_admin", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "locationGeocodeCache", "25.4182_86.1272"), {
          address: { street: "Station Road", city: "Begusarai", state: "Bihar", pincode: "851101" },
        });
      });

      const anon = testEnv.unauthenticatedContext().firestore();
      const customer = testEnv.authenticatedContext("cust-1", {}).firestore();
      const rider = testEnv
        .authenticatedContext("rider-1", { rider: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelAdmin = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const superAdmin = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();

      for (const db of [anon, customer, rider, hotelAdmin, superAdmin]) {
        await assertFails(getDoc(doc(db, "locationGeocodeCache", "25.4182_86.1272")));
        await assertFails(
          setDoc(doc(db, "locationGeocodeCache", "25.0000_86.0000"), {
            address: { city: "Spoof" },
          })
        );
        await assertFails(
          updateDoc(doc(db, "locationGeocodeCache", "25.4182_86.1272"), {
            address: { city: "Tampered" },
          })
        );
        await assertFails(deleteDoc(doc(db, "locationGeocodeCache", "25.4182_86.1272")));
      }
    });
  });

  describe("Step 2 Batch 6 — reviews Merchant Scope Isolation", () => {
    it("allows same-merchant hotel_admin/merchant_staff, super_admin, support_agent, and approved/own customer reads while denying cross-merchant and invalid scope", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "reviews", "rev-m1-pending"), {
          merchantId: "demo-merchant-1",
          userId: "cust-author",
          status: "PENDING",
          rating: 4,
          comment: "Pending branch 1 review",
        });
        await setDoc(doc(ctx.firestore(), "reviews", "rev-m2-pending"), {
          merchantId: "other-merchant-2",
          userId: "cust-other",
          status: "PENDING",
          rating: 2,
          comment: "Pending branch 2 review",
        });
        await setDoc(doc(ctx.firestore(), "reviews", "rev-m1-approved"), {
          merchantId: "demo-merchant-1",
          userId: "cust-author",
          status: "APPROVED",
          rating: 5,
          comment: "Public approved review",
        });
      });

      const anon = testEnv.unauthenticatedContext().firestore();
      const author = testEnv.authenticatedContext("cust-author", {}).firestore();
      const otherCustomer = testEnv.authenticatedContext("cust-random", {}).firestore();
      const hotelM1 = testEnv
        .authenticatedContext("hotel-1", { hotel_admin: true, merchantId: "demo-merchant-1" })
        .firestore();
      const staffM1 = testEnv
        .authenticatedContext("staff-1", { merchant_staff: true, merchantId: "demo-merchant-1" })
        .firestore();
      const hotelM2 = testEnv
        .authenticatedContext("hotel-2", { hotel_admin: true, merchantId: "other-merchant-2" })
        .firestore();
      const staffM2 = testEnv
        .authenticatedContext("staff-2", { merchant_staff: true, merchantId: "other-merchant-2" })
        .firestore();
      const missingScopeHotel = testEnv
        .authenticatedContext("hotel-missing", { hotel_admin: true })
        .firestore();
      const paddedScopeStaff = testEnv
        .authenticatedContext("staff-padded", {
          merchant_staff: true,
          merchantId: " demo-merchant-1 ",
        })
        .firestore();
      const superAdmin = testEnv
        .authenticatedContext("super-1", { super_admin: true })
        .firestore();
      const supportAgent = testEnv
        .authenticatedContext("support-1", { support_agent: true })
        .firestore();

      // 1 & 2. Matching valid merchant scope hotel_admin & merchant_staff CAN read branch pending reviews
      await assertSucceeds(getDoc(doc(hotelM1, "reviews", "rev-m1-pending")));
      await assertSucceeds(getDoc(doc(staffM1, "reviews", "rev-m1-pending")));

      // 3 & 4. Cross-merchant hotel_admin & merchant_staff DENIED
      await assertFails(getDoc(doc(hotelM1, "reviews", "rev-m2-pending")));
      await assertFails(getDoc(doc(staffM1, "reviews", "rev-m2-pending")));
      await assertFails(getDoc(doc(hotelM2, "reviews", "rev-m1-pending")));
      await assertFails(getDoc(doc(staffM2, "reviews", "rev-m1-pending")));

      // 5. Missing or whitespace-padded merchant scope DENIED
      await assertFails(getDoc(doc(missingScopeHotel, "reviews", "rev-m1-pending")));
      await assertFails(getDoc(doc(paddedScopeStaff, "reviews", "rev-m1-pending")));

      // 6. Super Admin & Support Agent preserved across branches
      await assertSucceeds(getDoc(doc(superAdmin, "reviews", "rev-m1-pending")));
      await assertSucceeds(getDoc(doc(superAdmin, "reviews", "rev-m2-pending")));
      await assertSucceeds(getDoc(doc(supportAgent, "reviews", "rev-m1-pending")));

      // 7. Public APPROVED review & customer own pending review preserved; stranger pending denied
      await assertSucceeds(getDoc(doc(anon, "reviews", "rev-m1-approved")));
      await assertSucceeds(getDoc(doc(otherCustomer, "reviews", "rev-m1-approved")));
      await assertSucceeds(getDoc(doc(author, "reviews", "rev-m1-pending")));
      await assertFails(getDoc(doc(anon, "reviews", "rev-m1-pending")));
      await assertFails(getDoc(doc(otherCustomer, "reviews", "rev-m1-pending")));
    });
  });
});
