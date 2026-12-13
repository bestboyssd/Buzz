import { collection, deleteDoc, doc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { db, OperationType } from '../firebase';
import { getLocalSavedBuyPricesMap } from '../ProductsContext';
import {
    type StockBatch,
    type ProductUnitMode,
    type BatchUsageSlice,
} from '../batchUtils';

export interface CostBatch {
    id: string;
    costPrice: number;
    remainingQty?: number;
    quantity?: number;
    effectiveDate: number;
    createdAt: number;
    note?: string;
}

export interface Product {
    id?: string;
    name: string;
    price: number;
    costPrice?: number;
    costBatches?: CostBatch[];
    stock: number;
    category?: 'fresh' | 'frozen' | 'cold-drink' | string;
    unitMode?: ProductUnitMode;
    packSize?: number;
    trackBatches?: boolean;
    stockBatches?: StockBatch[];
    image?: string;
    createdAt: number;
    soldCount?: number;
    updatedAt?: number;
}

export interface BillItem {
    productId: string;
    name: string;
    price: number;
    costPrice?: number;
    quantity: number;
    batchesUsed?: BatchUsageSlice[];
}

// Helper: when online, upload directly to Firestore (with a 4s safety timeout); when offline, queue immediately in persistent IndexedDB cache.
export const commitOfflineReady = async (writePromise: Promise<any>, path: string, op: OperationType) => {
    const safeWrite = writePromise.catch((e) => {
        console.warn(`Firestore background sync warning (${op} on ${path}):`, e);
    });
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    await Promise.race([
        safeWrite,
        new Promise((resolve) => setTimeout(resolve, isOnline ? 4000 : 40)),
    ]);
};

export const normalizeCostBatches = (
    rawBatches: any,
    maxStockCap?: number
): CostBatch[] => {
    if (!Array.isArray(rawBatches) || rawBatches.length === 0) return [];
    let remainingCap =
        maxStockCap !== undefined && !isNaN(Number(maxStockCap))
            ? Math.max(0, Number(maxStockCap))
            : Infinity;
    const out: CostBatch[] = [];
    for (let i = 0; i < rawBatches.length; i++) {
        const b = rawBatches[i];
        if (!b || typeof b !== 'object') continue;
        const cp = Number(b.costPrice);
        const rawRem = Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0));
        if (isNaN(cp) || cp <= 0 || rawRem <= 0) continue;
        const clampedRem = remainingCap === Infinity ? rawRem : Math.min(rawRem, Math.max(0, remainingCap));
        if (clampedRem <= 0) continue;
        if (remainingCap !== Infinity) {
            remainingCap -= clampedRem;
        }
        out.push({
            id: String(b.id || `batch_${Date.now()}_${i}`),
            costPrice: cp,
            remainingQty: clampedRem,
            quantity: Math.max(clampedRem, Number(b.quantity ?? rawRem)),
            effectiveDate: Number(b.effectiveDate || b.createdAt) || Date.now(),
            createdAt: Number(b.createdAt) || Date.now(),
            ...(b.note ? { note: String(b.note) } : {}),
        });
    }
    return out;
};

/**
 * Resolves the currently active unit buy cost (purchase price) of a product.
 * - If legacy stock batches (`costBatches`) still have remaining units (> 0), returns the FIFO front batch's costPrice.
 * - Otherwise, returns `product.costPrice` if set (> 0).
 * - If no buy price is set, returns `0` (so unset products are excluded from profit calculation).
 */
