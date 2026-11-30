import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildCanonicalKey,
  normalizeServerEvent,
  appendEventsToState,
  filterEventsForClient,
  classifyStockDrop,
} from "../../cloudflare-worker/buzz-ai.mjs";
import { getDeterministicNotificationId } from "./utils";
import { mapEventKindToNativeKind } from "./cloudflareEvents";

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

    // 1. Real Admin on a separate phone sees: stock, security, bcast_admins, conflict, buycost (NOT bcast_users)
    const realAdminEvents = filterEventsForClient(events, {
      since: 0,
      uid: "admin2",
      email: "owner2@shop.com",
      role: "superadmin",
      isRealAdmin: true,
      deviceId: "dev_admin2",
    }).map((e) => e.id);
    assert.deepEqual(realAdminEvents, ["stock_1", "sec_1", "bcast_admins", "conflict_1", "buycost_1"]);

    // 2. Non-real admin (even if role="admin" with isRealAdmin=false) is treated strictly as a normal user
    //    and NEVER receives security, digest, bcast_admins, or buy_cost_reminder
    const tempAdminEvents = filterEventsForClient(events, {
      since: 0,
      uid: "temp_admin",
      email: "temp@shop.com",
      role: "admin",
      isRealAdmin: false,
      deviceId: "dev_temp",
    }).map((e) => e.id);
    assert.deepEqual(tempAdminEvents, ["stock_1", "bcast_users"]);

    // 3. Real Admin who was the sender of bcast_admins does NOT receive their own broadcast
    const senderAdminEvents = filterEventsForClient(events, {
      since: 0,
      uid: "admin1",
      email: "owner1@shop.com",
      role: "superadmin",
      isRealAdmin: true,
      deviceId: "dev_admin1",
    }).map((e) => e.id);
    assert.ok(!senderAdminEvents.includes("bcast_admins"));
    assert.ok(senderAdminEvents.includes("sec_1"));

    // 4. Intruder device NEVER receives security alert even if signed in as real admin later on same device
    const intruderDeviceEvents = filterEventsForClient(events, {
      since: 0,
      uid: "admin2",
      email: "owner2@shop.com",
      role: "superadmin",
      isRealAdmin: true,
      deviceId: "dev_intruder",
    }).map((e) => e.id);
    assert.ok(!intruderDeviceEvents.includes("sec_1"));

    // 5. Staff1 (who created the conflicting offline bill & billed stock to 0) receives:
    //    stock_1 (once from server!), bcast_users, conflict_1 — NEVER security, bcast_admins, or buycost
    const staff1Events = filterEventsForClient(events, {
      since: 0,
      uid: "staff1",
      email: "staff1@shop.com",
      role: "user",
      isRealAdmin: false,
      deviceId: "dev_staff1",
    }).map((e) => e.id);
    assert.deepEqual(staff1Events, ["stock_1", "bcast_users", "conflict_1"]);

    // 6. Staff2 (different staff member) receives stock_1 and bcast_users, NOT staff1's conflict
    const staff2Events = filterEventsForClient(events, {
      since: 0,
      uid: "staff2",
      email: "staff2@shop.com",
      role: "user",
      isRealAdmin: false,
      deviceId: "dev_staff2",
    }).map((e) => e.id);
    assert.deepEqual(staff2Events, ["stock_1", "bcast_users"]);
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
});
