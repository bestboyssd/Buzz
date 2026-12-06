import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildCanonicalKey,
  normalizeServerEvent,
  appendEventsToState,
  acknowledgeEventsInState,
  filterEventsForClient,
  pruneRestockedStockEvents,
  classifyStockDrop,
} from "../../cloudflare-worker/buzz-ai.mjs";
import { getDeterministicNotificationId } from "./utils";
import {
  mapEventKindToNativeKind,
  shouldDisplayInAppBroadcast,
  isStaleOrRestockedStockEvent,
  isAcknowledgedByAccount,
  evolveEventBatch,
} from "./cloudflareEvents";

describe("Server-side Notification Hub (Cloudflare BuzzNotificationHub)", () => {
  it("normalizes canonical keys identically across stock, broadcast, security, conflict, digest, and reminders", () => {
    assert.equal(
      buildCanonicalKey("stock", { severity: "out_of_stock", productId: "p1", stock: 0 }),
      "stock_canonical_out_of_stock_p1_0"
    );
    assert.equal(
      buildCanonicalKey("broadcast", { canonicalKey: "broadcast_1700000000000", timestamp: 1700000000000 }),
      "admin_broadcast_1700000000000"
    );
    assert.equal(
      buildCanonicalKey("security", { id: "sec_42", canonicalKey: "sec_42" }),
      "security_alert_sec_42"
    );
    assert.equal(
      buildCanonicalKey("conflict", { id: "conflict_bill_9", canonicalKey: "conflict_bill_9" }),
      "offline_conflict_conflict_bill_9"
    );
    assert.equal(
      buildCanonicalKey("digest", { canonicalKey: "daily_digest_2026-11-29" }),
      "daily_digest_2026-11-29"
    );
    assert.equal(
      buildCanonicalKey("stock_reminder", { canonicalKey: "daily_stock_reminder_2026-11-29" }),
      "daily_stock_reminder_2026-11-29"
    );
    assert.equal(
      buildCanonicalKey("buy_cost_reminder", { canonicalKey: "unset_buy_cost_2026-11-29" }),
      "unset_buy_cost_2026-11-29"
    );
  });

  it("deduplicates simultaneous checkout + publish calls for the same stock drop into ONE single event", () => {
    const now = 1700000000000;
    const store = { lastCursor: 0, events: [] };

    const fromAtomicCheckout = {
      id: "stock_out_of_stock_p1_0_1700000000000",
      kind: "stock",
      severity: "out_of_stock",
      title: "🚫 Out of Stock Alert",
      body: '"Amul Milk" just ran out of stock (0 left)!',
      canonicalKey: "stock_canonical_out_of_stock_p1_0",
      productId: "p1",
      productName: "Amul Milk",
      stock: 0,
      sourceUid: "u1",
      sourceDeviceId: "dev_A",
      timestamp: now,
    };

    const fromClientPublish = {
      ...fromAtomicCheckout,
      id: "stock_out_of_stock_p1_0_1700000000250", // different event ID, same canonicalKey
      timestamp: now + 250,
    };

    const first = appendEventsToState(store, [fromAtomicCheckout], now);
    assert.equal(first.added.length, 1);
    assert.equal(first.duplicatesSkipped.length, 0);

    const second = appendEventsToState(first.nextStore, [fromClientPublish], now + 250);
    assert.equal(second.added.length, 0);
    assert.equal(second.duplicatesSkipped.length, 1);
    assert.equal(second.nextStore.events.length, 1);

    // After the 3-minute stock TTL expires (e.g., item was restocked and sold out again), it SHOULD alert again
    const later = appendEventsToState(
      second.nextStore,
      [{ ...fromAtomicCheckout, id: "stock_later", timestamp: now + 4 * 60 * 1000 }],
      now + 4 * 60 * 1000
    );
    assert.equal(later.added.length, 1);
    // And the older buffered stock event for p1 is superseded so only 1 remains
    assert.equal(later.nextStore.events.length, 1);
  });

  it("deduplicates broadcasts, security alerts, and daily reminders for a full 24 hours", () => {
    const now = 1700000000000;
    let store = { lastCursor: 0, events: [] };

    const broadcast = {
      id: "broadcast_1700000000000",
      kind: "broadcast",
      title: "Store Notice",
      body: "Closing at 10 PM today",
      sourceUid: "admin1",
      sourceDeviceId: "dev_admin",
      timestamp: now,
    };

    const r1 = appendEventsToState(store, [broadcast], now);
    assert.equal(r1.added.length, 1);
    assert.equal(r1.added[0].title, "🔔 Store Notice");
    assert.equal(r1.added[0].canonicalKey, "admin_broadcast_1700000000000");

    // Retry 10 minutes later with a different ID but same timestamp -> MUST be skipped
    const r2 = appendEventsToState(
      r1.nextStore,
      [{ ...broadcast, id: "broadcast_retry_2" }],
      now + 10 * 60 * 1000
    );
    assert.equal(r2.added.length, 0);
    assert.equal(r2.duplicatesSkipped.length, 1);
  });

  it("enforces strict server-side audience and sender/originator rules for every event kind", () => {
    const now = 1700000000000;
    const { nextStore } = appendEventsToState(
      { lastCursor: 0, events: [] },
      [
        {
          id: "stock_1",
          kind: "stock",
          severity: "out_of_stock",
          title: "🚫 Out of Stock Alert",
          body: "Bread is out of stock",
          productId: "p_bread",
          stock: 0,
          sourceUid: "staff1",
          sourceDeviceId: "dev_staff1",
          timestamp: now,
        },
        {
          id: "sec_1",
          kind: "security",
          title: "🚨 Security Alert",
          body: "Non-Admin unlocked Admin Panel",
          sourceUid: "intruder1",
          sourceEmail: "intruder@shop.com",
          sourceDeviceId: "dev_intruder",
          timestamp: now + 1,
        },
        {
          id: "bcast_admins",
          kind: "broadcast",
          title: "Admins Only",
          body: "Check cash drawer",
          targetAudience: "admins",
          sourceUid: "admin1",
          sourceDeviceId: "dev_admin1",
          timestamp: now + 2,
        },
        {
          id: "bcast_users",
          kind: "broadcast",
          title: "Staff Only",
          body: "New shift schedule",
          targetAudience: "users",
          sourceUid: "admin1",
          sourceDeviceId: "dev_admin1",
          timestamp: now + 3,
        },
        {
          id: "conflict_1",
          kind: "conflict",
          title: "⚠️ Offline Bill Stock Conflict",
          body: "Bill #12345 failed",
          targetUid: "staff1",
          sourceUid: "staff1",
          sourceDeviceId: "dev_staff1",
          timestamp: now + 4,
        },
        {
          id: "buycost_1",
          kind: "buy_cost_reminder",
          title: "💰 Buy Cost Pending",
          body: "1 product missing buy cost",
          canonicalKey: "unset_buy_cost_2026-11-29",
          timestamp: now + 5,
        },
      ],
      now
    );

    const events = nextStore.events;

    // 0. Fresh install / new user initial seed (since=0) returns EMPTY array to prevent notification shower
    assert.deepEqual(
      filterEventsForClient(
        events,
        {
          since: 0,
          uid: "new_user",
          email: "new@shop.com",
          role: "user",
          isRealAdmin: false,
          deviceId: "dev_new",
        },
        now + 10
      ),
      []
    );

    // 1. Real Admin on a separate phone sees: stock, security, bcast_admins, conflict, buycost (NOT bcast_users)
    const realAdminEvents = filterEventsForClient(
      events,
      {
        since: 1,
        uid: "admin2",
        email: "owner2@shop.com",
        role: "superadmin",
        isRealAdmin: true,
        deviceId: "dev_admin2",
      },
      now + 10
    ).map((e) => e.id);
    assert.deepEqual(realAdminEvents, ["stock_1", "sec_1", "bcast_admins", "conflict_1", "buycost_1"]);

    // 2. Non-real admin (even if role="admin" with isRealAdmin=false) is treated strictly as a normal user
    //    and NEVER receives security, digest, bcast_admins, or buy_cost_reminder
    const tempAdminEvents = filterEventsForClient(
      events,
      {
        since: 1,
        uid: "temp_admin",
        email: "temp@shop.com",
        role: "admin",
        isRealAdmin: false,
        deviceId: "dev_temp",
      },
      now + 10
    ).map((e) => e.id);
    assert.deepEqual(tempAdminEvents, ["stock_1", "bcast_users"]);

    // 3. Real Admin who was the sender of bcast_admins does NOT receive their own broadcast
    const senderAdminEvents = filterEventsForClient(
      events,
      {
        since: 1,
        uid: "admin1",
        email: "owner1@shop.com",
        role: "superadmin",
        isRealAdmin: true,
        deviceId: "dev_admin1",
      },
      now + 10
    ).map((e) => e.id);
    assert.ok(!senderAdminEvents.includes("bcast_admins"));
    assert.ok(senderAdminEvents.includes("sec_1"));

    // 4. Intruder device NEVER receives security alert even if signed in as real admin later on same device
    const intruderDeviceEvents = filterEventsForClient(
      events,
      {
        since: 1,
        uid: "admin2",
        email: "owner2@shop.com",
        role: "superadmin",
        isRealAdmin: true,
        deviceId: "dev_intruder",
      },
      now + 10
    ).map((e) => e.id);
    assert.ok(!intruderDeviceEvents.includes("sec_1"));

    // 5. Staff1 (normal user) receives ONLY stock_1 and bcast_users — NEVER conflict_1, security, bcast_admins, or buycost
    const staff1Events = filterEventsForClient(
      events,
      {
        since: 1,
        uid: "staff1",
        email: "staff1@shop.com",
        role: "user",
        isRealAdmin: false,
        deviceId: "dev_staff1",
      },
      now + 10
    ).map((e) => e.id);
    assert.deepEqual(staff1Events, ["stock_1", "bcast_users"]);

    // 6. Staff2 (different staff member) receives stock_1 and bcast_users, NOT staff1's conflict
    const staff2Events = filterEventsForClient(
      events,
      {
        since: 1,
        uid: "staff2",
        email: "staff2@shop.com",
        role: "user",
        isRealAdmin: false,
        deviceId: "dev_staff2",
      },
      now + 10
    ).map((e) => e.id);
    assert.deepEqual(staff2Events, ["stock_1", "bcast_users"]);

    // 7. After 1 day (24 hours), ALL events automatically expire and disappear from server pulls
    const afterOneDay = filterEventsForClient(
      events,
      {
        since: 1,
        uid: "admin2",
        email: "owner2@shop.com",
        role: "superadmin",
        isRealAdmin: true,
        deviceId: "dev_admin2",
      },
      now + 24 * 60 * 60 * 1000 + 100
    );
    assert.deepEqual(afterOneDay, []);
  });

  it("prunes stale Out-of-Stock alerts when a product (like Luchi) has already been restocked", () => {
    const now = 1700000000000;
    const events = [
      {
        id: "stock_luchi_0",
        kind: "stock",
        severity: "out_of_stock",
        title: "🚫 Out of Stock Alert",
        body: '"Luchi" just ran out of stock (0 left)!',
        productId: "prod_luchi",
        productName: "Luchi",
        stock: 0,
        timestamp: now,
        cursor: now,
      },
      {
        id: "bcast_1",
        kind: "broadcast",
        title: "🔔 Shop Update",
        body: "Luchi restocked!",
        timestamp: now,
        cursor: now + 1,
      },
    ];

    const pruned = pruneRestockedStockEvents(
      events,
      [{ id: "prod_luchi", name: "Luchi", stock: 25 }],
      now + 1000
    );
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0].id, "bcast_1");

    // Client-side guard also suppresses stale out-of-stock events when local catalog shows Luchi is in stock
    (globalThis as any).localStorage = {
      getItem(k: string) {
        if (k === "local_products_fallback") {
          return JSON.stringify([{ id: "prod_luchi", name: "Luchi", stock: 25 }]);
        }
        return null;
      },
    };
    assert.equal(
      isStaleOrRestockedStockEvent({
        id: "stock_luchi_0",
        kind: "stock",
        severity: "out_of_stock",
        title: "🚫 Out of Stock Alert",
        body: '"Luchi" just ran out of stock (0 left)!',
        productId: "prod_luchi",
        productName: "Luchi",
        stock: 0,
        timestamp: Date.now(),
      }),
      true
    );
  });

  it("suppresses in-app broadcast modal after 24 hours, on new user signup, or after reinstall when already acknowledged", () => {
    const now = Date.now();
    // 1. Broadcast older than 24 hours -> automatically gone
    assert.equal(
      shouldDisplayInAppBroadcast(
        {
          timestamp: now - 25 * 60 * 60 * 1000,
          targetAudience: "all",
        },
        {
          uid: "u1",
          deviceId: "dev_reinstalled",
          isAdmin: false,
          dismissedTs: 0,
          now,
        }
      ),
      false
    );

    // 2. Broadcast already acknowledged by user uid on previous install -> suppressed on reinstall
    assert.equal(
      shouldDisplayInAppBroadcast(
        {
          timestamp: now - 60 * 1000,
          targetAudience: "all",
          acknowledgedBy: ["u1"],
        },
        {
          uid: "u1",
          deviceId: "dev_new_phone",
          isAdmin: false,
          dismissedTs: 0,
          now,
        }
      ),
      false
    );

    // 3. New user created AFTER the broadcast was sent -> suppressed
    assert.equal(
      shouldDisplayInAppBroadcast(
        {
          timestamp: now - 10 * 60 * 1000,
          targetAudience: "all",
        },
        {
          uid: "new_u2",
          deviceId: "dev_u2",
          isAdmin: false,
          dismissedTs: 0,
          userCreatedAt: now - 2 * 60 * 1000,
          now,
        }
      ),
      false
    );
  });

  it("maps digest and reminder kinds distinctly without overwriting broadcast timestamps", () => {
    assert.equal(mapEventKindToNativeKind("digest"), "digest");
    assert.equal(mapEventKindToNativeKind("stock_reminder"), "reminder");
    assert.equal(mapEventKindToNativeKind("buy_cost_reminder"), "reminder");
    assert.equal(mapEventKindToNativeKind("broadcast"), "broadcast");
    assert.equal(mapEventKindToNativeKind("security"), "security");
    assert.equal(mapEventKindToNativeKind("conflict"), "conflict");
    assert.equal(mapEventKindToNativeKind("stock"), "stock");
  });

  it("matches deterministic notification IDs between server canonical keys and client/Android IDs", () => {
    const ev = normalizeServerEvent(
      {
        id: "stock_out_of_stock_p1_0_1",
        kind: "stock",
        severity: "out_of_stock",
        title: "Out of Stock",
        body: "Item out",
        productId: "p1",
        stock: 0,
      },
      1700000000000
    );
    assert.equal(ev.canonicalKey, "stock_canonical_out_of_stock_p1_0");
    assert.equal(getDeterministicNotificationId(ev.canonicalKey), 141217742);
    assert.equal(classifyStockDrop(5, 0), "out_of_stock");
  });

  it("acknowledging an alert on one device (PC) suppresses it on all other devices (2 phones) of the SAME account even with different UIDs, while a DIFFERENT account still receives it", () => {
    const now = 1700000000000;
    const { nextStore } = appendEventsToState(
      { lastCursor: 0, events: [] },
      [
        {
          id: "sec_lockout_99",
          kind: "security",
          title: "🚨 Security Alert: Failed PIN Lockout",
          body: "Someone entered 3 wrong PIN attempts",
          canonicalKey: "security_alert_sec_lockout_99",
          sourceUid: "intruder_uid",
          sourceEmail: "intruder@shop.com",
          sourceDeviceId: "dev_intruder",
          timestamp: now,
        },
        {
          id: "bcast_all_99",
          kind: "broadcast",
          title: "🔔 Important Update",
          body: "Please check inventory",
          canonicalKey: "admin_broadcast_1700000000000",
          targetAudience: "all",
          sourceUid: "sender_admin",
          sourceDeviceId: "dev_sender",
          timestamp: now + 1,
        },
      ],
      now
    );

    // Suppose Owner signs into 1 PC (Web Auth -> uid_pc_web) and 2 Phones (Android Auth -> uid_phone_android)
    // with the SAME Google email: suman.das.199972@gmail.com
    const ownerEmail = "suman.das.199972@gmail.com";
    const ownerPcUid = "uid_pc_web_tidy_byte";
    const ownerPhoneUid = "uid_phone_android_buzz_8521";

    // And a second admin account is signed in with a DIFFERENT Google email
    const otherAdminEmail = "second.admin@gmail.com";
    const otherAdminUid = "uid_second_admin";

    // Before acknowledging: PC, Phone 1, Phone 2, and Second Admin all see both alerts
    assert.equal(
      filterEventsForClient(
        nextStore.events,
        { since: 1, uid: ownerPcUid, email: ownerEmail, isRealAdmin: true, deviceId: "dev_pc" },
        now + 10
      ).length,
      2
    );
    assert.equal(
      filterEventsForClient(
        nextStore.events,
        { since: 1, uid: ownerPhoneUid, email: ownerEmail, isRealAdmin: true, deviceId: "dev_phone_1" },
        now + 10
      ).length,
      2
    );

    // Owner acknowledges the security alert AND broadcast on their PC (uid_pc_web_tidy_byte)
    const ack1 = acknowledgeEventsInState(
      nextStore,
      {
        kind: "security",
        eventId: "sec_lockout_99",
        canonicalKey: "security_alert_sec_lockout_99",
        uid: ownerPcUid,
        email: ownerEmail,
        timestamp: now,
      },
      now + 20
    );
    const ack2 = acknowledgeEventsInState(
      ack1.nextStore,
      {
        kind: "broadcast",
        eventId: "bcast_all_99",
        canonicalKey: "admin_broadcast_1700000000000",
        uid: ownerPcUid,
        email: ownerEmail,
        timestamp: now + 1,
      },
      now + 25
    );

    const updatedEvents = ack2.nextStore.events;

    // Now Phone 1 and Phone 2 (which have a DIFFERENT Firebase UID `ownerPhoneUid`, but the SAME `ownerEmail`)
    // must NOT receive those acknowledged alerts anymore!
    assert.deepEqual(
      filterEventsForClient(
        updatedEvents,
        { since: 1, uid: ownerPhoneUid, email: ownerEmail, isRealAdmin: true, deviceId: "dev_phone_1" },
        now + 30
      ),
      []
    );
    assert.deepEqual(
      filterEventsForClient(
        updatedEvents,
        { since: 1, uid: ownerPhoneUid, email: ownerEmail, isRealAdmin: true, deviceId: "dev_phone_2" },
        now + 30
      ),
      []
    );

    // Meanwhile, the DIFFERENT account (otherAdminUid / otherAdminEmail) STILL receives both alerts
    // because it has not acknowledged them yet!
    const otherAccountEvents = filterEventsForClient(
      updatedEvents,
      {
        since: 1,
        uid: otherAdminUid,
        email: otherAdminEmail,
        role: "superadmin",
        isRealAdmin: true,
        deviceId: "dev_other_phone",
      },
      now + 30
    ).map((e) => e.id);
    assert.deepEqual(otherAccountEvents, ["sec_lockout_99", "bcast_all_99"]);

    // Also verify client-side Firestore helper `isAcknowledgedByAccount` and `shouldDisplayInAppBroadcast`
    // match across normalized email even when UID differs between PC and Phone
    const firestoreBroadcastDoc = {
      timestamp: now + 1,
      targetAudience: "all",
      acknowledgedBy: [ownerPcUid, `email:${ownerEmail}`],
      acknowledgedEmails: [ownerEmail],
    };
    assert.equal(isAcknowledgedByAccount(firestoreBroadcastDoc, ownerPhoneUid, ownerEmail), true);
    assert.equal(isAcknowledgedByAccount(firestoreBroadcastDoc, otherAdminUid, otherAdminEmail), false);

    assert.equal(
      shouldDisplayInAppBroadcast(firestoreBroadcastDoc, {
        uid: ownerPhoneUid,
        email: ownerEmail,
        deviceId: "dev_phone_1",
        isAdmin: true,
        dismissedTs: 0,
        now: now + 50,
      }),
      false
    );
    assert.equal(
      shouldDisplayInAppBroadcast(firestoreBroadcastDoc, {
        uid: otherAdminUid,
        email: otherAdminEmail,
        deviceId: "dev_other_phone",
        isAdmin: true,
        dismissedTs: 0,
        now: now + 50,
      }),
      true
    );
  });

  it("evolves offline/missed stock notifications from low_stock -> out_of_stock and clears expiry alerts when out of stock", () => {
    const now = 1700000000000;

    // 1. Offline flush / rapid transition: low_stock followed by out_of_stock for the same product
    //    must ONLY keep & emit the evolved out_of_stock alert (never both!)
    const store1 = appendEventsToState(
      { lastCursor: 0, events: [] },
      [
        {
          id: "stk_low_1",
          kind: "stock",
          severity: "low_stock",
          title: "📉 Low Stock Alert",
          body: '"Luchi" is running low (40 left).',
          productId: "p_luchi",
          productName: "Luchi",
          stock: 40,
          timestamp: now,
        },
        {
          id: "exp_luchi_1",
          kind: "expiry_reminder",
          severity: "normal",
          title: "⏰ Expiring in 3d: Luchi (40 pcs)",
          body: '40 pcs of "Luchi" will expire in 3 days.',
          productId: "p_luchi",
          productName: "Luchi",
          batchId: "batch_1",
          stock: 40,
          timestamp: now + 100,
        },
        {
          id: "stk_oos_1",
          kind: "stock",
          severity: "out_of_stock",
          title: "🚫 Out of Stock Alert",
          body: '"Luchi" just ran out of stock (0 left)!',
          productId: "p_luchi",
          productName: "Luchi",
          stock: 0,
          timestamp: now + 500,
        },
      ],
      now + 500
    );

    assert.equal(store1.added.length, 1);
    assert.equal(store1.added[0].id, "stk_oos_1");
    assert.equal(store1.nextStore.events.length, 1);
    assert.equal(store1.nextStore.events[0].severity, "out_of_stock");

    // 2. Late-arriving/stale low_stock for p_luchi while already out_of_stock must be dropped
    const delayedLow = appendEventsToState(
      store1.nextStore,
      [
        {
          id: "stk_low_delayed",
          kind: "stock",
          severity: "low_stock",
          title: "📉 Low Stock Alert",
          body: '"Luchi" is running low (45 left).',
          productId: "p_luchi",
          productName: "Luchi",
          stock: 45,
          timestamp: now + 100,
        },
      ],
      now + 600
    );
    assert.equal(delayedLow.added.length, 0);
    assert.equal(delayedLow.nextStore.events.length, 1);

    // 3. pruneRestockedStockEvents clears superseded low_stock when stock fell to <=3 or 0,
    //    AND clears expiry_reminder when live stock is 0
    const buffered = [
      {
        id: "low_p1",
        kind: "stock",
        severity: "low_stock",
        productId: "p1",
        stock: 30,
        timestamp: now,
        cursor: now,
      },
      {
        id: "exp_p1",
        kind: "expiry_reminder",
        productId: "p1",
        batchId: "b1",
        timestamp: now + 1,
        cursor: now + 1,
      },
      {
        id: "oos_p1",
        kind: "stock",
        severity: "out_of_stock",
        productId: "p1",
        stock: 0,
        timestamp: now + 2,
        cursor: now + 2,
      },
    ];
    const prunedAfterOos = pruneRestockedStockEvents(
      buffered,
      [{ id: "p1", name: "Dalpuri", category: "frozen", stock: 0, stockBatches: [{ id: "b1", remainingQty: 10 }] }],
      now + 5000
    );
    assert.deepEqual(
      prunedAfterOos.map((e: any) => e.id),
      ["oos_p1"]
    );

    // 4. Client evolveEventBatch collapses pending offline stock transitions cleanly
    const evolvedClient = evolveEventBatch([
      {
        id: "e1",
        kind: "stock",
        severity: "low_stock",
        title: "Low",
        body: "Low",
        productId: "p1",
        stock: 8,
        timestamp: now,
      },
      {
        id: "e2",
        kind: "stock",
        severity: "out_of_stock",
        title: "OOS",
        body: "OOS",
        productId: "p1",
        stock: 0,
        timestamp: now + 1000,
      },
    ]);
    assert.equal(evolvedClient.length, 1);
    assert.equal(evolvedClient[0].id, "e2");

    // 5. Client isStaleOrRestockedStockEvent treats expiry_reminder & low_stock as stale once stock is 0
    (globalThis as any).localStorage = {
      getItem(k: string) {
        if (k === "local_products_fallback") {
          return JSON.stringify([{ id: "p1", name: "Dalpuri", category: "frozen", stock: 0 }]);
        }
        return null;
      },
    };
    assert.equal(
      isStaleOrRestockedStockEvent({
        id: "low_p1",
        kind: "stock",
        severity: "low_stock",
        productId: "p1",
        stock: 40,
        timestamp: Date.now(),
      }),
      true
    );
    assert.equal(
      isStaleOrRestockedStockEvent({
        id: "exp_p1",
        kind: "expiry_reminder",
        productId: "p1",
        batchId: "b1",
        timestamp: Date.now(),
      }),
      true
    );
  });

  it("syncs foreground seenCursor across two phones of the same account without hiding future events or blocking other accounts", () => {
    const now = 1700000000000;
    const store1 = appendEventsToState(
      { lastCursor: 0, events: [] },
      [
        {
          id: "stk_1",
          kind: "stock",
          severity: "low_stock",
          title: "📉 Low Stock Alert",
          body: "Item low",
          productId: "p_a",
          stock: 5,
          timestamp: now,
        },
        {
          id: "exp_1",
          kind: "expiry_reminder",
          title: "⏰ Expiring",
          body: "Expiring",
          productId: "p_b",
          batchId: "b_b",
          timestamp: now + 1,
        },
      ],
      now + 1
    ).nextStore;

    // Phone 1 opens app and reports seenCursor = store1.lastCursor
    const seenState = acknowledgeEventsInState(
      store1,
      {
        uid: "owner_uid",
        email: "owner@shop.com",
        kind: "seen_cursor",
        seenCursor: store1.lastCursor,
      },
      now + 50
    ).nextStore;

    // Phone 2 (same email, older local cursor) opens later -> receives 0 old alerts!
    const phone2Replay = filterEventsForClient(
      seenState.events,
      { since: 1, uid: "owner_uid", email: "owner@shop.com", role: "superadmin", isRealAdmin: true, deviceId: "phone_2" },
      now + 100,
      seenState.accountAcks
    );
    assert.deepEqual(phone2Replay, []);

    // A different user account STILL receives its own events
    const brotherEvents = filterEventsForClient(
      seenState.events,
      { since: 1, uid: "brother_uid", email: "brother@shop.com", role: "superadmin", isRealAdmin: true, deviceId: "phone_bro" },
      now + 100,
      seenState.accountAcks
    );
    assert.equal(brotherEvents.length, 2);

    // A NEW alert created after seenCursor STILL delivers to Phone 1 & Phone 2
    const store2 = appendEventsToState(
      seenState,
      [
        {
          id: "stk_new",
          kind: "stock",
          severity: "out_of_stock",
          title: "🚫 Out of Stock Alert",
          body: "New OOS",
          productId: "p_c",
          stock: 0,
          timestamp: now + 500,
        },
      ],
      now + 500
    ).nextStore;

    const phone2Future = filterEventsForClient(
      store2.events,
      { since: 1, uid: "owner_uid", email: "owner@shop.com", role: "superadmin", isRealAdmin: true, deviceId: "phone_2" },
      now + 600,
      store2.accountAcks
    );
    assert.deepEqual(
      phone2Future.map((e: any) => e.id),
      ["stk_new"]
    );

    // Modal-backed alerts (broadcast, security, conflict, buy_cost_reminder) must NOT be auto-dismissed
    // by seenCursor until the user explicitly acknowledges the modal
    const storeWithModal = appendEventsToState(
      { lastCursor: 0, events: [] },
      [
        {
          id: "bcast_modal_1",
          kind: "broadcast",
          title: "🔔 Urgent Notice",
          body: "Confirm shift update",
          targetAudience: "all",
          sourceUid: "other_admin",
          sourceDeviceId: "dev_other",
          timestamp: now + 1000,
        },
        {
          id: "stk_passive_1",
          kind: "stock",
          severity: "low_stock",
          title: "📉 Low Stock",
          body: "Item low",
          productId: "p_passive",
          stock: 4,
          timestamp: now + 1001,
        },
      ],
      now + 1001
    ).nextStore;

    const afterForegroundSeen = acknowledgeEventsInState(
      storeWithModal,
      {
        uid: "owner_uid",
        email: "owner@shop.com",
        kind: "seen_cursor",
        seenCursor: storeWithModal.lastCursor,
      },
      now + 1050
    ).nextStore;

    // Phone 2 still receives the unacknowledged broadcast modal, while the passive stock alert is suppressed
    const phone2ModalCheck = filterEventsForClient(
      afterForegroundSeen.events,
      { since: 1, uid: "owner_uid", email: "owner@shop.com", role: "superadmin", isRealAdmin: true, deviceId: "phone_2" },
      now + 1100,
      afterForegroundSeen.accountAcks
    );
    assert.deepEqual(
      phone2ModalCheck.map((e: any) => e.id),
      ["bcast_modal_1"]
    );
  });
});


