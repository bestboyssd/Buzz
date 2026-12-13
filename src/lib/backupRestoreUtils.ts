import { resolveUdharPaymentSplit, getUdhaarOtherCostDocId, type Bill } from './firestore/costBatchUtils';

export type NormalizedOtherCostCategory = 'expense' | 'borrow' | 'due' | 'other';

export interface NormalizedOtherCostRecord {
    id: string;
    title: string;
    name: string;
    amount: number;
    category: NormalizedOtherCostCategory;
    date: number;
    ownerId: string;
    linkedBillId?: string;
    customerName?: string;
    customerPhone?: string;
    udhaarNote?: string;
    billTotal?: number;
    paidAmount?: number;
    udharAmount?: number;
    [key: string]: unknown;
}

export interface BackupSnapshotScope {
    hasProducts: boolean;
    hasBills: boolean;
    hasOtherCosts: boolean;
    hasSettings: boolean;
    hasActivityLogs: boolean;
    hasSyncConflicts: boolean;
    hasSecurityAlerts: boolean;
    hasZReports: boolean;
    hasBuyPrices: boolean;
    isCompleteStoreSnapshot: boolean;
}

export const PLACEHOLDER_OMITTED_IMAGE = '[omitted-in-auto-backup]';

export function isPlaceholderOmittedImage(value: unknown): boolean {
    if (typeof value !== 'string') return true;
    const trimmed = value.trim();
    return trimmed.length === 0 || trimmed === PLACEHOLDER_OMITTED_IMAGE;
}

export function sanitizeFirestoreDocId(rawId: unknown, fallbackId: string): string {
    const clean = String(rawId ?? '')
        .trim()
        .replace(/\/+/g, '_');
    if (clean.length > 0 && clean !== '.' && clean !== '..') {
        return clean;
    }
    return String(fallbackId).trim().replace(/\/+/g, '_') || `doc_${Date.now()}`;
}

export function parseBackupTimestamp(raw: unknown, fallbackTs: number = Date.now()): number {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        return raw;
    }
    if (raw && typeof raw === 'object') {
        const obj = raw as { seconds?: unknown; toMillis?: unknown };
        if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
            return obj.seconds * 1000;
        }
        if (typeof obj.toMillis === 'function') {
            const ms = Number((obj.toMillis as () => unknown)());
            if (Number.isFinite(ms) && ms > 0) return ms;
        }
    }
    if (typeof raw === 'string' && raw.trim().length > 0) {
        const asNum = Number(raw);
        if (Number.isFinite(asNum) && asNum > 0) return asNum;
        const parsed = Date.parse(raw);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return fallbackTs;
}

export function sanitizeBackupFirestoreValue<T>(value: T): T {
    if (value === null || value === undefined) return value;
    if (typeof value === 'number') {
        return (Number.isFinite(value) ? value : 0) as T;
    }
    if (Array.isArray(value)) {
        return value
            .filter((item) => item !== undefined)
            .map((item) => sanitizeBackupFirestoreValue(item)) as T;
    }
    if (typeof value === 'object') {
        const obj = value as Record<string, unknown>;
        if (typeof obj.seconds === 'number' && Object.keys(obj).length <= 2) {
            return (obj.seconds * 1000) as T;
        }
        const cleaned: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) {
            if (v !== undefined) {
                cleaned[k] = sanitizeBackupFirestoreValue(v);
            }
        }
        return cleaned as T;
    }
    return value;
}

/**
 * Filters out transient or session-destructive `settings/*` documents from JSON backups
 * (e.g., transient Gemini RPC docs, old backup logs, `active_carts`, `latest_full_snapshot`,
 * and `security_status` whose `forcedLogoutAt` would immediately sign out the restoring admin).
 */
export function isPortableSettingDocId(docId: string): boolean {
    const clean = String(docId || '').trim();
    if (!clean) return false;
    if (
        clean === 'latest_full_snapshot' ||
        clean === 'security_status' ||
        clean === 'active_carts' ||
        clean === 'ai_bridge_config'
    ) {
        return false;
    }
    if (clean.startsWith('ai_rpc_req_') || clean.startsWith('backup_')) {
        return false;
    }
    return true;
}

