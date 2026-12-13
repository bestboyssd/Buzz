import type { BatchUsageSlice } from '../batchUtils';
import type {
    Bill,
    BillItem,
    SyncConflictItem,
    SyncConflictRecord,
    UdhaarHoldOptions,
} from './costBatchUtils';

export const OFFLINE_CONFLICT_WRITE_TIMEOUT_MS = 8000;

/**
 * Recursively strips `undefined` properties and replaces non-finite numbers (`NaN`, `Infinity`)
 * so Firestore `setDoc` / `tx.set` calls never fail with
 * "Unsupported field value: undefined" and poison the offline retry queue.
 */
export function stripUndefinedDeep<T>(value: T): T {
    if (value === null || value === undefined) {
        return value;
    }
    if (typeof value === 'number') {
        return (Number.isFinite(value) ? value : 0) as T;
    }
    if (Array.isArray(value)) {
        const cleaned = value
            .filter((item) => item !== undefined)
            .map((item) => stripUndefinedDeep(item));
        return cleaned as T;
    }
    if (typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
            if (entry === undefined) continue;
            out[key] = stripUndefinedDeep(entry);
        }
        return out as T;
    }
    return value;
}

export function sanitizeBillItemsForFirestore(items: readonly BillItem[] | undefined): BillItem[] {
    if (!Array.isArray(items)) return [];
    const out: BillItem[] = [];
    for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const priceNum = Number(item.price);
        const qtyNum = Number(item.quantity);
        const costNum = item.costPrice !== undefined && item.costPrice !== null ? Number(item.costPrice) : NaN;
        const cleaned: BillItem = {
            productId: String(item.productId || '').trim(),
            name: String(item.name || 'Item').trim() || 'Item',
            price: Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : 0,
            quantity: Number.isFinite(qtyNum) && qtyNum > 0 ? Math.max(1, Math.round(qtyNum)) : 1,
        };
        if (Number.isFinite(costNum) && costNum > 0) {
            cleaned.costPrice = costNum;
        }
        if (Array.isArray(item.batchesUsed) && item.batchesUsed.length > 0) {
            const cleanedBatches: BatchUsageSlice[] = item.batchesUsed
                .filter((b): b is BatchUsageSlice => Boolean(b && typeof b === 'object'))
                .map((b) => stripUndefinedDeep(b));
            if (cleanedBatches.length > 0) {
                cleaned.batchesUsed = cleanedBatches;
            }
        }
        out.push(cleaned);
    }
    return out;
}

export interface BuildConflictRecordInput {
    conflictId: string;
    billId: string;
    pendingBill: Bill;
    billItems: readonly BillItem[];
    conflictingItems: readonly SyncConflictItem[];
    reasonMessage: string;
    nowTs?: number;
}

