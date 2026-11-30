import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FROZEN_EXPIRY_DAYS,
  appendStockBatch,
  computeDefaultExpiryAt,
  consumeStockBatchesForSale,
  createStockBatch,
  formatStockWithUnits,
  getExpiryStatus,
  normalizePackSize,
  previewStockBatchesForSale,
  reconcileStockBatchesOnManualEdit,
  restoreStockBatchesFromSale,
} from "./batchUtils";
import {
  doesCloudflareEventMatchClient,
  shouldDisplayInAppBroadcast,
} from "./cloudflareEvents";
import {
  filterEventsForClient,
  looksLikeRomanizedIndicSpeech,
  normalizeServerEvent,
} from "../../cloudflare-worker/buzz-ai.mjs";

describe("v1.4.0 Batch, Lot, Packet Unit & 7-Day Expiry System", () => {
  it("converts packet units accurately (10 pkt × 10 pcs = 100 pcs) and formats leftovers", () => {
    assert.equal(normalizePackSize("packet", 10), 10);
    const exactPackets = formatStockWithUnits(100, "packet", 10);
    assert.equal(exactPackets.packets, 10);
    assert.equal(exactPackets.loosePieces, 0);
    assert.equal(exactPackets.primary, "10 pkt");
    assert.equal(exactPackets.secondary, "100 pcs total");
    assert.equal(exactPackets.compactPos, "10 pkt (100)");

    const partial = formatStockWithUnits(25, "packet", 10);
    assert.equal(partial.packets, 2);
    assert.equal(partial.loosePieces, 5);
    assert.equal(partial.primary, "2 pkt + 5 pcs");
    assert.equal(partial.compactPos, "2p+5 left");
  });

  it("defaults frozen expiry to addedAt + 10 days, supports custom expiry dates on other categories, and computes urgency tones", () => {
    assert.equal(DEFAULT_FROZEN_EXPIRY_DAYS, 10);
    const addedAt = Date.UTC(2026, 10, 1, 9, 0, 0);
    const expiresAt = computeDefaultExpiryAt(addedAt, DEFAULT_FROZEN_EXPIRY_DAYS);
    assert.equal(Math.round((expiresAt - addedAt) / 86400000), 10);

    const safeStatus = getExpiryStatus(expiresAt, addedAt + 2 * 86400000);
    assert.equal(safeStatus.tone, "emerald");
    assert.equal(safeStatus.daysLeft, 8);

    const warnStatus = getExpiryStatus(expiresAt, addedAt + 8 * 86400000);
    assert.equal(warnStatus.tone, "amber");
    assert.equal(warnStatus.daysLeft, 2);

    const expiredStatus = getExpiryStatus(expiresAt, addedAt + 12 * 86400000);
    assert.equal(expiredStatus.tone, "red");
    assert.equal(expiredStatus.isExpired, true);

    const frozenAutoBatch = createStockBatch({
      productName: "Roll Base",
      qtyPieces: 100,
      isFrozen: true,
      addedAt,
    });
    assert.ok(frozenAutoBatch.expiresAt && frozenAutoBatch.expiresAt > addedAt);
    assert.equal(getExpiryStatus(frozenAutoBatch.expiresAt, addedAt).daysLeft, 10);

    const freshCustomExp = computeDefaultExpiryAt(addedAt, 21);
    const freshCustomBatch = createStockBatch({
      productName: "Paneer",
      qtyPieces: 20,
      isFrozen: false,
      addedAt,
      expiresAt: freshCustomExp,
    });
    assert.equal(getExpiryStatus(freshCustomBatch.expiresAt, addedAt).daysLeft, 21);

    const freshNoExpBatch = createStockBatch({
      productName: "Cold Coffee",
      qtyPieces: 20,
      isFrozen: false,
      addedAt,
    });
    assert.equal(freshNoExpBatch.expiresAt, undefined);
  });

  it("consumes and restores FIFO lot batches across categories accurately", () => {
    const day1 = Date.UTC(2026, 10, 1, 8, 0, 0);
    const day3 = Date.UTC(2026, 10, 3, 8, 0, 0);

    const lot1 = createStockBatch({
      productName: "Kachori",
      qtyPieces: 30,
      packSize: 10,
      packetCount: 3,
      lotNumber: "LOT-01",
      addedAt: day1,
      expiresAt: computeDefaultExpiryAt(day1, 7),
    });

    const lot2 = createStockBatch({
      productName: "Kachori",
      qtyPieces: 50,
      packSize: 10,
      packetCount: 5,
      lotNumber: "LOT-02",
      addedAt: day3,
      expiresAt: computeDefaultExpiryAt(day3, 7),
    });

    const afterRestock = appendStockBatch([lot1], lot2);
    assert.equal(afterRestock.length, 2);

    const productWith2Lots = {
      id: "kachori_1",
      name: "Kachori",
      stock: 80,
      category: "fresh",
      unitMode: "packet" as const,
      packSize: 10,
      trackBatches: true,
      stockBatches: afterRestock,
    };

    // Selling 45 pcs takes all 30 pcs of LOT-01 plus 15 pcs of LOT-02
    const preview = previewStockBatchesForSale(productWith2Lots, 45);
    assert.equal(preview.length, 2);
    assert.deepEqual(
      preview.map((s) => ({ lot: s.lotNumber, qty: s.qty })),
      [
        { lot: "LOT-01", qty: 30 },
        { lot: "LOT-02", qty: 15 },
      ]
    );

    const consumed = consumeStockBatchesForSale(productWith2Lots, 45);
    assert.equal(consumed.batchesUsed.length, 2);
    assert.equal(consumed.updatedStockBatches.length, 1);
    assert.equal(consumed.updatedStockBatches[0].lotNumber, "LOT-02");
    assert.equal(consumed.updatedStockBatches[0].remainingQty, 35);

    // Deleting the bill restores 30 pcs back to LOT-01 and 15 pcs back to LOT-02
    const restored = restoreStockBatchesFromSale(
      { ...productWith2Lots, stock: 35, stockBatches: consumed.updatedStockBatches },
      45,
      consumed.batchesUsed
    );
    const lot1Restored = restored.find((b) => b.lotNumber === "LOT-01");
    const lot2Restored = restored.find((b) => b.lotNumber === "LOT-02");
    assert.equal(lot1Restored?.remainingQty, 30);
    assert.equal(lot2Restored?.remainingQty, 50);

    // Manual edit reconciliation keeps total remaining qty equal to nextStock
    const adjusted = reconcileStockBatchesOnManualEdit(
      { ...productWith2Lots, stock: 80, stockBatches: restored },
      80,
      95
    );
    const totalRemaining = adjusted.reduce((sum, b) => sum + (b.remainingQty || 0), 0);
    assert.equal(totalRemaining, 95);
  });
});