/**
 * Returns `true` when restoring a setting doc should merge into existing fields (e.g., user profiles
 * so live presence fields aren't clobbered), and `false` for authoritative full-replacement docs
 * like `blocked_accounts`, `deleted_accounts` (never merge per architecture invariant), `product_buy_prices`,
 * `z_reports_snapshot`, and `admin_pin`.
 */
export function shouldMergeSettingOnRestore(docId: string): boolean {
    const clean = String(docId || '').trim();
    return clean.startsWith('profile_') || clean.startsWith('attempts_');
}

export function normalizeOtherCostCategory(raw: unknown): NormalizedOtherCostCategory {
    const lower = String(raw ?? '').trim().toLowerCase();
    if (lower === 'expense' || lower === 'expenses') return 'expense';
    if (lower === 'borrow' || lower === 'udhar' || lower === 'udhaar' || lower === 'credit') return 'borrow';
    if (lower === 'due' || lower === 'dues') return 'due';
    return 'other';
}

export function normalizeOtherCostRecord(
    rawCost: Record<string, unknown>,
    idx: number,
    fallbackOwnerId: string
): NormalizedOtherCostRecord {
    const nestedData =
        rawCost.data && typeof rawCost.data === 'object' && !Array.isArray(rawCost.data)
            ? (rawCost.data as Record<string, unknown>)
            : null;
    const payload: Record<string, unknown> = nestedData
        ? { ...nestedData, ...rawCost, id: rawCost.id || nestedData.id }
        : { ...rawCost };

    const dateVal = parseBackupTimestamp(payload.date ?? payload.createdAt ?? payload.timestamp);
    const docId = sanitizeFirestoreDocId(payload.id, `cost_${dateVal}_${idx}`);
    const rawAmount = Number(payload.amount);
    const safeAmount =
        Number.isFinite(rawAmount) && rawAmount >= 0
            ? Math.round(rawAmount * 100) / 100
            : 0;
    const titleStr = String(payload.title || payload.name || 'Untitled Expense').trim() || 'Untitled Expense';

    const cleaned: NormalizedOtherCostRecord = {
        ...payload,
        id: docId,
        title: titleStr,
        name: String(payload.name || titleStr).trim() || titleStr,
        amount: safeAmount,
        category: normalizeOtherCostCategory(payload.category),
        date: dateVal,
        ownerId: String(payload.ownerId || fallbackOwnerId || ''),
    };

    delete cleaned.data;

    if (cleaned.linkedBillId !== undefined) {
        const cleanLinked = String(cleaned.linkedBillId || '').trim();
        if (cleanLinked) {
            cleaned.linkedBillId = cleanLinked;
        } else {
            delete cleaned.linkedBillId;
        }
    } else if (docId.startsWith('udhaar_bill_')) {
        const inferredBillId = docId.replace(/^udhaar_bill_/, '').trim();
        if (inferredBillId) {
            cleaned.linkedBillId = inferredBillId;
        }
    }

    if (cleaned.billTotal !== undefined) {
        const num = Number(cleaned.billTotal);
        if (Number.isFinite(num) && num >= 0) cleaned.billTotal = num;
        else delete cleaned.billTotal;
    }
    if (cleaned.paidAmount !== undefined) {
        const num = Number(cleaned.paidAmount);
        if (Number.isFinite(num) && num >= 0) cleaned.paidAmount = num;
        else delete cleaned.paidAmount;
    }
    if (cleaned.udharAmount !== undefined) {
        const num = Number(cleaned.udharAmount);
        if (Number.isFinite(num) && num >= 0) cleaned.udharAmount = num;
        else delete cleaned.udharAmount;
    }

    return sanitizeBackupFirestoreValue(cleaned);
}

/**
 * Ensures every active Udhar bill has a corresponding `other_costs` ledger record
 * without touching any manual non-linked expenses/dues/other costs.
 */
