import test from 'node:test';
import assert from 'node:assert/strict';

import {
    OFFLINE_CONFLICT_WRITE_TIMEOUT_MS,
    stripUndefinedDeep,
    sanitizeBillItemsForFirestore,
    buildSanitizedSyncConflictRecord,
    buildUdhaarRecoveryOptionsForBill,
    withBoundedTimeout,
} from './firestore/offlineConflictUtils';

import {
    PLACEHOLDER_OMITTED_IMAGE,
    isPlaceholderOmittedImage,
    sanitizeFirestoreDocId,
    parseBackupTimestamp,
    sanitizeBackupFirestoreValue,
    isPortableSettingDocId,
    shouldMergeSettingOnRestore,
    normalizeOtherCostCategory,
    normalizeOtherCostRecord,
    reconcileUdharOtherCostsWithBills,
    mergeProductRecordPreservingMedia,
    detectBackupSnapshotScope,
    chunkDocumentsForFirestoreBatch,
    normalizeSecurityAlertRecord,
} from './backupRestoreUtils';
import type { Bill } from './firestore/costBatchUtils';

test('stripUndefinedDeep removes nested undefined values and replaces non-finite numbers', () => {
    const input = {
        id: 'bill_1',
        total: 250,
        badNum: Number.NaN,
        infNum: Number.POSITIVE_INFINITY,
        optional: undefined,
        nested: {
            keep: 'ok',
            drop: undefined,
            list: [1, undefined, { a: 2, b: undefined, c: Number.NEGATIVE_INFINITY }],
        },
    };
    const out = stripUndefinedDeep(input) as Record<string, unknown>;
    assert.equal('optional' in out, false);
    assert.equal(out.badNum, 0);
    assert.equal(out.infNum, 0);
    const nested = out.nested as { keep: string; list: unknown[] };
    assert.equal('drop' in (out.nested as Record<string, unknown>), false);
    assert.equal(nested.keep, 'ok');
    assert.deepEqual(nested.list, [1, { a: 2, c: 0 }]);
});

test('sanitizeBillItemsForFirestore omits undefined costPrice/batchesUsed and clamps invalid values', () => {
    const cleaned = sanitizeBillItemsForFirestore([
        {
            productId: ' p1 ',
            name: 'Milk',
            price: 60,
            quantity: 2,
            costPrice: undefined,
            batchesUsed: undefined,
        },
        {
            productId: 'p2',
            name: 'Rice',
            price: 100,
            quantity: 3,
            costPrice: 80,
            batchesUsed: [{ batchId: 'b1', qty: 3, addedAt: 1730000000000, expiresAt: undefined }],
        },
    ]);

    assert.equal(cleaned.length, 2);
    assert.equal(cleaned[0].productId, 'p1');
    assert.equal('costPrice' in cleaned[0], false);
    assert.equal('batchesUsed' in cleaned[0], false);
    assert.equal(cleaned[1].costPrice, 80);
    assert.deepEqual(cleaned[1].batchesUsed, [{ batchId: 'b1', qty: 3, addedAt: 1730000000000 }]);
});

test('buildSanitizedSyncConflictRecord preserves Partial Udhar fields, large totals, and strips undefined', () => {
    const pendingBill: Bill = {
        id: 'bill_S9Q0W',
        items: [
            {
                productId: 'prod_1',
                name: 'Oil Tin',
                price: 15000,
                quantity: 1,
                costPrice: undefined,
            },
        ],
        total: 15000,
        date: 1730000000000,
        userId: 'u1',
        userName: 'Cashier',
        userEmail: 'cashier@shop.com',
        isUdhar: true,
        udharPaidAmount: 5000,
        udharAmount: 10000,
        customerName: 'Ramesh',
        customerPhone: '9876543210',
        udhaarNote: 'Pays next week',
        linkedOtherCostId: 'udhaar_bill_bill_S9Q0W',
        costCategory: 'borrow',
    };

    const record = buildSanitizedSyncConflictRecord({
        conflictId: 'conflict_bill_S9Q0W',
        billId: pendingBill.id,
        pendingBill,
        billItems: pendingBill.items,
        conflictingItems: [
            {
                productId: 'prod_1',
                name: 'Oil Tin',
                productName: 'Oil Tin',
                requestedQty: 1,
                availableStock: 0,
            },
        ],
        reasonMessage: 'Oil Tin (Requested: 1, Available: 0)',
        nowTs: 1730000005000,
    });

    assert.equal(record.total, 15000);
    assert.equal(record.isUdhar, true);
    assert.equal(record.udharPaidAmount, 5000);
    assert.equal(record.udharAmount, 10000);
    assert.equal(record.customerName, 'Ramesh');
    assert.equal(record.linkedOtherCostId, 'udhaar_bill_bill_S9Q0W');
    assert.equal(record.costCategory, 'borrow');
    assert.equal('costPrice' in record.items[0], false);
    assert.equal(JSON.stringify(record).includes('undefined'), false);
});

