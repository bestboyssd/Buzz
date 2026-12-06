import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FROZEN_EXPIRY_DAYS,
  EXPIRY_WARNING_DAYS,
  FROZEN_EXPIRY_ALERT_AFTER_DAYS,
  addStockBatchToProduct,
  buildInitialStockBatchesForProduct,
  computeDefaultExpiryAt,
  consumeStockBatchesForSale,
  createStockBatch,
  formatStockWithUnits,
  getBatchDailySummary,
  getExpiryStatus,
  normalizePackSize,
  normalizeUnitMode,
  previewStockBatchesForSale,
  reconcileStockBatchesOnManualEdit,
  restoreStockBatchesFromSale,
} from "./batchUtils";
import {
  doesCloudflareEventMatchClient,
  shouldDisplayInAppBroadcast,
} from "./cloudflareEvents";
import {
  collectBatchExpiryEvents,
  filterEventsForClient,
  looksLikeRomanizedIndicSpeech,
  normalizeServerEvent,
} from "../../cloudflare-worker/buzz-ai.mjs";

describe("v1.4.0 Lot-Free Per-Batch 10-Day Frozen Expiry & 6-Day Quantity Alert System", () => {
  it("uses plain piece units across all categories (packet system removed) and summarizes Added Last Day vs Added Today", () => {
    assert.equal(normalizeUnitMode("piece", 1, "frozen"), "piece");
    assert.equal(normalizeUnitMode("packet", 10, "frozen"), "piece");
    assert.equal(normalizeUnitMode("packet", 10, "fresh"), "piece");
    assert.equal(normalizePackSize("packet", 10, "frozen"), 1);
    assert.equal(normalizePackSize("packet", 10, "fresh"), 1);

    const stockFmt = formatStockWithUnits(140, "packet", 10, "frozen");
    assert.equal(stockFmt.isPacket, false);
    assert.equal(stockFmt.totalPieces, 140);
    assert.equal(stockFmt.primary, "140 pcs");
    assert.equal(stockFmt.compactPos, "140 left");

    const now = new Date(2026, 10, 30, 14, 0, 0).getTime();
    const todayMorning = new Date(2026, 10, 30, 9, 0, 0).getTime();
    const yesterdayAfternoon = new Date(2026, 10, 29, 16, 0, 0).getTime();
    const threeDaysAgo = new Date(2026, 10, 27, 10, 0, 0).getTime();

    const summary = getBatchDailySummary(
      [
        { id: "b1", addedAt: threeDaysAgo, initialQty: 50, remainingQty: 20 },
        { id: "b2", addedAt: yesterdayAfternoon, initialQty: 40, remainingQty: 35 },
        { id: "b3", addedAt: todayMorning, initialQty: 60, remainingQty: 60 },
      ],
      now
    );
    assert.equal(summary.addedYesterdayQty, 40);
    assert.equal(summary.addedYesterdayRemainingQty, 35);
    assert.equal(summary.addedYesterdayBatchesCount, 1);
    assert.equal(summary.addedTodayQty, 60);
    assert.equal(summary.addedTodayRemainingQty, 60);
    assert.equal(summary.addedTodayBatchesCount, 1);
    assert.equal(summary.olderRemainingQty, 20);
  });

  it("defaults frozen expiry to addedAt + 10 days and triggers warning after 6 days pass (4 days left)", () => {
    assert.equal(DEFAULT_FROZEN_EXPIRY_DAYS, 10);
    assert.equal(FROZEN_EXPIRY_ALERT_AFTER_DAYS, 6);
    assert.equal(EXPIRY_WARNING_DAYS, 4);

    const addedAt = Date.UTC(2026, 10, 30, 9, 0, 0);
    const expiresAt = computeDefaultExpiryAt(addedAt, DEFAULT_FROZEN_EXPIRY_DAYS);
    assert.equal(Math.round((expiresAt - addedAt) / 86400000), 10);

    // Day 5 (5 days left) -> safe emerald
    const day5Status = getExpiryStatus(expiresAt, addedAt + 5 * 86400000);
    assert.equal(day5Status.tone, "emerald");
    assert.equal(day5Status.isExpiringSoon, false);
    assert.equal(day5Status.daysLeft, 5);

    // Day 6 elapsed (4 days left) -> warning amber
    const day6Status = getExpiryStatus(expiresAt, addedAt + 6 * 86400000);
    assert.equal(day6Status.tone, "amber");
    assert.equal(day6Status.isExpiringSoon, true);
    assert.equal(day6Status.daysLeft, 4);

    // Expired -> red
    const expiredStatus = getExpiryStatus(expiresAt, addedAt + 12 * 86400000);
    assert.equal(expiredStatus.tone, "red");
    assert.equal(expiredStatus.isExpired, true);

    const frozenInitialBatches = buildInitialStockBatchesForProduct(
      {
        category: "frozen",
        unitMode: "piece",
        packSize: 1,
      },
      90,
      { addedAt }
    ).stockBatches;
    assert.equal(frozenInitialBatches.length, 1);
    assert.equal(frozenInitialBatches[0].remainingQty, 90);
    assert.equal(frozenInitialBatches[0].lotNumber, undefined);
    assert.equal(getExpiryStatus(frozenInitialBatches[0].expiresAt, addedAt).daysLeft, 10);

    const freshNoExpBatch = createStockBatch({
      qtyPieces: 20,
      isFrozen: false,
      addedAt,
    });
    assert.equal(freshNoExpBatch.expiresAt, undefined);
  });

  it("creates independent per-restock batches via addStockBatchToProduct, consumes FEFO, and alerts exact expiring quantity after 6 days", () => {
    const day0 = Date.UTC(2026, 10, 30, 8, 0, 0); // Nov 30
    const day3 = Date.UTC(2026, 11, 3, 8, 0, 0); // Dec 3 (3 days later)
    const day6 = Date.UTC(2026, 11, 6, 9, 0, 0); // Dec 6 (6 days after Batch 1 was created -> 4 days left on Batch 1, 7 days left on Batch 2)

    // 1. Create product initially with 90 pcs of Dalpuri (Frozen)
    const initialBatches = buildInitialStockBatchesForProduct(
      {
        category: "frozen",
        unitMode: "piece",
        packSize: 1,
      },
      90,
      { addedAt: day0 }
    ).stockBatches;
    assert.equal(initialBatches.length, 1);

    const dalpuriAfterCreate = {
      id: "dalpuri_1",
      name: "Dalpuri",
      stock: 90,
      category: "frozen",
      unitMode: "piece" as const,
      packSize: 1,
      trackBatches: true,
      stockBatches: initialBatches,
    };

    // 2. Add 50 pcs via Add Stock 3 days later -> creates Batch 2 with its own 10-day expiry
    const batchesAfterRestock = addStockBatchToProduct(dalpuriAfterCreate, {
      qtyPieces: 50,
      addedAt: day3,
    });
    assert.equal(batchesAfterRestock.length, 2);
    assert.equal(batchesAfterRestock[0].remainingQty, 90);
    assert.equal(batchesAfterRestock[1].remainingQty, 50);
    assert.ok((batchesAfterRestock[0].expiresAt ?? 0) < (batchesAfterRestock[1].expiresAt ?? 0));

    // 3. Sell 20 pcs -> FEFO deducts from Batch 1 (leaving 70 pcs in Batch 1 and 50 pcs in Batch 2)
    const dalpuriWith2Batches = {
      ...dalpuriAfterCreate,
      stock: 140,
      stockBatches: batchesAfterRestock,
    };
    const preview = previewStockBatchesForSale(dalpuriWith2Batches, 20);
    assert.equal(preview.length, 1);
    assert.equal(preview[0].batchId, batchesAfterRestock[0].id);
    assert.equal(preview[0].qty, 20);

    const saleAfter20 = consumeStockBatchesForSale(dalpuriWith2Batches, 20);
    assert.equal(saleAfter20.updatedStockBatches.length, 2);
    assert.equal(saleAfter20.updatedStockBatches[0].remainingQty, 70);
    assert.equal(saleAfter20.updatedStockBatches[1].remainingQty, 50);

    // 4. After 6 days pass from Batch 1 creation (day6):
    // Batch 1 has 4 days left (70 pcs expiring); Batch 2 still has 7 days left (50 pcs safe).
    const eventsOnDay6 = collectBatchExpiryEvents(
      [
        {
          ...dalpuriWith2Batches,
          stock: 120,
          stockBatches: saleAfter20.updatedStockBatches,
        },
      ],
      day6,
      "2026-12-06"
    );
    assert.equal(eventsOnDay6.length, 1);
    const alertEv = eventsOnDay6[0];
    assert.equal(alertEv.kind, "expiry_reminder");
    assert.equal(alertEv.targetAudience, "admins");
    assert.equal(alertEv.realAdminsOnly, true);
    assert.equal(alertEv.expiringQty, 70);
    assert.equal(alertEv.title.includes("4d"), true);
    assert.equal(alertEv.title.includes("70 pcs"), true);
    assert.equal(alertEv.body.includes('70 pcs of "Dalpuri"'), true);
    assert.equal(alertEv.title.toLowerCase().includes("lot"), false);
    assert.equal(alertEv.body.toLowerCase().includes("lot"), false);

    // 4b. Once live stock is 0 (Out of Stock), collectBatchExpiryEvents MUST emit 0 expiry alerts
    // even if a leftover batch entry still has remainingQty > 0
    const oosExpiryEvents = collectBatchExpiryEvents(
      [
        {
          ...dalpuriWith2Batches,
          stock: 0,
          stockBatches: saleAfter20.updatedStockBatches,
        },
      ],
      day6,
      "2026-12-06"
    );
    assert.equal(oosExpiryEvents.length, 0);

    // 5. Selling 80 more pcs consumes all 70 pcs of Batch 1 and 10 pcs of Batch 2
    const saleAfter80More = consumeStockBatchesForSale(
      {
        ...dalpuriWith2Batches,
        stock: 120,
        stockBatches: saleAfter20.updatedStockBatches,
      },
      80
    );
    assert.equal(saleAfter80More.updatedStockBatches.length, 1);
    assert.equal(saleAfter80More.updatedStockBatches[0].id, batchesAfterRestock[1].id);
    assert.equal(saleAfter80More.updatedStockBatches[0].remainingQty, 40);

    // Restoring that 80-pc sale restores 70 pcs to Batch 1 and 10 pcs to Batch 2
    const restoredBatches = restoreStockBatchesFromSale(
      {
        ...dalpuriWith2Batches,
        stock: 40,
        stockBatches: saleAfter80More.updatedStockBatches,
      },
      80,
      saleAfter80More.batchesUsed
    );
    assert.equal(restoredBatches.length, 2);
    assert.equal(restoredBatches[0].remainingQty, 70);
    assert.equal(restoredBatches[1].remainingQty, 50);

    // Manual edit reconciliation:
    // 1) With 2 batches (70 in Batch 1, 50 in Batch 2 = 120 total):
    //    Adding +15 (120 -> 135) adds to the 2nd (latest) batch (50 -> 65 left, 65 added, 0 sold)
    const adjustedUp = reconcileStockBatchesOnManualEdit(
      { ...dalpuriWith2Batches, stock: 120, stockBatches: restoredBatches },
      120,
      135
    );
    assert.equal(adjustedUp.length, 2);
    assert.equal(adjustedUp[0].remainingQty, 70);
    assert.equal(adjustedUp[0].initialQty, 70);
    assert.equal(adjustedUp[1].remainingQty, 65);
    assert.equal(adjustedUp[1].initialQty, 65); // 0 sold from Batch 2, 65 added

    // 2) With 2 batches (70 in Batch 1, 65 in Batch 2 = 135 total):
    //    Deducting -10 (135 -> 125) deducts from the 2nd (latest) batch (65 -> 55 left, 55 added, 0 sold)
    const adjustedDown2Batches = reconcileStockBatchesOnManualEdit(
      { ...dalpuriWith2Batches, stock: 135, stockBatches: adjustedUp },
      135,
      125
    );
    assert.equal(adjustedDown2Batches.length, 2);
    assert.equal(adjustedDown2Batches[0].remainingQty, 70);
    assert.equal(adjustedDown2Batches[0].initialQty, 70);
    assert.equal(adjustedDown2Batches[1].remainingQty, 55);
    assert.equal(adjustedDown2Batches[1].initialQty, 55);
    assert.equal(adjustedDown2Batches[1].initialQty - adjustedDown2Batches[1].remainingQty, 0);

    // 3) With 1 batch (164 added, 164 left):
    //    Deducting -4 via manual stock edit (164 -> 160) updates Batch 1 to 160 left AND 160 added (0 sold, never "4 sold")
    const oneBatch164 = buildInitialStockBatchesForProduct(
      { category: "frozen", unitMode: "piece", packSize: 1 },
      164,
      { addedAt: day0 }
    ).stockBatches;
    const editedTo160 = reconcileStockBatchesOnManualEdit(
      { id: "dalpuri_single", name: "Dalpuri", stock: 164, category: "frozen", trackBatches: true, stockBatches: oneBatch164 },
      164,
      160
    );
    assert.equal(editedTo160.length, 1);
    assert.equal(editedTo160[0].remainingQty, 160);
    assert.equal(editedTo160[0].initialQty, 160);
    assert.equal(editedTo160[0].initialQty - editedTo160[0].remainingQty, 0);

    // 4) With 1 batch (160 added, 160 left):
    //    Increasing +20 via manual stock edit (160 -> 180) updates that single batch to 180 left AND 180 added (1 batch total)
    const editedTo180Single = reconcileStockBatchesOnManualEdit(
      { id: "dalpuri_single", name: "Dalpuri", stock: 160, category: "frozen", trackBatches: true, stockBatches: editedTo160 },
      160,
      180
    );
    assert.equal(editedTo180Single.length, 1);
    assert.equal(editedTo180Single[0].remainingQty, 180);
    assert.equal(editedTo180Single[0].initialQty, 180);

    // 5) Same-day second batch merging:
    //    If a batch was already added today (day3 morning: 50 pcs) and a second batch is added later today (day3 evening: 40 pcs),
    //    it merges directly into today's existing batch rather than creating two separate batches for today!
    const day3Evening = day3 + 6 * 3600 * 1000; // 6 hours later on the same calendar day (Dec 3)
    const afterSecondTodayRestock = addStockBatchToProduct(
      {
        ...dalpuriAfterCreate,
        stock: 140, // 90 in Batch 1 (Nov 30) + 50 in Batch 2 (Dec 3 morning)
        stockBatches: batchesAfterRestock,
      },
      {
        qtyPieces: 40,
        addedAt: day3Evening,
      }
    );
    // Still only 2 batches total (Batch 1 from Nov 30, and 1 combined batch for Dec 3 with 50 + 40 = 90 added & 90 left)
    assert.equal(afterSecondTodayRestock.length, 2);
    assert.equal(afterSecondTodayRestock[0].remainingQty, 90);
    assert.equal(afterSecondTodayRestock[0].initialQty, 90);
    assert.equal(afterSecondTodayRestock[1].remainingQty, 90);
    assert.equal(afterSecondTodayRestock[1].initialQty, 90);
  });
});