export const getEffectiveProductCost = (
    product?: Partial<Product> | null,
    _atTimestamp: number = Date.now()
): number => {
    if (!product) return 0;
    const stockCap =
        product.stock !== undefined && !isNaN(Number(product.stock))
            ? Math.max(0, Number(product.stock))
            : undefined;
    const activeBatches = normalizeCostBatches(product.costBatches, stockCap);
    if (activeBatches.length > 0) {
        return Math.max(0, Number(activeBatches[0].costPrice) || 0);
    }
    if (typeof product.costPrice === 'number' && !isNaN(product.costPrice) && product.costPrice > 0) {
        return Math.max(0, Number(product.costPrice));
    }
    const savedMap = getLocalSavedBuyPricesMap();
    const idKey = product.id ? `id:${String(product.id).trim()}` : '';
    const nameKey = product.name ? `name:${String(product.name).toLowerCase().trim()}` : '';
    if (idKey && savedMap[idKey] !== undefined && Number(savedMap[idKey]) > 0) {
        return Math.max(0, Number(savedMap[idKey]));
    }
    if (nameKey && savedMap[nameKey] !== undefined && Number(savedMap[nameKey]) > 0) {
        return Math.max(0, Number(savedMap[nameKey]));
    }
    return 0;
};

export interface ProductFifoStatus {
    hasBuyPrice: boolean;
    activeUnitCost: number;
    nextUnitCost: number;
    hasLockedLegacyStock: boolean;
    lockedLegacyUnits: number;
    batches: CostBatch[];
}

export const getProductFifoStatus = (product?: Partial<Product> | null): ProductFifoStatus => {
    if (!product) {
        return {
            hasBuyPrice: false,
            activeUnitCost: 0,
            nextUnitCost: 0,
            hasLockedLegacyStock: false,
            lockedLegacyUnits: 0,
            batches: [],
        };
    }
    const stockCap =
        product.stock !== undefined && !isNaN(Number(product.stock))
            ? Math.max(0, Number(product.stock))
            : undefined;
    const batches = normalizeCostBatches(product.costBatches, stockCap);
    let baseCost =
        typeof product.costPrice === 'number' && !isNaN(product.costPrice) && product.costPrice > 0
            ? Math.max(0, Number(product.costPrice))
            : 0;
    if (baseCost <= 0) {
        const savedMap = getLocalSavedBuyPricesMap();
        const idKey = product.id ? `id:${String(product.id).trim()}` : '';
        const nameKey = product.name ? `name:${String(product.name).toLowerCase().trim()}` : '';
        if (idKey && savedMap[idKey] !== undefined && Number(savedMap[idKey]) > 0) {
            baseCost = Math.max(0, Number(savedMap[idKey]));
        } else if (nameKey && savedMap[nameKey] !== undefined && Number(savedMap[nameKey]) > 0) {
            baseCost = Math.max(0, Number(savedMap[nameKey]));
        }
    }
    const activeUnitCost = batches.length > 0 ? batches[0].costPrice : baseCost;
    const nextUnitCost = baseCost > 0 ? baseCost : activeUnitCost;
    const lockedLegacyUnits = batches.reduce(
        (sum, b) => sum + Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0)),
        0
    );
    const hasLockedLegacyStock =
        lockedLegacyUnits > 0 &&
        nextUnitCost > 0 &&
        batches.some((b) => Number(b.costPrice) !== nextUnitCost);

    return {
        hasBuyPrice: activeUnitCost > 0 || nextUnitCost > 0,
        activeUnitCost,
        nextUnitCost,
        hasLockedLegacyStock,
        lockedLegacyUnits: hasLockedLegacyStock ? lockedLegacyUnits : 0,
        batches,
    };
};

/**
 * Computes the updated `{ costPrice, costBatches }` when an admin sets or updates a product's buy price.
 */