test('buildUdhaarRecoveryOptionsForBill recovers full & partial Udhar with original bill date and ignores settled/non-Udhar bills', () => {
    const partial = buildUdhaarRecoveryOptionsForBill({
        isUdhar: true,
        total: 500,
        date: 1730000001111,
        udharPaidAmount: 200,
        udharAmount: 300,
        customerName: 'Sita',
        customerPhone: '9000000000',
        udhaarNote: 'Partial cash',
        costCategory: 'due',
    });
    assert.ok(partial);
    assert.equal(partial.isHold, true);
    assert.equal(partial.linkToOtherCosts, true);
    assert.equal(partial.paidAmount, 200);
    assert.equal(partial.udharAmount, 300);
    assert.equal(partial.costCategory, 'due');
    assert.equal(partial.date, 1730000001111);

    const nonUdhar = buildUdhaarRecoveryOptionsForBill({
        isUdhar: false,
        total: 500,
        date: 1730000001111,
    });
    assert.equal(nonUdhar, null);

    const fullyPaidUdhar = buildUdhaarRecoveryOptionsForBill({
        isUdhar: true,
        total: 500,
        date: 1730000001111,
        udharPaidAmount: 500,
        udharAmount: 0,
    });
    assert.equal(fullyPaidUdhar, null);
});

test('withBoundedTimeout resolves fast promises and rejects hung promises promptly', async () => {
    assert.ok(OFFLINE_CONFLICT_WRITE_TIMEOUT_MS >= 3000);
    const fast = await withBoundedTimeout(Promise.resolve('ok'), 200, 'timed out');
    assert.equal(fast, 'ok');

    const neverResolves = new Promise<string>(() => {});
    await assert.rejects(
        () => withBoundedTimeout(neverResolves, 30, 'Sync conflict write timeout'),
        /Sync conflict write timeout/
    );
});

test('isPortableSettingDocId and shouldMergeSettingOnRestore enforce safety and non-merge invariants', () => {
    assert.equal(isPortableSettingDocId('admin_pin'), true);
    assert.equal(isPortableSettingDocId('product_buy_prices'), true);
    assert.equal(isPortableSettingDocId('z_reports_snapshot'), true);
    assert.equal(isPortableSettingDocId('blocked_accounts'), true);
    assert.equal(isPortableSettingDocId('deleted_accounts'), true);
    assert.equal(isPortableSettingDocId('profile_uid123'), true);

    assert.equal(isPortableSettingDocId('security_status'), false);
    assert.equal(isPortableSettingDocId('latest_full_snapshot'), false);
    assert.equal(isPortableSettingDocId('active_carts'), false);
    assert.equal(isPortableSettingDocId('ai_bridge_config'), false);
    assert.equal(isPortableSettingDocId('ai_rpc_req_999'), false);
    assert.equal(isPortableSettingDocId('backup_2026_01_01'), false);

    assert.equal(shouldMergeSettingOnRestore('profile_uid123'), true);
    assert.equal(shouldMergeSettingOnRestore('attempts_abc'), true);
    assert.equal(shouldMergeSettingOnRestore('blocked_accounts'), false);
    assert.equal(shouldMergeSettingOnRestore('deleted_accounts'), false);
    assert.equal(shouldMergeSettingOnRestore('product_buy_prices'), false);
    assert.equal(shouldMergeSettingOnRestore('z_reports_snapshot'), false);
    assert.equal(shouldMergeSettingOnRestore('admin_pin'), false);
});

test('mergeProductRecordPreservingMedia protects real base64 photos and FIFO batches against placeholders', () => {
    const existing = {
        id: 'p1',
        name: 'Ghee',
        price: 600,
        stock: 5,
        image: 'data:image/jpeg;base64,REALIMAGEBYTES',
        costBatches: [{ id: 'cb1', remainingQty: 5, costPrice: 500 }],
        stockBatches: [{ id: 'sb1', remainingQty: 5, sellingPrice: 600 }],
    };

    const incomingFromNightlyBackup = {
        id: 'p1',
        name: 'Ghee 1L',
        price: 620,
        stock: 8,
        image: PLACEHOLDER_OMITTED_IMAGE,
        costBatches: [],
        stockBatches: undefined,
    };

    const merged = mergeProductRecordPreservingMedia(existing, incomingFromNightlyBackup);
    assert.equal(isPlaceholderOmittedImage(PLACEHOLDER_OMITTED_IMAGE), true);
    assert.equal(merged.name, 'Ghee 1L');
    assert.equal(merged.price, 620);
    assert.equal(merged.stock, 8);
    assert.equal(merged.image, 'data:image/jpeg;base64,REALIMAGEBYTES');
    assert.deepEqual(merged.costBatches, existing.costBatches);
    assert.deepEqual(merged.stockBatches, existing.stockBatches);
});