export function reconcileUdharOtherCostsWithBills(
    otherCosts: readonly NormalizedOtherCostRecord[],
    bills: readonly Bill[],
    fallbackOwnerId: string
): NormalizedOtherCostRecord[] {
    const byId = new Map<string, NormalizedOtherCostRecord>();
    const linkedBillIdsPresent = new Set<string>();

    for (const cost of otherCosts) {
        if (!cost || !cost.id) continue;
        byId.set(cost.id, cost);
        if (cost.linkedBillId) {
            linkedBillIdsPresent.add(String(cost.linkedBillId).trim());
        } else if (cost.id.startsWith('udhaar_bill_')) {
            const inferred = cost.id.replace(/^udhaar_bill_/, '').trim();
            if (inferred) linkedBillIdsPresent.add(inferred);
        }
    }

    for (const bill of bills) {
        if (!bill || !bill.id) continue;
        const isUdharBill = Boolean(bill.isUdhar || (bill as { status?: string }).status === 'on_udhar');
        if (!isUdharBill) continue;
        const billId = String(bill.id).trim();
        if (!billId || linkedBillIdsPresent.has(billId)) continue;

        const split = resolveUdharPaymentSplit(bill.total, bill.udharPaidAmount, bill.udharAmount);
        if (split.udharAmount <= 0) continue;

        const costId = sanitizeFirestoreDocId(
            bill.linkedOtherCostId || getUdhaarOtherCostDocId(billId),
            getUdhaarOtherCostDocId(billId)
        );
        if (byId.has(costId)) continue;

        const rawName = String(bill.customerName || '').trim();
        const hasCustomName = rawName.length > 0 && rawName.toLowerCase() !== 'walk-in customer';
        const shortBill = billId.slice(-5).toUpperCase();
        const title = hasCustomName ? `Udhar · ${rawName}` : `Udhar Bill #${shortBill}`;

        byId.set(costId, {
            id: costId,
            title,
            name: title,
            amount: split.udharAmount,
            billTotal: split.billTotal,
            paidAmount: split.paidAmount,
            udharAmount: split.udharAmount,
            category: bill.costCategory === 'due' ? 'due' : 'borrow',
            date: parseBackupTimestamp(bill.date),
            ownerId: String(bill.userId || fallbackOwnerId || ''),
            linkedBillId: billId,
            customerName: hasCustomName ? rawName : '',
            customerPhone: String(bill.customerPhone || '').trim(),
            udhaarNote: String(bill.udhaarNote || '').trim(),
        });
        linkedBillIdsPresent.add(billId);
    }

    return Array.from(byId.values()).sort((a, b) => (Number(b.date) || 0) - (Number(a.date) || 0));
}

/**
 * Merges two product representations without allowing `undefined`, empty strings, or
 * Cloudflare nightly-backup image placeholders to overwrite a valid image, buy price,
 * or FIFO/stock batch arrays.
 */
export function mergeProductRecordPreservingMedia(
    existing: Record<string, unknown>,
    incoming: Record<string, unknown>
): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...existing };
    for (const [key, val] of Object.entries(incoming)) {
        if (val === undefined) continue;
        if (key === 'image') {
            if (!isPlaceholderOmittedImage(val)) {
                merged.image = val;
            }
            continue;
        }
        if (key === 'costBatches' || key === 'stockBatches') {
            if (Array.isArray(val) && val.length > 0) {
                merged[key] = val;
            } else if (!Array.isArray(merged[key]) || (merged[key] as unknown[]).length === 0) {
                merged[key] = val;
            }
            continue;
        }
        merged[key] = val;
    }
    if (isPlaceholderOmittedImage(merged.image)) {
        delete merged.image;
    }
    return merged;
}