export const buildUpdatedCostStateForPriceChange = (
    product: Partial<Product> | null | undefined,
    newCostPrice: number
): { costPrice: number; costBatches: CostBatch[] } => {
    const cleanNewCost = Math.min(10000, Math.max(0, Number(newCostPrice) || 0));
    if (cleanNewCost <= 0 || !product) {
        return { costPrice: 0, costBatches: [] };
    }

    const currentStock = Math.max(0, Number(product.stock) || 0);
    const prevBaseCost =
        typeof product.costPrice === 'number' && !isNaN(product.costPrice) && product.costPrice > 0
            ? Number(product.costPrice)
            : 0;
    const existingBatches = normalizeCostBatches(product.costBatches, currentStock);

    if (currentStock <= 0 || (prevBaseCost <= 0 && existingBatches.length === 0)) {
        return { costPrice: cleanNewCost, costBatches: [] };
    }

    const alreadyQueuedUnits = existingBatches.reduce(
        (sum, b) => sum + Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0)),
        0
    );
    const unqueuedCurrentStock = Math.max(0, currentStock - alreadyQueuedUnits);
    const nextBatches: CostBatch[] = existingBatches.map((b) => ({ ...b }));

    if (unqueuedCurrentStock > 0 && prevBaseCost > 0 && prevBaseCost !== cleanNewCost) {
        const lastBatch = nextBatches[nextBatches.length - 1];
        if (lastBatch && Number(lastBatch.costPrice) === prevBaseCost) {
            const nextRem = Math.max(0, Number(lastBatch.remainingQty ?? lastBatch.quantity ?? 0)) + unqueuedCurrentStock;
            lastBatch.remainingQty = nextRem;
            lastBatch.quantity = Math.max(Number(lastBatch.quantity || 0), nextRem);
        } else {
            const now = Date.now();
            nextBatches.push({
                id: `batch_${now}_${Math.random().toString(36).slice(2, 6)}`,
                costPrice: prevBaseCost,
                remainingQty: unqueuedCurrentStock,
                quantity: unqueuedCurrentStock,
                effectiveDate: now,
                createdAt: now,
                note: `Locked ${unqueuedCurrentStock} units at ₹${prevBaseCost}`,
            });
        }
    }

    while (
        nextBatches.length > 0 &&
        Number(nextBatches[nextBatches.length - 1].costPrice) === cleanNewCost
    ) {
        nextBatches.pop();
    }

    return {
        costPrice: cleanNewCost,
        costBatches: nextBatches,
    };
};

/**
 * Consumes `saleQty` units from the product's FIFO `costBatches` (if any).
 */
export const consumeProductCostBatchesForSale = (
    product: Partial<Product> | null | undefined,
    saleQty: number
): { unitCostPrice: number; updatedCostBatches: CostBatch[] } => {
    const qty = Math.max(1, Number(saleQty) || 1);
    if (!product) {
        return { unitCostPrice: 0, updatedCostBatches: [] };
    }
    const stockCap =
        product.stock !== undefined && !isNaN(Number(product.stock))
            ? Math.max(0, Number(product.stock))
            : undefined;
    const batches = normalizeCostBatches(product.costBatches, stockCap);
    const baseCost =
        typeof product.costPrice === 'number' && !isNaN(product.costPrice) && product.costPrice > 0
            ? Number(product.costPrice)
            : 0;

    if (batches.length === 0) {
        return {
            unitCostPrice: baseCost > 0 ? baseCost : 0,
            updatedCostBatches: [],
        };
    }

    let remainingToSell = qty;
    let totalCost = 0;
    let pricedUnits = 0;
    const updatedCostBatches: CostBatch[] = [];

    for (const b of batches) {
        const rem = Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0));
        if (rem <= 0) continue;
        if (remainingToSell > 0) {
            const take = Math.min(rem, remainingToSell);
            totalCost += take * Number(b.costPrice);
            pricedUnits += take;
            remainingToSell -= take;
            const left = rem - take;
            if (left > 0) {
                updatedCostBatches.push({
                    ...b,
                    remainingQty: left,
                });
            }
        } else {
            updatedCostBatches.push({
                ...b,
                remainingQty: rem,
            });
        }
    }

    if (remainingToSell > 0 && baseCost > 0) {
        totalCost += remainingToSell * baseCost;
        pricedUnits += remainingToSell;
    }

    const unitCostPrice =
        pricedUnits > 0 ? Math.round((totalCost / pricedUnits) * 10000) / 10000 : 0;

    return {
        unitCostPrice,
        updatedCostBatches,
    };
};