describe("v1.4.0 Strict Notification Role & Audience Isolation & Bengali ASR Guard", () => {
  it("prevents admin-only events from reaching normal users and user-only events from reaching admins", () => {
    const rawEvents = [
      normalizeServerEvent({ id: "sec_1", kind: "security", title: "Sec", body: "Lock", timestamp: 1000 }, 1000),
      normalizeServerEvent({ id: "dig_1", kind: "digest", title: "Digest", body: "Z-Report", timestamp: 1001 }, 1001),
      normalizeServerEvent({ id: "bak_1", kind: "backup", title: "Backup", body: "Done", timestamp: 1002 }, 1002),
      normalizeServerEvent({ id: "buy_1", kind: "buy_cost_reminder", title: "Buy Cost", body: "Set", timestamp: 1003 }, 1003),
      normalizeServerEvent({ id: "bc_admin", kind: "broadcast", title: "Admins Only", body: "A", targetAudience: "admins", sourceUid: "u_sender", sourceDeviceId: "dev_sender", timestamp: 1004 }, 1004),
      normalizeServerEvent({ id: "bc_user", kind: "broadcast", title: "Users Only", body: "U", targetAudience: "users", sourceUid: "u_sender", sourceDeviceId: "dev_sender", timestamp: 1005 }, 1005),
      normalizeServerEvent({ id: "bc_all", kind: "broadcast", title: "Everyone", body: "All", targetAudience: "all", sourceUid: "u_sender", sourceDeviceId: "dev_sender", timestamp: 1006 }, 1006),
      normalizeServerEvent({ id: "exp_1", kind: "expiry_reminder", title: "Expiry", body: "Soon", targetAudience: "all", timestamp: 1007 }, 1007),
    ]
      .filter(Boolean)
      .map((ev, idx) => ({ ...ev!, cursor: idx + 10 }));

    const normalUserIds = filterEventsForClient(rawEvents, {
      uid: "u_normal",
      role: "user",
      isRealAdmin: true,
      deviceId: "dev_normal",
      since: 0,
    }).map((e: any) => e.id);
    assert.deepEqual(normalUserIds, ["bc_user", "bc_all", "exp_1"]);

    const realAdminIds = filterEventsForClient(rawEvents, {
      uid: "u_sender",
      role: "superadmin",
      isRealAdmin: true,
      deviceId: "dev_admin_phone2",
      since: 0,
    }).map((e: any) => e.id);
    assert.equal(realAdminIds.includes("bc_user"), false);
    assert.equal(realAdminIds.includes("bc_admin"), true);
    assert.equal(realAdminIds.includes("dig_1"), true);
    assert.equal(realAdminIds.includes("buy_1"), true);

    const senderDeviceIds = filterEventsForClient(rawEvents, {
      uid: "u_sender",
      role: "superadmin",
      isRealAdmin: true,
      deviceId: "dev_sender",
      since: 0,
    }).map((e: any) => e.id);
    assert.equal(senderDeviceIds.includes("bc_all"), false);

    const adminBcast = rawEvents.find((e: any) => e.id === "bc_admin")!;
    const userBcast = rawEvents.find((e: any) => e.id === "bc_user")!;
    assert.equal(
      doesCloudflareEventMatchClient(adminBcast as any, {
        uid: "u_normal",
        isAdmin: false,
        isRealAdmin: false,
        deviceId: "dev_normal",
      }),
      false
    );
    assert.equal(
      doesCloudflareEventMatchClient(userBcast as any, {
        uid: "u_admin",
        isAdmin: true,
        isRealAdmin: true,
        deviceId: "dev_admin2",
      }),
      false
    );
  });

  it("flags romanized Bengali/Hindi phonetic outputs for native script retry while allowing proper Bengali & English", () => {
    assert.equal(looksLikeRomanizedIndicSpeech("ajke koto taka bikri hoyeche"), true);
    assert.equal(looksLikeRomanizedIndicSpeech("kachori er stock add koro amake dekhao"), true);
    assert.equal(looksLikeRomanizedIndicSpeech("আজকে কত টাকা বিক্রি হয়েছে"), false);
    assert.equal(looksLikeRomanizedIndicSpeech("কচুরির 10 টা stock add করো"), false);
    assert.equal(looksLikeRomanizedIndicSpeech("Add 10 packets of kachori stock"), false);
  });

  it("delivers in-app broadcasts to second devices on the same admin account while isolating originator and role targets", () => {
    const now = 1796022000000;
    const broadcastAll = {
      timestamp: now - 5000,
      targetAudience: "all",
      senderUid: "admin_uid_1",
      senderDeviceId: "dev_phone_1",
      acknowledgedBy: [],
      acknowledgedDevices: ["dev_phone_1"],
    };

    // Originating device never sees its own broadcast
    assert.equal(
      shouldDisplayInAppBroadcast(broadcastAll, {
        uid: "admin_uid_1",
        deviceId: "dev_phone_1",
        isAdmin: true,
        isRealAdmin: true,
        now,
      }),
      false
    );

    // Second phone logged into the SAME admin UID still receives the broadcast
    assert.equal(
      shouldDisplayInAppBroadcast(broadcastAll, {
        uid: "admin_uid_1",
        deviceId: "dev_phone_2",
        isAdmin: true,
        isRealAdmin: true,
        now,
      }),
      true
    );

    // Dismissing on dev_phone_2 hides it only on dev_phone_2, not dev_phone_3
    const dismissedOnPhone2 = {
      ...broadcastAll,
      acknowledgedDevices: ["dev_phone_1", "dev_phone_2"],
    };
    assert.equal(
      shouldDisplayInAppBroadcast(dismissedOnPhone2, {
        uid: "admin_uid_1",
        deviceId: "dev_phone_2",
        isAdmin: true,
        isRealAdmin: true,
        now,
      }),
      false
    );
    assert.equal(
      shouldDisplayInAppBroadcast(dismissedOnPhone2, {
        uid: "admin_uid_1",
        deviceId: "dev_phone_3",
        isAdmin: true,
        isRealAdmin: true,
        now,
      }),
      true
    );

    // Audience targeting remains strict for admins vs normal users
    const adminsOnly = { ...broadcastAll, targetAudience: "admins" };
    const usersOnly = { ...broadcastAll, targetAudience: "users" };
    assert.equal(
      shouldDisplayInAppBroadcast(adminsOnly, {
        uid: "user_uid",
        deviceId: "dev_user",
        isAdmin: false,
        isRealAdmin: false,
        now,
      }),
      false
    );
    assert.equal(
      shouldDisplayInAppBroadcast(usersOnly, {
        uid: "admin_uid_1",
        deviceId: "dev_phone_2",
        isAdmin: true,
        isRealAdmin: true,
        now,
      }),
      false
    );
  });
});