export function detectBackupSnapshotScope(rawInput: Record<string, unknown>): BackupSnapshotScope {
    const rawSettings = Array.isArray(rawInput.settings) ? rawInput.settings : [];
    const embeddedDoc = rawSettings.find(
        (s) => s && typeof s === 'object' && String((s as { id?: unknown }).id || '') === 'latest_full_snapshot'
    ) as Record<string, unknown> | undefined;
    const embedded: Record<string, unknown> =
        embeddedDoc?.data && typeof embeddedDoc.data === 'object'
            ? (embeddedDoc.data as Record<string, unknown>)
            : embeddedDoc || {};

    const hasProducts = Array.isArray(rawInput.products) || Array.isArray(embedded.products);
    const hasBills =
        Array.isArray(rawInput.bills) ||
        Array.isArray(rawInput.transactions) ||
        Array.isArray(rawInput.receipts) ||
        Array.isArray(embedded.bills);
    const hasOtherCosts =
        Array.isArray(rawInput.other_costs) ||
        Array.isArray(rawInput.otherCosts) ||
        Array.isArray(embedded.other_costs);
    const hasSettings = Array.isArray(rawInput.settings) || Array.isArray(embedded.settings);
    const hasActivityLogs =
        Array.isArray(rawInput.activity_logs) ||
        Array.isArray(rawInput.activityLogs) ||
        Array.isArray(embedded.activity_logs);
    const hasSyncConflicts =
        Array.isArray(rawInput.sync_conflicts) ||
        Array.isArray(rawInput.syncConflicts) ||
        Array.isArray(embedded.sync_conflicts);
    const hasSecurityAlerts =
        Array.isArray(rawInput.security_alerts) ||
        Array.isArray(rawInput.securityAlerts) ||
        Array.isArray(embedded.security_alerts);
    const hasZReports =
        Array.isArray(rawInput.z_reports) ||
        Array.isArray(rawInput.zReports) ||
        Array.isArray(embedded.z_reports);
    const hasBuyPrices = Boolean(
        rawInput.product_buy_prices || rawInput.productBuyPrices || embedded.product_buy_prices
    );

    const isCompleteStoreSnapshot = hasProducts && hasBills && hasOtherCosts;

    return {
        hasProducts,
        hasBills,
        hasOtherCosts,
        hasSettings,
        hasActivityLogs,
        hasSyncConflicts,
        hasSecurityAlerts,
        hasZReports,
        hasBuyPrices,
        isCompleteStoreSnapshot,
    };
}

/**
 * Splits documents into Firestore writeBatch chunks bounded by BOTH document count
 * (`<= maxDocsPerBatch`, safely below Firestore's 500-write limit) AND serialized byte size
 * (`<= maxBytesPerBatch`, safely below Firestore's 10MB request payload limit for base64 images).
 */
export function chunkDocumentsForFirestoreBatch<T>(
    items: readonly T[],
    maxDocsPerBatch: number = 250,
    maxBytesPerBatch: number = 3_500_000
): T[][] {
    const safeMaxDocs = Math.max(1, Math.min(450, Math.floor(maxDocsPerBatch)));
    const safeMaxBytes = Math.max(64_000, Math.floor(maxBytesPerBatch));
    const chunks: T[][] = [];
    let currentChunk: T[] = [];
    let currentBytes = 0;

    for (const item of items) {
        let itemBytes = 512;
        try {
            itemBytes = JSON.stringify(item).length * 2;
        } catch {
            itemBytes = 4096;
        }

        if (
            currentChunk.length > 0 &&
            (currentChunk.length >= safeMaxDocs || currentBytes + itemBytes > safeMaxBytes)
        ) {
            chunks.push(currentChunk);
            currentChunk = [];
            currentBytes = 0;
        }

        currentChunk.push(item);
        currentBytes += itemBytes;
    }

    if (currentChunk.length > 0) {
        chunks.push(currentChunk);
    }

    return chunks;
}

export function normalizeSecurityAlertRecord(
    rawAlert: Record<string, unknown>,
    idx: number
): Record<string, unknown> {
    const nestedData =
        rawAlert.data && typeof rawAlert.data === 'object' && !Array.isArray(rawAlert.data)
            ? (rawAlert.data as Record<string, unknown>)
            : null;
    const payload: Record<string, unknown> = nestedData
        ? { ...nestedData, ...rawAlert, id: rawAlert.id || nestedData.id }
        : { ...rawAlert };

    const ts = parseBackupTimestamp(payload.timestamp ?? payload.createdAt);
    const docId = sanitizeFirestoreDocId(payload.id, `alert_${ts}_${idx}`);
    const cleaned: Record<string, unknown> = {
        ...payload,
        id: docId,
        timestamp: ts,
    };
    delete cleaned.data;
    return sanitizeBackupFirestoreValue(cleaned);
}