/**
 * Restores `restoredQty` units at `restoredUnitCost` back into `costBatches` when a bill is voided/deleted.
 */
export const restoreProductCostBatchesFromDeletedSale = (
    product: Partial<Product> | null | undefined,
    restoredQty: number,
    restoredUnitCost?: number
): CostBatch[] => {
    const qty = Math.max(0, Number(restoredQty) || 0);
    const unitCost = Number(restoredUnitCost) || 0;
    const existingBatches = normalizeCostBatches(product?.costBatches);
    const baseCost =
        typeof product?.costPrice === 'number' && !isNaN(product.costPrice) && product.costPrice > 0
            ? Number(product.costPrice)
            : 0;

    if (qty <= 0 || unitCost <= 0 || unitCost === baseCost) {
        return existingBatches;
    }

    const nextBatches = existingBatches.map((b) => ({ ...b }));
    if (nextBatches.length > 0 && Number(nextBatches[0].costPrice) === unitCost) {
        const nextRem = Math.max(0, Number(nextBatches[0].remainingQty ?? nextBatches[0].quantity ?? 0)) + qty;
        nextBatches[0].remainingQty = nextRem;
        nextBatches[0].quantity = Math.max(Number(nextBatches[0].quantity || 0), nextRem);
        return nextBatches;
    }

    const now = Date.now();
    return [
        {
            id: `batch_restored_${now}_${Math.random().toString(36).slice(2, 6)}`,
            costPrice: unitCost,
            remainingQty: qty,
            quantity: qty,
            effectiveDate: now,
            createdAt: now,
            note: `Restored ${qty} units at ₹${unitCost}`,
        },
        ...nextBatches,
    ];
};

export const getUpcomingCostBatch = (
    _product?: Partial<Product> | null,
    _now: number = Date.now()
): CostBatch | null => null;

export interface Bill {
    id?: string;
    items: BillItem[];
    total: number;
    date: number;
    status?: 'completed' | 'on_hold';
    pendingOfflineSync?: boolean;
    userId?: string;
    userName?: string;
    userEmail?: string;
    customerName?: string;
    customerPhone?: string;
    udhaarNote?: string;
    isUdhar?: boolean;
    udharPaidAmount?: number;
    udharAmount?: number;
    linkedOtherCostId?: string;
    costCategory?: 'borrow' | 'due';
}

export interface UdhaarHoldOptions {
    isHold: boolean;
    customerName?: string;
    customerPhone?: string;
    udhaarNote?: string;
    paidAmount?: number;
    udharAmount?: number;
    linkToOtherCosts?: boolean;
    costCategory?: 'borrow' | 'due';
    date?: number;
}

export interface UdharPaymentSplit {
    billTotal: number;
    paidAmount: number;
    udharAmount: number;
    isPartialUdhar: boolean;
}

export const resolveUdharPaymentSplit = (
    rawTotal: number,
    rawPaidAmount?: number | null,
    rawUdharAmount?: number | null
): UdharPaymentSplit => {
    const billTotal = Math.min(10000, Math.max(0, Math.round((Number(rawTotal) || 0) * 100) / 100));
    if (billTotal <= 0) {
        return { billTotal: 0, paidAmount: 0, udharAmount: 0, isPartialUdhar: false };
    }
    let paidAmount = 0;
    if (rawPaidAmount !== undefined && rawPaidAmount !== null && !Number.isNaN(Number(rawPaidAmount))) {
        paidAmount = Math.min(billTotal, Math.max(0, Math.round(Number(rawPaidAmount) * 100) / 100));
    } else if (
        rawUdharAmount !== undefined &&
        rawUdharAmount !== null &&
        !Number.isNaN(Number(rawUdharAmount)) &&
        Number(rawUdharAmount) >= 0 &&
        Number(rawUdharAmount) <= billTotal
    ) {
        const clampedUdhar = Math.min(billTotal, Math.max(0, Math.round(Number(rawUdharAmount) * 100) / 100));
        paidAmount = Math.max(0, Math.round((billTotal - clampedUdhar) * 100) / 100);
    }
    const udharAmount = Math.max(0, Math.round((billTotal - paidAmount) * 100) / 100);
    return {
        billTotal,
        paidAmount,
        udharAmount,
        isPartialUdhar: paidAmount > 0 && udharAmount > 0,
    };
};