export function buildSanitizedSyncConflictRecord(
    input: BuildConflictRecordInput
): SyncConflictRecord {
    const nowTs = Number.isFinite(input.nowTs) && (input.nowTs ?? 0) > 0 ? Number(input.nowTs) : Date.now();
    const { conflictId, billId, pendingBill, billItems, conflictingItems, reasonMessage } = input;
    const normalizedConflicts: SyncConflictItem[] = (conflictingItems || []).map((c) => {
        const reqQty = Number(c.requestedQty);
        const availStock = Number(c.availableStock);
        const label = String(c.name || c.productName || 'Product').trim() || 'Product';
        return {
            productId: String(c.productId || '').trim(),
            name: label,
            productName: String(c.productName || label).trim() || label,
            requestedQty: Number.isFinite(reqQty) && reqQty > 0 ? reqQty : 0,
            availableStock: Number.isFinite(availStock) && availStock >= 0 ? availStock : 0,
        };
    });

    const billTotalNum = Number(pendingBill.total);
    const billDateNum = Number(pendingBill.date);
    const safeBillDate = Number.isFinite(billDateNum) && billDateNum > 0 ? billDateNum : nowTs;
    const safeTotal = Number.isFinite(billTotalNum) && billTotalNum >= 0 ? Math.round(billTotalNum * 100) / 100 : 0;

    const record: SyncConflictRecord = {
        id: conflictId,
        billId,
        items: sanitizeBillItemsForFirestore(billItems),
        conflictingItems: normalizedConflicts,
        conflicts: normalizedConflicts,
        total: safeTotal,
        billDate: safeBillDate,
        createdAt: safeBillDate,
        failedAt: nowTs,
        conflictDetectedAt: nowTs,
        userId: String(pendingBill.userId || ''),
        userName: String(pendingBill.userName || 'Staff'),
        userEmail: String(pendingBill.userEmail || ''),
        reason: `Offline bill #${billId.slice(-5)} failed validation because stock was already billed online: ${reasonMessage}`,
        status: 'unresolved',
    };

    if (pendingBill.isUdhar) {
        record.isUdhar = true;
    }
    if (pendingBill.udharPaidAmount !== undefined && Number.isFinite(Number(pendingBill.udharPaidAmount))) {
        record.udharPaidAmount = Math.max(0, Number(pendingBill.udharPaidAmount));
    }
    if (pendingBill.udharAmount !== undefined && Number.isFinite(Number(pendingBill.udharAmount))) {
        record.udharAmount = Math.max(0, Number(pendingBill.udharAmount));
    }
    if (pendingBill.customerName && String(pendingBill.customerName).trim()) {
        record.customerName = String(pendingBill.customerName).trim();
    }
    if (pendingBill.customerPhone && String(pendingBill.customerPhone).trim()) {
        record.customerPhone = String(pendingBill.customerPhone).trim();
    }
    if (pendingBill.udhaarNote && String(pendingBill.udhaarNote).trim()) {
        record.udhaarNote = String(pendingBill.udhaarNote).trim();
    }
    if (pendingBill.linkedOtherCostId && String(pendingBill.linkedOtherCostId).trim()) {
        record.linkedOtherCostId = String(pendingBill.linkedOtherCostId).trim();
    }
    if (pendingBill.costCategory === 'due' || pendingBill.costCategory === 'borrow') {
        record.costCategory = pendingBill.costCategory;
    }

    return stripUndefinedDeep(record);
}

/**
 * Builds `UdhaarHoldOptions` when a previously-conflicted or offline-retried Udhar bill
 * succeeds or is force-approved so its linked `other_costs` ledger record is restored cleanly.
 */
export function buildUdhaarRecoveryOptionsForBill(
    bill: Pick<
        Bill,
        | 'isUdhar'
        | 'total'
        | 'date'
        | 'udharPaidAmount'
        | 'udharAmount'
        | 'customerName'
        | 'customerPhone'
        | 'udhaarNote'
        | 'costCategory'
    >
): UdhaarHoldOptions | null {
    if (!bill.isUdhar) return null;
    const total = Number(bill.total);
    if (!Number.isFinite(total) || total <= 0) return null;
    const paid =
        bill.udharPaidAmount !== undefined && Number.isFinite(Number(bill.udharPaidAmount))
            ? Math.max(0, Number(bill.udharPaidAmount))
            : undefined;
    const udhar =
        bill.udharAmount !== undefined && Number.isFinite(Number(bill.udharAmount))
            ? Math.max(0, Number(bill.udharAmount))
            : undefined;
    const effectiveUdhar = udhar !== undefined ? udhar : Math.max(0, total - (paid ?? 0));
    if (effectiveUdhar <= 0) return null;

    return {
        isHold: true,
        linkToOtherCosts: true,
        customerName: bill.customerName,
        customerPhone: bill.customerPhone,
        udhaarNote: bill.udhaarNote,
        paidAmount: paid,
        udharAmount: udhar,
        costCategory: bill.costCategory === 'due' ? 'due' : 'borrow',
        date: Number.isFinite(Number(bill.date)) && Number(bill.date) > 0 ? Number(bill.date) : undefined,
    };
}

/**
 * Races an async Firestore operation against a bounded timeout so persistent-cache
 * writes cannot hold `isSyncingOfflineBillsLock` indefinitely if the network drops mid-sync.
 */
export async function withBoundedTimeout<T>(
    operation: Promise<T>,
    timeoutMs: number,
    timeoutMessage: string
): Promise<T> {
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    });
    try {
        return await Promise.race([operation, timeoutPromise]);
    } finally {
        if (timerId !== undefined) {
            clearTimeout(timerId);
        }
    }
}