test('normalizeOtherCostRecord normalizes udhar categories, large amounts, doc IDs, timestamps, and linkedBillId', () => {
    assert.equal(normalizeOtherCostCategory('udhar'), 'borrow');
    assert.equal(normalizeOtherCostCategory('UDHAAR'), 'borrow');
    assert.equal(normalizeOtherCostCategory('expenses'), 'expense');
    assert.equal(normalizeOtherCostCategory('dues'), 'due');

    const normalized = normalizeOtherCostRecord(
        {
            id: 'udhaar_bill_B123/45',
            title: 'Udhar · Shop Rent',
            amount: 18500.5,
            category: 'udhar',
            date: { seconds: 1730000000 },
            billTotal: 20000,
            paidAmount: 1499.5,
            udharAmount: 18500.5,
        },
        0,
        'owner_1'
    );

    assert.equal(normalized.id, 'udhaar_bill_B123_45');
    assert.equal(normalized.category, 'borrow');
    assert.equal(normalized.amount, 18500.5);
    assert.equal(normalized.date, 1730000000000);
    assert.equal(normalized.ownerId, 'owner_1');
    assert.equal(normalized.linkedBillId, 'B123_45');
    assert.equal(sanitizeFirestoreDocId('a/b/c', 'fallback'), 'a_b_c');
    assert.equal(parseBackupTimestamp({ seconds: 100 }), 100000);
    assert.deepEqual(sanitizeBackupFirestoreValue({ a: 1, b: undefined, ts: { seconds: 5 } }), { a: 1, ts: 5000 });
});

test('reconcileUdharOtherCostsWithBills preserves manual costs and synthesizes missing Udhar entries', () => {
    const manualExpense = normalizeOtherCostRecord(
        { id: 'exp_1', title: 'Electricity Bill', amount: 1200, category: 'expense', date: 1730000001000 },
        0,
        'admin_1'
    );
    const existingUdhar = normalizeOtherCostRecord(
        {
            id: 'udhaar_bill_b1',
            title: 'Udhar · Mohan',
            amount: 150,
            category: 'borrow',
            date: 1730000002000,
            linkedBillId: 'b1',
        },
        1,
        'admin_1'
    );

    const bills: Bill[] = [
        {
            id: 'b1',
            items: [],
            total: 150,
            date: 1730000002000,
            isUdhar: true,
            udharAmount: 150,
            customerName: 'Mohan',
        },
        {
            id: 'b2',
            items: [],
            total: 500,
            date: 1730000003000,
            isUdhar: true,
            udharPaidAmount: 200,
            udharAmount: 300,
            customerName: 'Kiran',
            costCategory: 'due',
        },
        {
            id: 'b3',
            items: [],
            total: 100,
            date: 1730000004000,
            isUdhar: false,
        },
    ];

    const reconciled = reconcileUdharOtherCostsWithBills([manualExpense, existingUdhar], bills, 'admin_1');
    assert.equal(reconciled.length, 3);
    assert.ok(reconciled.some((c) => c.id === 'exp_1' && c.amount === 1200));
    assert.ok(reconciled.some((c) => c.id === 'udhaar_bill_b1'));
    const synthesized = reconciled.find((c) => c.linkedBillId === 'b2');
    assert.ok(synthesized);
    assert.equal(synthesized.id, 'udhaar_bill_b2');
    assert.equal(synthesized.amount, 300);
    assert.equal(synthesized.billTotal, 500);
    assert.equal(synthesized.paidAmount, 200);
    assert.equal(synthesized.category, 'due');
    assert.equal(synthesized.title, 'Udhar · Kiran');
});

test('chunkDocumentsForFirestoreBatch splits by both document count and serialized byte size', () => {
    const bigPayload = 'x'.repeat(20_000); // ~40KB UTF-16 estimate per doc
    const items = Array.from({ length: 5 }, (_, idx) => ({ id: `p_${idx}`, image: bigPayload }));
    const chunks = chunkDocumentsForFirestoreBatch(items, 250, 100_000);
    assert.ok(chunks.length >= 2);
    assert.equal(chunks.reduce((sum, c) => sum + c.length, 0), 5);

    const smallItems = Array.from({ length: 10 }, (_, idx) => ({ id: `s_${idx}` }));
    const countChunks = chunkDocumentsForFirestoreBatch(smallItems, 3, 3_500_000);
    assert.equal(countChunks.length, 4);
    assert.deepEqual(
        countChunks.map((c) => c.length),
        [3, 3, 3, 1]
    );
});

test('detectBackupSnapshotScope identifies complete store snapshots vs partial exports', () => {
    const complete = detectBackupSnapshotScope({
        products: [],
        bills: [],
        other_costs: [],
        security_alerts: [],
    });
    assert.equal(complete.isCompleteStoreSnapshot, true);
    assert.equal(complete.hasSecurityAlerts, true);

    const partial = detectBackupSnapshotScope({
        products: [{ id: 'p1' }],
    });
    assert.equal(partial.hasProducts, true);
    assert.equal(partial.hasBills, false);
    assert.equal(partial.hasOtherCosts, false);
    assert.equal(partial.isCompleteStoreSnapshot, false);

    const alert = normalizeSecurityAlertRecord(
        { id: 'alert/1', data: { type: 'pin_fail', createdAt: { seconds: 1700000000 } } },
        0
    );
    assert.equal(alert.id, 'alert_1');
    assert.equal(alert.type, 'pin_fail');
    assert.equal(alert.timestamp, 1700000000000);
    assert.equal('data' in alert, false);
});