export interface PartialUdharInputPairResult {
    paidInput: string;
    udharInput: string;
    paidAmount: number;
    udharAmount: number;
    wasClamped: boolean;
}

/**
 * Normalizes and clamps user input for Partial Payment & Udhar so that:
 * 1. The user can NEVER enter a value >= billTotal in either "Paid Now" or "On Udhar"
 *    (preventing "999999999" paid and "0" Udhar, or "0" paid and "100%" Udhar when typing into On Udhar).
 * 2. Specifically, when billTotal > 1 (or integer), the maximum allowed partial value in either field
 *    is `billTotal - 1` (if integer) or `billTotal - 0.01` (if fractional), ensuring at least ₹1 (or ₹0.01)
 *    always remains on the other side of the split.
 * 3. Both `paidInput` and `udharInput` strings stay strictly synchronized (`paidAmount + udharAmount === billTotal`).
 */
export const computePartialUdharInputPair = (
    rawTotal: number,
    changedField: 'paid' | 'udhar',
    rawInput: string,
    allowZeroPaid: boolean = false
): PartialUdharInputPairResult => {
    const billTotal = Math.min(10000, Math.max(0, Math.round((Number(rawTotal) || 0) * 100) / 100));
    const cleaned = String(rawInput ?? '').replace(/[^0-9.]/g, '');
    const dotParts = cleaned.split('.');
    const normalized =
        dotParts.length > 1
            ? `${dotParts[0]}.${dotParts.slice(1).join('').slice(0, 2)}`
            : cleaned;

    if (billTotal <= 0) {
        return {
            paidInput: '',
            udharInput: '0',
            paidAmount: 0,
            udharAmount: 0,
            wasClamped: false,
        };
    }

    // Maximum partial amount allowed on either side so at least ₹1 (for bills > ₹1 without decimals)
    // or ₹0.01 (for bills <= ₹1 or decimal inputs) stays on the opposite side.
    const hasDecimalInInput = normalized.includes('.');
    const isWholeBill = Math.abs(billTotal - Math.round(billTotal)) < 1e-6;
    const minStep = billTotal > 1 && isWholeBill && !hasDecimalInInput ? 1 : 0.01;
    const maxPartialVal = Math.max(0, Math.round((billTotal - minStep) * 100) / 100);

    if (normalized === '' || normalized === '.') {
        if (changedField === 'paid') {
            return {
                paidInput: normalized,
                udharInput: String(billTotal),
                paidAmount: 0,
                udharAmount: billTotal,
                wasClamped: false,
            };
        }
        // When clearing "On Udhar", keep at least minStep on Udhar if !allowZeroPaid
        const defaultUdhar = allowZeroPaid ? 0 : Math.min(billTotal, minStep);
        const remPaid = Math.max(0, Math.round((billTotal - defaultUdhar) * 100) / 100);
        return {
            paidInput: remPaid > 0 ? String(remPaid) : '',
            udharInput: normalized,
            paidAmount: remPaid,
            udharAmount: defaultUdhar,
            wasClamped: false,
        };
    }

    const parsed = parseFloat(normalized);
    if (Number.isNaN(parsed)) {
        return {
            paidInput: '',
            udharInput: String(billTotal),
            paidAmount: 0,
            udharAmount: billTotal,
            wasClamped: false,
        };
    }

    const roundedVal = Math.max(0, Math.round(parsed * 100) / 100);

    if (changedField === 'paid') {
        const wasClamped = roundedVal > maxPartialVal;
        const clampedPaid = Math.min(maxPartialVal, roundedVal);
        const remUdhar = Math.max(0, Math.round((billTotal - clampedPaid) * 100) / 100);
        return {
            paidInput: wasClamped ? String(clampedPaid) : normalized,
            udharInput: String(remUdhar),
            paidAmount: clampedPaid,
            udharAmount: remUdhar,
            wasClamped,
        };
    } else {
        const maxUdharVal = allowZeroPaid ? billTotal : maxPartialVal;
        const minUdharVal = minStep;
        const wasClamped = roundedVal > maxUdharVal || (roundedVal <= 0 && billTotal > 0);
        const clampedUdhar = Math.min(
            maxUdharVal,
            Math.max(roundedVal <= 0 ? minUdharVal : 0, roundedVal)
        );
        const remPaid = Math.max(0, Math.round((billTotal - clampedUdhar) * 100) / 100);
        return {
            paidInput: String(remPaid),
            udharInput: wasClamped ? String(clampedUdhar) : normalized,
            paidAmount: remPaid,
            udharAmount: clampedUdhar,
            wasClamped,
        };
    }
};