describe("v1.4.0 Strict Notification Role & Audience Isolation & Bengali ASR Guard", () => {
  it("restricts normal users strictly to low/out-of-stock alerts and user/all broadcasts, blocking all admin/expiry/conflict/unknown notifications", () => {
    const rawEvents = [
      normalizeServerEvent({ id: "sec_1", kind: "security", title: "Sec", body: "Lock", timestamp: 1000 }, 1000),
      normalizeServerEvent({ id: "dig_1", kind: "digest", title: "Digest", body: "Z-Report", timestamp: 1001 }, 1001),
      normalizeServerEvent({ id: "bak_1", kind: "backup", title: "Backup", body: "Done", timestamp: 1002 }, 1002),
      normalizeServerEvent({ id: "buy_1", kind: "buy_cost_reminder", title: "Buy Cost", body: "Set", timestamp: 1003 }, 1003),
      normalizeServerEvent({ id: "bc_admin", kind: "broadcast", title: "Admins Only", body: "A", targetAudience: "admins", sourceUid: "u_sender", sourceDeviceId: "dev_sender", timestamp: 1004 }, 1004),
      normalizeServerEvent({ id: "bc_user", kind: "broadcast", title: "Users Only", body: "U", targetAudience: "users", sourceUid: "u_sender", sourceDeviceId: "dev_sender", timestamp: 1005 }, 1005),
      normalizeServerEvent({ id: "bc_all", kind: "broadcast", title: "Everyone", body: "All", targetAudience: "all", sourceUid: "u_sender", sourceDeviceId: "dev_sender", timestamp: 1006 }, 1006),
      normalizeServerEvent({ id: "exp_1", kind: "expiry_reminder", title: "Expiry", body: "Soon", targetAudience: "all", timestamp: 1007 }, 1007),
      normalizeServerEvent({ id: "stk_1", kind: "stock", severity: "low_stock", title: "Low Stock", body: "2 left", targetAudience: "all", timestamp: 1008 }, 1008),
      normalizeServerEvent({ id: "stk_rem_1", kind: "stock_reminder", title: "Out of Stock", body: "0 left", targetAudience: "all", timestamp: 1009 }, 1009),
      normalizeServerEvent({ id: "cfl_1", kind: "conflict", title: "Conflict", body: "Offline conflict", targetUid: "u_normal", sourceUid: "u_normal", timestamp: 1010 }, 1010),
      normalizeServerEvent({ id: "custom_1", kind: "audit_report", title: "Custom Admin", body: "Internal", targetAudience: "all", timestamp: 1011 }, 1011),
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
    assert.deepEqual(normalUserIds, ["bc_user", "bc_all", "stk_1", "stk_rem_1"]);

    // Even if an old phone or PIN-unlocked non-admin passes role="admin" with isRealAdmin=false,
    // ALL admin/expiry/conflict/custom alerts remain strictly blocked!
    const pinUnlockedNonAdminIds = filterEventsForClient(rawEvents, {
      uid: "u_staff",
      role: "admin",
      isRealAdmin: false,
      deviceId: "dev_staff",
      since: 0,
    }).map((e: any) => e.id);
    assert.deepEqual(pinUnlockedNonAdminIds, ["bc_user", "bc_all", "stk_1", "stk_rem_1"]);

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
    assert.equal(realAdminIds.includes("exp_1"), true);
    assert.equal(realAdminIds.includes("cfl_1"), true);

    const senderDeviceIds = filterEventsForClient(rawEvents, {
      uid: "u_sender",
      role: "superadmin",
      isRealAdmin: true,
      deviceId: "dev_sender",
      since: 0,
    }).map((e: any) => e.id);
    assert.equal(senderDeviceIds.includes("bc_all"), false);

    const userBcast = rawEvents.find((e: any) => e.id === "bc_user")!;
    for (const restrictedId of ["bc_admin", "dig_1", "exp_1", "cfl_1", "custom_1"]) {
      const restrictedEvent = rawEvents.find((e: any) => e.id === restrictedId)!;
      assert.equal(
        doesCloudflareEventMatchClient(restrictedEvent as any, {
          uid: "u_normal",
          isAdmin: true,
          isRealAdmin: false,
          deviceId: "dev_normal",
        }),
        false
      );
    }
    for (const allowedId of ["bc_user", "bc_all", "stk_1", "stk_rem_1"]) {
      const allowedEvent = rawEvents.find((e: any) => e.id === allowedId)!;
      assert.equal(
        doesCloudflareEventMatchClient(allowedEvent as any, {
          uid: "u_normal",
          isAdmin: false,
          isRealAdmin: false,
          deviceId: "dev_normal",
        }),
        true
      );
    }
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