export const getUdhaarOtherCostDocId = (billId: string): string => `udhaar_bill_${billId}`;

export const syncUdhaarOtherCost = async (
    billId: string,
    total: number,
    options: UdhaarHoldOptions,
    ownerId?: string,
    existingCostId?: string
): Promise<string | undefined> => {
    const costId = existingCostId || getUdhaarOtherCostDocId(billId);
    const split = resolveUdharPaymentSplit(total, options.paidAmount, options.udharAmount);
    if (!options.isHold || !options.linkToOtherCosts || split.udharAmount <= 0) {
        await removeUdhaarOtherCost(billId, existingCostId);
        return undefined;
    }

    const rawName = (options.customerName || '').trim();
    const hasCustomName = rawName.length > 0 && rawName.toLowerCase() !== 'walk-in customer';
    const custName = hasCustomName ? rawName : '';
    const custPhone = (options.customerPhone || '').trim();
    const note = (options.udhaarNote || '').trim();
    const shortBill = billId.slice(-5).toUpperCase();
    const fullTitle = hasCustomName ? `Udhar · ${rawName}` : `Udhar Bill #${shortBill}`;

    const recordDate =
        options.date !== undefined && Number.isFinite(Number(options.date)) && Number(options.date) > 0
            ? Number(options.date)
            : Date.now();
    const record = {
        id: costId,
        title: fullTitle,
        name: fullTitle,
        amount: split.udharAmount,
        billTotal: split.billTotal,
        paidAmount: split.paidAmount,
        udharAmount: split.udharAmount,
        category: options.costCategory === 'due' ? 'due' : 'borrow',
        date: recordDate,
        ownerId: ownerId || 'offline_user',
        linkedBillId: billId,
        customerName: custName,
        customerPhone: custPhone,
        udhaarNote: note,
    };

    try {
        const raw = localStorage.getItem('local_other_costs_fallback');
        const list = raw ? JSON.parse(raw) : [];
        const safeList = Array.isArray(list) ? list : [];
        const filtered = safeList.filter((c: any) => c && c.id !== costId && c.linkedBillId !== billId);
        const updated = [record, ...filtered];
        localStorage.setItem('local_other_costs_fallback', JSON.stringify(updated));
        window.dispatchEvent(new CustomEvent('otherCostsUpdated', { detail: updated }));
    } catch {}

    await commitOfflineReady(
        setDoc(doc(db, 'other_costs', costId), record, { merge: true }),
        `other_costs/${costId}`,
        OperationType.UPDATE
    );

    return costId;
};

export const removeUdhaarOtherCost = async (billId: string, explicitCostId?: string): Promise<void> => {
    const cleanBillId = String(billId || '').trim();
    if (!cleanBillId && !explicitCostId) return;
    const deterministicId = cleanBillId ? getUdhaarOtherCostDocId(cleanBillId) : '';
    const idsToRemove = new Set<string>();
    if (deterministicId) idsToRemove.add(deterministicId);
    if (explicitCostId && String(explicitCostId).trim()) {
        idsToRemove.add(String(explicitCostId).trim());
    }

    try {
        const raw = localStorage.getItem('local_other_costs_fallback');
        if (raw) {
            const list = JSON.parse(raw);
            if (Array.isArray(list)) {
                list.forEach((c: any) => {
                    if (
                        c?.id &&
                        ((cleanBillId && String(c.linkedBillId || '').trim() === cleanBillId) ||
                            (deterministicId && String(c.id).trim() === deterministicId))
                    ) {
                        idsToRemove.add(String(c.id).trim());
                    }
                });
                const next = list.filter(
                    (c: any) =>
                        c &&
                        !idsToRemove.has(String(c.id || '').trim()) &&
                        (!cleanBillId || String(c.linkedBillId || '').trim() !== cleanBillId)
                );
                localStorage.setItem('local_other_costs_fallback', JSON.stringify(next));
                window.dispatchEvent(new CustomEvent('otherCostsUpdated', { detail: next }));
                window.dispatchEvent(new CustomEvent('localOtherCostsUpdated', { detail: next }));
            }
        }
    } catch {}

    // Also query Firestore for any other_costs documents referencing linkedBillId === cleanBillId
    if (cleanBillId && (typeof navigator === 'undefined' || navigator.onLine)) {
        try {
            const q = query(collection(db, 'other_costs'), where('linkedBillId', '==', cleanBillId));
            const snap: any = await Promise.race([
                getDocs(q),
                new Promise((_, reject) => setTimeout(() => reject(new Error('query timeout')), 1500)),
            ]);
            if (snap && typeof snap.forEach === 'function') {
                snap.forEach((docSnap: any) => {
                    if (docSnap?.id) idsToRemove.add(String(docSnap.id));
                });
            }
        } catch {}
    }

    await Promise.all(
        Array.from(idsToRemove).map((cid) =>
            commitOfflineReady(
                deleteDoc(doc(db, 'other_costs', cid)),
                `other_costs/${cid}`,
                OperationType.DELETE
            )
        )
    );
};

export interface SyncConflictItem {
    productId: string;
    name: string;
    productName?: string;
    requestedQty: number;
    availableStock: number;
}

export interface SyncConflictRecord {
    id: string;
    billId: string;
    items: BillItem[];
    conflictingItems: SyncConflictItem[];
    conflicts?: SyncConflictItem[];
    total: number;
    billDate: number;
    createdAt?: number;
    failedAt: number;
    conflictDetectedAt?: number;
    userId: string;
    userName: string;
    userEmail: string;
    isUdhar?: boolean;
    udharPaidAmount?: number;
    udharAmount?: number;
    customerName?: string;
    customerPhone?: string;
    udhaarNote?: string;
    linkedOtherCostId?: string;
    costCategory?: 'borrow' | 'due';
    reason: string;
    status: 'unresolved' | 'resolved_voided' | 'resolved_forced' | 'resolved_force_approved' | 'resolved_retried';
    resolvedAt?: number;
    resolvedBy?: string;
}

const OFFLINE_PENDING_BILLS_KEY = 'offline_pending_bills_v1';

export const getOfflinePendingBills = (): Bill[] => {
    try {
        const raw = localStorage.getItem(OFFLINE_PENDING_BILLS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed;
        }
    } catch {}
    return [];
};

export const saveOfflinePendingBills = (bills: Bill[]) => {
    try {
        if (bills.length === 0) {
            localStorage.removeItem(OFFLINE_PENDING_BILLS_KEY);
        } else {
            localStorage.setItem(OFFLINE_PENDING_BILLS_KEY, JSON.stringify(bills));
        }
        window.dispatchEvent(
            new CustomEvent('offlineQueueUpdated', { detail: { count: bills.length } })
        );
    } catch {}
};

export const removeOfflinePendingBill = (billId: string) => {
    const current = getOfflinePendingBills();
    const next = current.filter((b) => b.id !== billId);
    saveOfflinePendingBills(next);
};
