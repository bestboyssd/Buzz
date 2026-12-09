import {
    collection,
    deleteDoc,
    doc,
    setDoc,
    getDoc,
    runTransaction,
} from 'firebase/firestore';
import { db, OperationType } from '../firebase';
import { sqliteSaveBill, sqliteSaveProduct, sqliteDeleteBill } from '../sqliteAdapter';
import { publishStockTransitionAlerts, StockTransitionInput } from '../stockAlerts';
import { publishAtomicCheckoutToEdge } from '../cloudflareEvents';
import {
    consumeStockBatchesForSale,
    isFrozenCategory,
    restoreStockBatchesFromSale,
    normalizeStockBatches,
    type StockBatch,
    type BatchUsageSlice,
} from '../batchUtils';
import {
    getDeletedProductIds,
    getDeletedProductNames,
    saveLocalCostBatchesEntry,
} from '../ProductsContext';
import {
    type CostBatch,
    type Product,
    type BillItem,
    type Bill,
    type UdhaarHoldOptions,
    commitOfflineReady,
    normalizeCostBatches,
    consumeProductCostBatchesForSale,
    restoreProductCostBatchesFromDeletedSale,
    getUdhaarOtherCostDocId,
    syncUdhaarOtherCost,
    removeUdhaarOtherCost,
    getOfflinePendingBills,
    saveOfflinePendingBills,
    removeOfflinePendingBill,
    resolveUdharPaymentSplit,
} from './costBatchUtils';

export const addBill = async (bill: Omit<Bill, 'id'>) => {
    const newBillRef = doc(collection(db, 'bills'));
    const fullBill: Bill = {
        ...bill,
        id: newBillRef.id,
        date: Number(bill.date) || Date.now(),
        total: Math.min(10000, Math.max(0, Number(bill.total) || 0)),
    };
    sqliteSaveBill(fullBill).catch(() => {});
    await commitOfflineReady(
        setDoc(newBillRef, {
            items: fullBill.items,
            total: fullBill.total,
            date: fullBill.date,
            status: fullBill.status || 'completed',
            isUdhar: Boolean(fullBill.isUdhar),
            ...(fullBill.userId ? { userId: fullBill.userId } : {}),
            ...(fullBill.userName ? { userName: fullBill.userName } : {}),
            ...(fullBill.userEmail ? { userEmail: fullBill.userEmail } : {}),
            ...(fullBill.customerName ? { customerName: fullBill.customerName } : {}),
            ...(fullBill.customerPhone ? { customerPhone: fullBill.customerPhone } : {}),
            ...(fullBill.udhaarNote ? { udhaarNote: fullBill.udhaarNote } : {}),
            ...(fullBill.udharPaidAmount !== undefined ? { udharPaidAmount: fullBill.udharPaidAmount } : {}),
            ...(fullBill.udharAmount !== undefined ? { udharAmount: fullBill.udharAmount } : {}),
            ...(fullBill.linkedOtherCostId ? { linkedOtherCostId: fullBill.linkedOtherCostId } : {}),
            ...(fullBill.costCategory ? { costCategory: fullBill.costCategory } : {}),
        }),
        'bills',
        OperationType.CREATE
    );
};

export const checkoutNewBill = async (
    billItems: BillItem[],
    totalAmount: number,
    cashier?: { uid?: string; displayName?: string; email?: string },
    holdOptions?: UdhaarHoldOptions
) => {
    const billsColl = collection(db, 'bills');
    const newBillRef = doc(billsColl);
    const now = Date.now();

    const isHold = Boolean(holdOptions?.isHold);
    const clampedBillTotal = Math.min(10000, Math.max(0, Number(totalAmount) || 0));
    const udharSplit = isHold
        ? resolveUdharPaymentSplit(clampedBillTotal, holdOptions?.paidAmount, holdOptions?.udharAmount)
        : { billTotal: clampedBillTotal, paidAmount: clampedBillTotal, udharAmount: 0, isPartialUdhar: false };
    const custName = holdOptions?.customerName?.trim() || '';
    const custPhone = holdOptions?.customerPhone?.trim() || '';
    const udhaarNote = holdOptions?.udhaarNote?.trim() || '';
    const linkedCostId =
        isHold && holdOptions?.linkToOtherCosts && udharSplit.udharAmount > 0
            ? getUdhaarOtherCostDocId(newBillRef.id)
            : undefined;
    const costCategory =
        isHold && holdOptions?.linkToOtherCosts && udharSplit.udharAmount > 0
            ? holdOptions?.costCategory || 'borrow'
            : undefined;

    const billData: Bill = {
        id: newBillRef.id,
        items: billItems,
        total: clampedBillTotal,
        date: now,
        status: 'completed' as const,
        isUdhar: isHold && udharSplit.udharAmount > 0,
        ...(isHold && udharSplit.udharAmount > 0
            ? {
                  udharPaidAmount: udharSplit.paidAmount,
                  udharAmount: udharSplit.udharAmount,
              }
            : {}),
        userId: cashier?.uid || '',
        userName: cashier?.displayName || 'Staff',
        userEmail: cashier?.email || '',
        ...(custName ? { customerName: custName } : {}),
        ...(custPhone ? { customerPhone: custPhone } : {}),
        ...(udhaarNote ? { udhaarNote } : {}),
        ...(linkedCostId ? { linkedOtherCostId: linkedCostId } : {}),
        ...(costCategory ? { costCategory } : {}),
    };

    const firestoreBillDoc: Record<string, any> = {
        items: billItems,
        total: billData.total,
        date: billData.date,
        status: 'completed',
        isUdhar: billData.isUdhar,
        ...(isHold && udharSplit.udharAmount > 0
            ? {
                  udharPaidAmount: udharSplit.paidAmount,
                  udharAmount: udharSplit.udharAmount,
              }
            : {}),
        userId: billData.userId,
        userName: billData.userName,
        userEmail: billData.userEmail,
        ...(custName ? { customerName: custName } : {}),
        ...(custPhone ? { customerPhone: custPhone } : {}),
        ...(udhaarNote ? { udhaarNote } : {}),
        ...(linkedCostId ? { linkedOtherCostId: linkedCostId } : {}),
        ...(costCategory ? { costCategory } : {}),
    };

    // Aggregate quantities per productId to validate total required stock per product
    const aggregated = new Map<string, { productId: string; name: string; quantity: number }>();
    for (const item of billItems) {
        if (!item.productId) continue;
        const qty = Math.max(1, Number(item.quantity) || 1);
        const existing = aggregated.get(item.productId);
        if (existing) {
            existing.quantity += qty;
        } else {
            aggregated.set(item.productId, {
                productId: item.productId,
                name: item.name || 'Product',
                quantity: qty,
            });
        }
    }

    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

    if (isOnline && aggregated.size > 0) {
        let timedOut = false;
        try {
            const updatedProductsForCache: Product[] = [];
            const stockTransitionsForAlerts: StockTransitionInput[] = [];
            await Promise.race([
                runTransaction(db, async (tx) => {
                    updatedProductsForCache.length = 0;
                    stockTransitionsForAlerts.length = 0;
                    const entries = Array.from(aggregated.entries());
                    const snaps = await Promise.all(
                        entries.map(([productId]) => tx.get(doc(db, 'products', productId)))
                    );
                    if (timedOut) {
                        throw new Error('Transaction aborted after timeout');
                    }

                    const productSnaps = new Map<string, any>();
                    entries.forEach(([productId], idx) => {
                        productSnaps.set(productId, snaps[idx]);
                    });

                    for (const [productId, req] of aggregated.entries()) {
                        const snap = productSnaps.get(productId);
                        if (!snap || !snap.exists()) {
                            const err: any = new Error(`"${req.name}" is no longer available in stock.`);
                            err.isInsufficientStock = true;
                            throw err;
                        }
                        const data = snap.data();
                        const currentStock = Math.max(0, Number(data?.stock ?? 0));
                        if (currentStock < req.quantity) {
                            const err: any = new Error(
                                currentStock <= 0
                                    ? `"${data?.name || req.name}" is out of stock (sold to another user).`
                                    : `Only ${currentStock} unit${currentStock === 1 ? '' : 's'} of "${data?.name || req.name}" left in stock (you selected ${req.quantity}).`
                            );
                            err.isInsufficientStock = true;
                            throw err;
                        }
                    }

                    const consumedUnitCostByProdId = new Map<string, number>();
                    const consumedStockBatchesByProdId = new Map<string, BatchUsageSlice[]>();
                    for (const [productId, req] of aggregated.entries()) {
                        const snap = productSnaps.get(productId);
                        const data = snap.data();
                        const currentStock = Math.max(0, Number(data?.stock ?? 0));
                        const currentSold = Math.max(0, Number(data?.soldCount ?? 0));
                        const nextStock = currentStock - req.quantity;
                        const nextSold = currentSold + req.quantity;
                        const productRef = doc(db, 'products', productId);

                        const { unitCostPrice, updatedCostBatches } = consumeProductCostBatchesForSale(
                            { ...data, id: productId, stock: currentStock },
                            req.quantity
                        );
                        consumedUnitCostByProdId.set(productId, unitCostPrice);

                        const hasStockBatches =
                            isFrozenCategory(data?.category) ||
                            Boolean(data?.trackBatches) ||
                            (Array.isArray(data?.stockBatches) && data.stockBatches.length > 0);
                        const batchConsume = hasStockBatches
                            ? consumeStockBatchesForSale(
                                  {
                                      id: productId,
                                      stock: currentStock,
                                      trackBatches: data?.trackBatches,
                                      stockBatches: data?.stockBatches,
                                      unitMode: data?.unitMode,
                                      packSize: data?.packSize,
                                      category: data?.category,
                                  },
                                  req.quantity
                              )
                            : { updatedStockBatches: undefined, batchesUsed: [] };

                        if (batchConsume.batchesUsed.length > 0) {
                            consumedStockBatchesByProdId.set(productId, batchConsume.batchesUsed);
                        }

                        tx.update(productRef, {
                            stock: nextStock,
                            soldCount: nextSold,
                            costBatches: updatedCostBatches,
                            ...(hasStockBatches
                                ? {
                                      trackBatches: true,
                                      stockBatches: batchConsume.updatedStockBatches || [],
                                  }
                                : {}),
                            updatedAt: now,
                        });

                        stockTransitionsForAlerts.push({
                            productId,
                            productName: data?.name || req.name,
                            prevStock: currentStock,
                            nextStock,
                            category: data?.category,
                        });

                        updatedProductsForCache.push({
                            ...data,
                            id: productId,
                            name: data?.name || req.name,
                            price: Number(data?.price ?? 0),
                            ...(data?.costPrice !== undefined && !isNaN(Number(data.costPrice))
                                ? { costPrice: Number(data.costPrice) }
                                : {}),
                            costBatches: updatedCostBatches,
                            ...(hasStockBatches
                                ? {
                                      trackBatches: true,
                                      stockBatches: batchConsume.updatedStockBatches || [],
                                  }
                                : {}),
                            stock: nextStock,
                            soldCount: nextSold,
                            createdAt: Number(data?.createdAt) || now,
                            updatedAt: now,
                        });
                    }

                    const enrichedItems = billItems.map((it) => {
                        const fifoUnitCost = consumedUnitCostByProdId.get(it.productId);
                        const usedBatches = consumedStockBatchesByProdId.get(it.productId);
                        const cleaned: BillItem = { ...it };
                        if (fifoUnitCost !== undefined) {
                            if (fifoUnitCost > 0) {
                                cleaned.costPrice = fifoUnitCost;
                            } else {
                                delete cleaned.costPrice;
                            }
                        } else if (
                            it.costPrice !== undefined &&
                            !isNaN(Number(it.costPrice)) &&
                            Number(it.costPrice) > 0
                        ) {
                            cleaned.costPrice = Number(it.costPrice);
                        } else {
                            delete cleaned.costPrice;
                        }
                        if (usedBatches && usedBatches.length > 0) {
                            cleaned.batchesUsed = usedBatches;
                        }
                        return cleaned;
                    });
                    billData.items = enrichedItems;
                    firestoreBillDoc.items = enrichedItems;

                    tx.set(newBillRef, firestoreBillDoc);
                }),
                new Promise((_, reject) =>
                    setTimeout(() => {
                        timedOut = true;
                        reject(new Error('Transaction timeout'));
                    }, 7500)
                ),
            ]);

            if (isHold && holdOptions?.linkToOtherCosts) {
                await syncUdhaarOtherCost(newBillRef.id, billData.total, holdOptions, cashier?.uid);
            }

            for (const p of updatedProductsForCache) {
                if (p.id && Array.isArray(p.costBatches)) {
                    saveLocalCostBatchesEntry(p.id, p.name, p.costBatches);
                    setDoc(
                        doc(db, 'settings', 'product_buy_prices'),
                        {
                            items: {
                                [p.id]: {
                                    id: p.id,
                                    name: p.name,
                                    ...(p.costPrice !== undefined ? { costPrice: p.costPrice } : {}),
                                    costBatches: p.costBatches,
                                    updatedAt: now,
                                },
                            },
                            updatedAt: now,
                        },
                        { merge: true }
                    ).catch(() => {});
                }
            }

            sqliteSaveBill(billData).catch(() => {});
            window.dispatchEvent(new CustomEvent('offlineBillQueued', { detail: billData }));
            window.dispatchEvent(
                new CustomEvent('offlineStockAdjust', {
                    detail: updatedProductsForCache.map((p) => ({
                        productId: String(p.id),
                        exactStock: p.stock,
                        exactSoldCount: p.soldCount,
                        exactCostBatches: p.costBatches,
                        ...(Array.isArray(p.stockBatches) ? { exactStockBatches: p.stockBatches } : {}),
                    })),
                })
            );

            for (const p of updatedProductsForCache) {
                sqliteSaveProduct(p).catch(() => {});
            }
            if (stockTransitionsForAlerts.length > 0) {
                publishAtomicCheckoutToEdge({
                    billId: newBillRef.id,
                    items: stockTransitionsForAlerts.map((t) => ({
                        productId: t.productId,
                        productName: t.productName,
                        quantity: Math.max(1, Number(t.prevStock) - Number(t.nextStock)),
                        prevStock: Number(t.prevStock),
                        nextStock: Number(t.nextStock),
                        category: t.category,
                    })),
                    sourceUid: cashier?.uid,
                })
                    .then((accepted) => {
                        if (!accepted) {
                            return publishStockTransitionAlerts(stockTransitionsForAlerts);
                        }
                    })
                    .catch(() => {
                        publishStockTransitionAlerts(stockTransitionsForAlerts).catch(() => {});
                    });
            }
            return newBillRef.id;
        } catch (txErr: any) {
            if (txErr?.isInsufficientStock) {
                throw txErr;
            }
            console.debug('Switching to offline queue fallback for checkout:', txErr?.message || txErr);
        }
    }

    // OFFLINE QUEUE MODE:
    let localProductsList: Product[] = [];
    try {
        const rawLocal = localStorage.getItem('local_products_fallback');
        if (rawLocal) {
            const parsed = JSON.parse(rawLocal);
            if (Array.isArray(parsed)) localProductsList = parsed;
        }
    } catch {}
    const localProdMap = new Map<string, Product>(
        localProductsList.filter((p) => p && p.id).map((p) => [String(p.id), p])
    );

    const offlineConsumedUnitCosts = new Map<string, number>();
    const offlineUpdatedBatches = new Map<string, CostBatch[]>();
    const offlineConsumedStockBatches = new Map<string, BatchUsageSlice[]>();
    const offlineUpdatedStockBatches = new Map<string, StockBatch[]>();

    for (const [productId, req] of aggregated.entries()) {
        const cachedProd = localProdMap.get(productId);
        if (cachedProd) {
            const currentStock = Math.max(0, Number(cachedProd.stock ?? 0));
            if (currentStock < req.quantity) {
                const err: any = new Error(
                    currentStock <= 0
                        ? `"${cachedProd.name || req.name}" is out of stock.`
                        : `Only ${currentStock} unit${currentStock === 1 ? '' : 's'} of "${cachedProd.name || req.name}" left in stock (you selected ${req.quantity}).`
                );
                err.isInsufficientStock = true;
                throw err;
            }
            const { unitCostPrice, updatedCostBatches } = consumeProductCostBatchesForSale(
                cachedProd,
                req.quantity
            );
            offlineConsumedUnitCosts.set(productId, unitCostPrice);
            offlineUpdatedBatches.set(productId, updatedCostBatches);
            if (
                isFrozenCategory(cachedProd.category) ||
                Boolean(cachedProd.trackBatches) ||
                (Array.isArray(cachedProd.stockBatches) && cachedProd.stockBatches.length > 0)
            ) {
                const consumedStock = consumeStockBatchesForSale(cachedProd, req.quantity);
                if (consumedStock.batchesUsed.length > 0) {
                    offlineConsumedStockBatches.set(productId, consumedStock.batchesUsed);
                }
                offlineUpdatedStockBatches.set(productId, consumedStock.updatedStockBatches);
            }
        } else {
            try {
                const productRef = doc(db, 'products', productId);
                const snap: any = await Promise.race([
                    getDoc(productRef),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('getDoc timeout')), 600)),
                ]);
                if (snap && snap.exists()) {
                    const data = snap.data();
                    const currentStock = Math.max(0, Number(data?.stock ?? 0));
                    if (currentStock < req.quantity) {
                        const err: any = new Error(
                            currentStock <= 0
                                ? `"${data?.name || req.name}" is out of stock.`
                                : `Only ${currentStock} unit${currentStock === 1 ? '' : 's'} of "${data?.name || req.name}" left in stock (you selected ${req.quantity}).`
                        );
                        err.isInsufficientStock = true;
                        throw err;
                    }
                    const { unitCostPrice, updatedCostBatches } = consumeProductCostBatchesForSale(
                        { ...data, id: productId, stock: currentStock },
                        req.quantity
                    );
                    offlineConsumedUnitCosts.set(productId, unitCostPrice);
                    offlineUpdatedBatches.set(productId, updatedCostBatches);
                    if (
                        isFrozenCategory(data?.category) ||
                        Boolean(data?.trackBatches) ||
                        (Array.isArray(data?.stockBatches) && data.stockBatches.length > 0)
                    ) {
                        const consumedStock = consumeStockBatchesForSale(
                            { ...data, id: productId, stock: currentStock },
                            req.quantity
                        );
                        if (consumedStock.batchesUsed.length > 0) {
                            offlineConsumedStockBatches.set(productId, consumedStock.batchesUsed);
                        }
                        offlineUpdatedStockBatches.set(productId, consumedStock.updatedStockBatches);
                    }
                }
            } catch (err: any) {
                if (err?.isInsufficientStock) throw err;
            }
        }
    }

    const enrichedOfflineItems = billItems.map((it) => {
        const fifoCost = offlineConsumedUnitCosts.get(it.productId);
        const usedBatches = offlineConsumedStockBatches.get(it.productId);
        const cleaned: BillItem = { ...it };
        if (fifoCost !== undefined) {
            if (fifoCost > 0) {
                cleaned.costPrice = fifoCost;
            } else {
                delete cleaned.costPrice;
            }
        }
        if (usedBatches && usedBatches.length > 0) {
            cleaned.batchesUsed = usedBatches;
        }
        return cleaned;
    });

    const offlineBill: Bill = {
        ...billData,
        items: enrichedOfflineItems,
        pendingOfflineSync: true,
    };

    if (isHold && holdOptions?.linkToOtherCosts) {
        await syncUdhaarOtherCost(newBillRef.id, billData.total, holdOptions, cashier?.uid);
    }

    const currentQueue = getOfflinePendingBills();
    saveOfflinePendingBills([offlineBill, ...currentQueue.filter((b) => b.id !== offlineBill.id)]);
    sqliteSaveBill(offlineBill).catch(() => {});

    window.dispatchEvent(new CustomEvent('offlineBillQueued', { detail: offlineBill }));
    window.dispatchEvent(
        new CustomEvent('offlineStockAdjust', {
            detail: Array.from(aggregated.values()).map((req) => ({
                productId: req.productId,
                stockDelta: -req.quantity,
                soldDelta: req.quantity,
                ...(offlineUpdatedBatches.has(req.productId)
                    ? { exactCostBatches: offlineUpdatedBatches.get(req.productId) }
                    : {}),
                ...(offlineUpdatedStockBatches.has(req.productId)
                    ? { exactStockBatches: offlineUpdatedStockBatches.get(req.productId) }
                    : {}),
            })),
        })
    );

    return newBillRef.id;
};

const removeDeletedBillFromLocalCachesAndZReport = (billId: string, explicitCostId?: string): string | undefined => {
    let discoveredLinkedCostId = explicitCostId;
    let deletedBillDate = 0;
    let deletedBillTotal = 0;
    let deletedBillUdharAmount = 0;
    let deletedWasUdhar = false;

    try {
        const rawBills = localStorage.getItem('local_bills_fallback');
        if (rawBills) {
            const parsed = JSON.parse(rawBills);
            if (Array.isArray(parsed)) {
                const match = parsed.find((b: any) => b && b.id === billId);
                if (match) {
                    if (!discoveredLinkedCostId && match.linkedOtherCostId) {
                        discoveredLinkedCostId = String(match.linkedOtherCostId);
                    }
                    deletedBillDate = Number(match.date) || 0;
                    deletedBillTotal = Number(match.total) || 0;
                    deletedWasUdhar = Boolean(match.isUdhar || match.status === 'on_udhar');
                    const split = resolveUdharPaymentSplit(
                        deletedBillTotal,
                        match.udharPaidAmount,
                        match.udharAmount
                    );
                    deletedBillUdharAmount = deletedWasUdhar ? split.udharAmount : 0;
                }
                const remaining = parsed.filter((b: any) => b && b.id !== billId);
                localStorage.setItem('local_bills_fallback', JSON.stringify(remaining));
            }
        }
    } catch {}

    // If an Udhar bill was deleted, also scrub its stale Udhar total from cached Z-Report snapshots
    if (deletedWasUdhar && deletedBillDate > 0) {
        try {
            const d = new Date(deletedBillDate);
            if (!isNaN(d.getTime())) {
                const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                const rawZ = localStorage.getItem('local_z_reports_fallback');
                if (rawZ) {
                    const zList = JSON.parse(rawZ);
                    if (Array.isArray(zList)) {
                        let changed = false;
                        const updatedZ = zList.map((entry: any) => {
                            const entryDate = String(entry?.date || entry?.targetIsoDate || '');
                            if (entryDate === iso && Number(entry?.udharBillsCount) > 0) {
                                changed = true;
                                const nextCount = Math.max(0, (Number(entry.udharBillsCount) || 0) - 1);
                                const subtractAmt =
                                    deletedBillUdharAmount > 0 ? deletedBillUdharAmount : deletedBillTotal;
                                const nextTotal =
                                    nextCount === 0
                                        ? 0
                                        : Math.max(0, (Number(entry.udharBillsTotal) || 0) - subtractAmt);
                                return {
                                    ...entry,
                                    udharBillsCount: nextCount,
                                    udharBillsTotal: nextTotal,
                                };
                            }
                            return entry;
                        });
                        if (changed) {
                            localStorage.setItem('local_z_reports_fallback', JSON.stringify(updatedZ));
                            window.dispatchEvent(new CustomEvent('zReportsUpdated', { detail: updatedZ }));
                            setDoc(
                                doc(db, 'settings', 'z_reports_snapshot'),
                                { reports: updatedZ, updatedAt: Date.now() },
                                { merge: true }
                            ).catch(() => {});
                        }
                    }
                }
            }
        } catch {}
    }

    return discoveredLinkedCostId;
};

export const deleteBill = async (id: string, linkedOtherCostId?: string) => {
    const resolvedCostId = removeDeletedBillFromLocalCachesAndZReport(id, linkedOtherCostId);
    removeOfflinePendingBill(id);
    removeUdhaarOtherCost(id, resolvedCostId).catch(() => {});
    sqliteDeleteBill(id).catch(() => {});
    window.dispatchEvent(new CustomEvent('offlineBillRejected', { detail: { billId: id } }));
    await commitOfflineReady(
        deleteDoc(doc(db, 'bills', id)),
        `bills/${id}`,
        OperationType.DELETE
    );
};

export const deleteBillAndRestoreStock = async (
    billId: string,
    items: BillItem[],
    linkedOtherCostId?: string
) => {
    try {
        const billRef = doc(db, 'bills', billId);
        const pendingQueue = getOfflinePendingBills();
        const pendingMatch = pendingQueue.find((b) => b.id === billId);
        const wasPendingOffline = Boolean(pendingMatch);
        const resolvedCostId = removeDeletedBillFromLocalCachesAndZReport(
            billId,
            linkedOtherCostId || pendingMatch?.linkedOtherCostId
        );

        removeOfflinePendingBill(billId);
        removeUdhaarOtherCost(billId, resolvedCostId).catch(() => {});
        sqliteDeleteBill(billId).catch(() => {});
        window.dispatchEvent(new CustomEvent('offlineBillRejected', { detail: { billId } }));

        if (!wasPendingOffline) {
            const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
            if (isOnline) {
                await Promise.race([
                    deleteDoc(billRef),
                    new Promise((resolve) => setTimeout(resolve, 2500)),
                ]).catch((delErr) => {
                    console.error('Failed to delete bill document from Firestore:', delErr);
                });
            } else {
                deleteDoc(billRef).catch((delErr) => {
                    console.error('Failed to delete bill document from Firestore:', delErr);
                });
            }
        }

        if (items && Array.isArray(items) && items.length > 0) {
            const aggregated = new Map<
                string,
                {
                    productId: string;
                    name: string;
                    price: number;
                    quantity: number;
                    costPrice?: number;
                    batchesUsed?: BatchUsageSlice[];
                }
            >();
            for (const item of items) {
                if (!item || !item.productId) continue;
                const pid = item.productId;
                const q = Math.max(1, Number(item.quantity || 1));
                const p = Number(item.price || 0);
                const cp =
                    item.costPrice !== undefined && !isNaN(Number(item.costPrice)) && Number(item.costPrice) > 0
                        ? Number(item.costPrice)
                        : undefined;
                const usedBatches = Array.isArray(item.batchesUsed) ? item.batchesUsed : [];
                const n = item.name || 'Restored Product';
                if (aggregated.has(pid)) {
                    const existing = aggregated.get(pid)!;
                    existing.quantity += q;
                    if (existing.costPrice === undefined && cp !== undefined) {
                        existing.costPrice = cp;
                    }
                    if (usedBatches.length > 0) {
                        existing.batchesUsed = [...(existing.batchesUsed || []), ...usedBatches];
                    }
                } else {
                    aggregated.set(pid, {
                        productId: pid,
                        name: n,
                        price: p,
                        quantity: q,
                        costPrice: cp,
                        ...(usedBatches.length > 0 ? { batchesUsed: usedBatches } : {}),
                    });
                }
            }

            window.dispatchEvent(
                new CustomEvent('offlineStockAdjust', {
                    detail: Array.from(aggregated.values()).map((req) => ({
                        productId: req.productId,
                        stockDelta: req.quantity,
                        soldDelta: -req.quantity,
                    })),
                })
            );

            if (wasPendingOffline) return;

            const deletedIds = getDeletedProductIds();
            const deletedNames = getDeletedProductNames();
            for (const { productId, name, price, quantity, costPrice: itemCostPrice, batchesUsed } of aggregated.values()) {
                if (deletedIds.has(productId) || (name && deletedNames.has(String(name).toLowerCase().trim()))) continue;
                const productRef = doc(db, 'products', productId);
                try {
                    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
                    let restoredProduct: Product | null = null;
                    let restoredBatchesForSave: CostBatch[] = [];

                    if (isOnline) {
                        try {
                            await Promise.race([
                                runTransaction(db, async (tx) => {
                                    const snap = await tx.get(productRef);
                                    if (
                                        !snap ||
                                        !snap.exists() ||
                                        getDeletedProductIds().has(productId) ||
                                        getDeletedProductNames().has(String(snap.data()?.name || name || '').toLowerCase().trim())
                                    ) {
                                        return;
                                    }
                                    const currentData = snap.data() as any;
                                    const currentStock = Math.max(0, Number(currentData?.stock ?? 0));
                                    const currentSoldCount = Math.max(0, Number(currentData?.soldCount ?? 0));
                                    const restoredBatches = restoreProductCostBatchesFromDeletedSale(
                                        currentData,
                                        quantity,
                                        itemCostPrice
                                    );
                                    const hasStockBatches =
                                        isFrozenCategory(currentData?.category) ||
                                        Boolean(currentData?.trackBatches) ||
                                        (Array.isArray(currentData?.stockBatches) && currentData.stockBatches.length > 0) ||
                                        (Array.isArray(batchesUsed) && batchesUsed.length > 0);
                                    const restoredStockBatches = hasStockBatches
                                        ? restoreStockBatchesFromSale(
                                              { ...currentData, id: productId, stock: currentStock },
                                              quantity,
                                              batchesUsed
                                          )
                                        : undefined;
                                    const updatedProduct: Product = {
                                        ...currentData,
                                        name: currentData.name || name,
                                        price: Number(currentData.price ?? price),
                                        costBatches: restoredBatches,
                                        ...(restoredStockBatches
                                            ? { trackBatches: true, stockBatches: restoredStockBatches }
                                            : {}),
                                        stock: currentStock + quantity,
                                        soldCount: Math.max(0, currentSoldCount - quantity),
                                        updatedAt: Date.now(),
                                    };
                                    tx.set(productRef, updatedProduct);
                                    restoredProduct = updatedProduct;
                                    restoredBatchesForSave = restoredBatches;
                                }),
                                new Promise((_, reject) => setTimeout(() => reject(new Error('restore tx timeout')), 4000)),
                            ]);
                        } catch {
                            restoredProduct = null;
                        }
                    }

                    if (!restoredProduct) {
                        let productSnap: any = null;
                        try {
                            productSnap = await Promise.race([
                                getDoc(productRef),
                                new Promise((_, reject) => setTimeout(() => reject(new Error('getDoc timeout')), 1200)),
                            ]);
                        } catch (getErr) {
                            console.warn(`Could not read product ${productId}:`, getErr);
                        }

                        if (
                            productSnap &&
                            productSnap.exists() &&
                            !getDeletedProductIds().has(productId) &&
                            !getDeletedProductNames().has(String(productSnap.data()?.name || name || '').toLowerCase().trim())
                        ) {
                            const currentData = productSnap.data();
                            const currentStock = Number(currentData?.stock ?? 0);
                            const currentSoldCount = Number(currentData?.soldCount ?? 0);
                            const restoredBatches = restoreProductCostBatchesFromDeletedSale(
                                currentData,
                                quantity,
                                itemCostPrice
                            );
                            const hasStockBatches =
                                isFrozenCategory(currentData?.category) ||
                                Boolean(currentData?.trackBatches) ||
                                (Array.isArray(currentData?.stockBatches) && currentData.stockBatches.length > 0) ||
                                (Array.isArray(batchesUsed) && batchesUsed.length > 0);
                            const restoredStockBatches = hasStockBatches
                                ? restoreStockBatchesFromSale(
                                      { ...currentData, id: productId, stock: currentStock },
                                      quantity,
                                      batchesUsed
                                  )
                                : undefined;
                            const updatedProduct: Product = {
                                ...currentData,
                                name: currentData.name || name,
                                price: Number(currentData.price ?? price),
                                costBatches: restoredBatches,
                                ...(restoredStockBatches
                                    ? { trackBatches: true, stockBatches: restoredStockBatches }
                                    : {}),
                                stock: currentStock + quantity,
                                soldCount: Math.max(0, currentSoldCount - quantity),
                                updatedAt: Date.now(),
                            };
                            restoredProduct = updatedProduct;
                            restoredBatchesForSave = restoredBatches;
                            setDoc(productRef, updatedProduct).catch(() => {});
                        }
                    }

                    if (restoredProduct) {
                        saveLocalCostBatchesEntry(productId, restoredProduct.name, restoredBatchesForSave);
                        sqliteSaveProduct({ id: productId, ...restoredProduct }).catch(() => {});
                        window.dispatchEvent(
                            new CustomEvent('offlineStockAdjust', {
                                detail: [
                                    {
                                        productId,
                                        exactStock: restoredProduct.stock,
                                        exactSoldCount: restoredProduct.soldCount,
                                        exactCostBatches: restoredBatchesForSave,
                                        ...(Array.isArray(restoredProduct.stockBatches)
                                            ? { exactStockBatches: restoredProduct.stockBatches }
                                            : {}),
                                    },
                                ],
                            })
                        );
                    }
                } catch (itemErr) {
                    console.warn(`Error updating product ${productId}:`, itemErr);
                }
            }
        }
    } catch (e) {
        console.error('Unexpected error in deleteBillAndRestoreStock:', e);
    }
};

export const putBillOnHold = async (billId: string, _items?: BillItem[], _currentStatus?: string) => {
    const pendingQueue = getOfflinePendingBills();
    if (pendingQueue.some((b) => b.id === billId)) {
        saveOfflinePendingBills(
            pendingQueue.map((b) => (b.id === billId ? { ...b, status: 'on_hold' } : b))
        );
        return;
    }
    const billRef = doc(db, 'bills', billId);
    await commitOfflineReady(
        setDoc(billRef, { status: 'on_hold' }, { merge: true }),
        `bills/${billId}`,
        OperationType.UPDATE
    );
};

export const revertBillFromHold = async (billId: string, originalStatus: string = 'completed') => {
    const pendingQueue = getOfflinePendingBills();
    if (pendingQueue.some((b) => b.id === billId)) {
        saveOfflinePendingBills(
            pendingQueue.map((b) =>
                b.id === billId ? { ...b, status: originalStatus as 'completed' | 'on_hold' } : b
            )
        );
        return;
    }
    const billRef = doc(db, 'bills', billId);
    await commitOfflineReady(
        setDoc(billRef, { status: originalStatus }, { merge: true }),
        `bills/${billId}`,
        OperationType.UPDATE
    );
};

export const settleHoldBill = async (bill: Bill): Promise<Bill> => {
    const billId = String(bill.id || '');
    if (!billId) return bill;
    await removeUdhaarOtherCost(billId, bill.linkedOtherCostId);

    const settledBill: Bill = {
        ...bill,
        status: 'completed',
        isUdhar: false,
        udharPaidAmount: undefined,
        udharAmount: undefined,
        customerName: undefined,
        customerPhone: undefined,
        udhaarNote: undefined,
        linkedOtherCostId: undefined,
        costCategory: undefined,
    };

    const pendingQueue = getOfflinePendingBills();
    if (pendingQueue.some((b) => b.id === billId)) {
        saveOfflinePendingBills(
            pendingQueue.map((b) => (b.id === billId ? settledBill : b))
        );
    } else {
        await commitOfflineReady(
            setDoc(
                doc(db, 'bills', billId),
                {
                    status: 'completed',
                    isUdhar: false,
                    udharPaidAmount: 0,
                    udharAmount: 0,
                    customerName: '',
                    customerPhone: '',
                    udhaarNote: '',
                    linkedOtherCostId: '',
                    costCategory: '',
                },
                { merge: true }
            ),
            `bills/${billId}`,
            OperationType.UPDATE
        );
    }

    await sqliteSaveBill(settledBill).catch(() => {});
    window.dispatchEvent(new CustomEvent('offlineBillQueued', { detail: settledBill }));
    return settledBill;
};

export const saveBillUdhaarDetails = async (
    bill: Bill,
    options: UdhaarHoldOptions,
    ownerId?: string
): Promise<Bill> => {
    const billId = String(bill.id || '');
    if (!billId) return bill;

    const custName = (options.customerName || '').trim();
    const custPhone = (options.customerPhone || '').trim();
    const udhaarNote = (options.udhaarNote || '').trim();
    const split = resolveUdharPaymentSplit(bill.total, options.paidAmount, options.udharAmount);
    const isUdhar = Boolean(options.isHold && split.udharAmount > 0);

    let linkedCostId: string | undefined = undefined;
    if (isUdhar && options.linkToOtherCosts) {
        linkedCostId = await syncUdhaarOtherCost(
            billId,
            bill.total,
            { ...options, paidAmount: split.paidAmount, udharAmount: split.udharAmount },
            ownerId,
            bill.linkedOtherCostId
        );
    } else {
        await removeUdhaarOtherCost(billId, bill.linkedOtherCostId);
    }

    const updatedBill: Bill = {
        ...bill,
        status: 'completed',
        isUdhar,
        udharPaidAmount: isUdhar ? split.paidAmount : undefined,
        udharAmount: isUdhar ? split.udharAmount : undefined,
        customerName: custName || undefined,
        customerPhone: custPhone || undefined,
        udhaarNote: udhaarNote || undefined,
        linkedOtherCostId: linkedCostId,
        costCategory: isUdhar && options.linkToOtherCosts ? options.costCategory || 'borrow' : undefined,
    };

    const firestorePayload = {
        status: 'completed',
        isUdhar,
        udharPaidAmount: isUdhar ? split.paidAmount : 0,
        udharAmount: isUdhar ? split.udharAmount : 0,
        customerName: custName,
        customerPhone: custPhone,
        udhaarNote: udhaarNote,
        linkedOtherCostId: linkedCostId || '',
        costCategory: updatedBill.costCategory || '',
    };

    const pendingQueue = getOfflinePendingBills();
    if (pendingQueue.some((b) => b.id === billId)) {
        saveOfflinePendingBills(
            pendingQueue.map((b) => (b.id === billId ? updatedBill : b))
        );
    } else {
        await commitOfflineReady(
            setDoc(doc(db, 'bills', billId), firestorePayload, { merge: true }),
            `bills/${billId}`,
            OperationType.UPDATE
        );
    }

    await sqliteSaveBill(updatedBill).catch(() => {});
    window.dispatchEvent(new CustomEvent('offlineBillQueued', { detail: updatedBill }));
    return updatedBill;
};

export const updateBill = async (
    billId: string,
    newItems: BillItem[],
    oldItems: BillItem[],
    total: number,
    holdOptions?: UdhaarHoldOptions,
    ownerId?: string
) => {
    const billRef = doc(db, 'bills', billId);
    const now = Date.now();
    const clampedTotal = Math.min(10000, Math.max(0, Number(total) || 0));

    const stockDiffs: Record<
        string,
        { stockDiff: number; soldCountDiff: number; name: string; price: number; oldCostPrice?: number }
    > = {};

    if (oldItems && Array.isArray(oldItems)) {
        for (const item of oldItems) {
            if (!item.productId) continue;
            if (!stockDiffs[item.productId]) {
                stockDiffs[item.productId] = {
                    stockDiff: 0,
                    soldCountDiff: 0,
                    name: item.name || 'Restored Product',
                    price: Math.max(0, Number(item.price || 0)),
                    oldCostPrice:
                        item.costPrice !== undefined && !isNaN(Number(item.costPrice)) && Number(item.costPrice) > 0
                            ? Number(item.costPrice)
                            : undefined,
                };
            }
            stockDiffs[item.productId].stockDiff += Number(item.quantity || 0);
            stockDiffs[item.productId].soldCountDiff -= Number(item.quantity || 0);
        }
    }

    if (newItems && Array.isArray(newItems)) {
        for (const item of newItems) {
            if (!item.productId) continue;
            if (!stockDiffs[item.productId]) {
                stockDiffs[item.productId] = {
                    stockDiff: 0,
                    soldCountDiff: 0,
                    name: item.name || 'Restored Product',
                    price: Math.max(0, Number(item.price || 0)),
                };
            } else {
                if (item.name) stockDiffs[item.productId].name = item.name;
                if (item.price !== undefined) stockDiffs[item.productId].price = Math.max(0, Number(item.price || 0));
            }
            stockDiffs[item.productId].stockDiff -= Number(item.quantity || 0);
            stockDiffs[item.productId].soldCountDiff += Number(item.quantity || 0);
        }
    }

    const deletedIds = getDeletedProductIds();

    for (const [productId, diffs] of Object.entries(stockDiffs)) {
        if (diffs.stockDiff >= 0 || deletedIds.has(productId)) continue;
        const neededExtra = Math.abs(diffs.stockDiff);
        const productRef = doc(db, 'products', productId);
        try {
            const productSnap: any = await Promise.race([
                getDoc(productRef),
                new Promise((_, reject) => setTimeout(() => reject(new Error('getDoc timeout')), 1200)),
            ]);
            if (productSnap && productSnap.exists()) {
                const currentData = productSnap.data();
                const currentStock = Math.max(0, Number(currentData?.stock ?? 0));
                if (currentStock < neededExtra) {
                    const err: any = new Error(
                        currentStock <= 0
                            ? `"${currentData?.name || diffs.name}" has no extra stock available.`
                            : `Only ${currentStock} extra unit${currentStock === 1 ? '' : 's'} of "${currentData?.name || diffs.name}" left in stock.`
                    );
                    err.isInsufficientStock = true;
                    throw err;
                }
            }
        } catch (checkErr: any) {
            if (checkErr?.isInsufficientStock) throw checkErr;
        }
    }

    const pendingQueue = getOfflinePendingBills();
    const existingPending = pendingQueue.find((b) => b.id === billId);
    const isPendingOffline = Boolean(existingPending);

    let preservedDate = existingPending?.date ? Number(existingPending.date) : 0;
    let preservedUserId = existingPending?.userId || '';
    let preservedUserName = existingPending?.userName || '';
    let preservedUserEmail = existingPending?.userEmail || '';
    let preservedIsUdhar = Boolean(existingPending?.isUdhar);
    let preservedUdharPaidAmount: number | undefined =
        existingPending?.udharPaidAmount !== undefined && !isNaN(Number(existingPending.udharPaidAmount))
            ? Number(existingPending.udharPaidAmount)
            : undefined;
    let preservedUdharAmount: number | undefined =
        existingPending?.udharAmount !== undefined && !isNaN(Number(existingPending.udharAmount))
            ? Number(existingPending.udharAmount)
            : undefined;
    let preservedCustomerName = existingPending?.customerName || '';
    let preservedCustomerPhone = existingPending?.customerPhone || '';
    let preservedUdhaarNote = existingPending?.udhaarNote || '';
    let preservedLinkedOtherCostId = existingPending?.linkedOtherCostId || '';
    let preservedCostCategory = existingPending?.costCategory;

    if (!isPendingOffline) {
        try {
            const existingBillSnap: any = await Promise.race([
                getDoc(billRef),
                new Promise((_, reject) => setTimeout(() => reject(new Error('bill meta timeout')), 1200)),
            ]);
            if (existingBillSnap && existingBillSnap.exists()) {
                const existingData = existingBillSnap.data();
                if (existingData?.date) preservedDate = Number(existingData.date) || 0;
                if (existingData?.userId) preservedUserId = String(existingData.userId);
                if (existingData?.userName) preservedUserName = String(existingData.userName);
                if (existingData?.userEmail) preservedUserEmail = String(existingData.userEmail);
                if (existingData?.isUdhar !== undefined) preservedIsUdhar = Boolean(existingData.isUdhar);
                if (existingData?.udharPaidAmount !== undefined && !isNaN(Number(existingData.udharPaidAmount))) {
                    preservedUdharPaidAmount = Number(existingData.udharPaidAmount);
                }
                if (existingData?.udharAmount !== undefined && !isNaN(Number(existingData.udharAmount))) {
                    preservedUdharAmount = Number(existingData.udharAmount);
                }
                if (existingData?.customerName) preservedCustomerName = String(existingData.customerName);
                if (existingData?.customerPhone) preservedCustomerPhone = String(existingData.customerPhone);
                if (existingData?.udhaarNote) preservedUdhaarNote = String(existingData.udhaarNote);
                if (existingData?.linkedOtherCostId) preservedLinkedOtherCostId = String(existingData.linkedOtherCostId);
                if (existingData?.costCategory === 'borrow' || existingData?.costCategory === 'due') {
                    preservedCostCategory = existingData.costCategory;
                }
            }
        } catch {}
        if (!preservedDate) {
            try {
                const rawBills = localStorage.getItem('local_bills_fallback');
                if (rawBills) {
                    const parsed = JSON.parse(rawBills);
                    if (Array.isArray(parsed)) {
                        const match = parsed.find((b: any) => b && b.id === billId);
                        if (match) {
                            if (match.date) preservedDate = Number(match.date) || 0;
                            if (!preservedUserId && match.userId) preservedUserId = String(match.userId);
                            if (!preservedUserName && match.userName) preservedUserName = String(match.userName);
                            if (!preservedUserEmail && match.userEmail) preservedUserEmail = String(match.userEmail);
                            if (match.isUdhar !== undefined) preservedIsUdhar = Boolean(match.isUdhar);
                            if (
                                preservedUdharPaidAmount === undefined &&
                                match.udharPaidAmount !== undefined &&
                                !isNaN(Number(match.udharPaidAmount))
                            ) {
                                preservedUdharPaidAmount = Number(match.udharPaidAmount);
                            }
                            if (
                                preservedUdharAmount === undefined &&
                                match.udharAmount !== undefined &&
                                !isNaN(Number(match.udharAmount))
                            ) {
                                preservedUdharAmount = Number(match.udharAmount);
                            }
                            if (!preservedCustomerName && match.customerName) preservedCustomerName = String(match.customerName);
                            if (!preservedCustomerPhone && match.customerPhone) preservedCustomerPhone = String(match.customerPhone);
                            if (!preservedUdhaarNote && match.udhaarNote) preservedUdhaarNote = String(match.udhaarNote);
                            if (!preservedLinkedOtherCostId && match.linkedOtherCostId) {
                                preservedLinkedOtherCostId = String(match.linkedOtherCostId);
                            }
                            if (!preservedCostCategory && (match.costCategory === 'borrow' || match.costCategory === 'due')) {
                                preservedCostCategory = match.costCategory;
                            }
                        }
                    }
                }
            } catch {}
        }
    }

    const finalBillDate = preservedDate > 0 ? preservedDate : now;

    const rawIsHold = holdOptions !== undefined ? Boolean(holdOptions.isHold) : preservedIsUdhar;
    const editSplit = rawIsHold
        ? resolveUdharPaymentSplit(
              clampedTotal,
              holdOptions !== undefined ? holdOptions.paidAmount : preservedUdharPaidAmount,
              holdOptions !== undefined ? holdOptions.udharAmount : preservedUdharAmount
          )
        : { billTotal: clampedTotal, paidAmount: clampedTotal, udharAmount: 0, isPartialUdhar: false };
    const isHold = rawIsHold && editSplit.udharAmount > 0;
    const custName =
        holdOptions !== undefined ? (holdOptions.customerName || '').trim() : preservedCustomerName;
    const custPhone =
        holdOptions !== undefined ? (holdOptions.customerPhone || '').trim() : preservedCustomerPhone;
    const udhaarNote =
        holdOptions !== undefined ? (holdOptions.udhaarNote || '').trim() : preservedUdhaarNote;

    let linkedCostId: string | undefined =
        holdOptions === undefined && isHold && preservedLinkedOtherCostId
            ? preservedLinkedOtherCostId
            : undefined;
    if (holdOptions !== undefined) {
        if (isHold && holdOptions.linkToOtherCosts) {
            linkedCostId = await syncUdhaarOtherCost(
                billId,
                clampedTotal,
                { ...holdOptions, paidAmount: editSplit.paidAmount, udharAmount: editSplit.udharAmount },
                ownerId,
                preservedLinkedOtherCostId || undefined
            );
        } else {
            await removeUdhaarOtherCost(billId, preservedLinkedOtherCostId || undefined);
            linkedCostId = undefined;
        }
    } else if (isHold && linkedCostId) {
        await syncUdhaarOtherCost(
            billId,
            clampedTotal,
            {
                isHold: true,
                customerName: custName,
                customerPhone: custPhone,
                udhaarNote,
                paidAmount: editSplit.paidAmount,
                udharAmount: editSplit.udharAmount,
                linkToOtherCosts: true,
                costCategory: preservedCostCategory || 'borrow',
            },
            ownerId,
            linkedCostId
        );
    } else if (!isHold && preservedLinkedOtherCostId) {
        await removeUdhaarOtherCost(billId, preservedLinkedOtherCostId);
        linkedCostId = undefined;
    }

    const resolvedCostCategory =
        holdOptions !== undefined
            ? isHold && holdOptions.linkToOtherCosts
                ? holdOptions.costCategory || 'borrow'
                : undefined
            : isHold && linkedCostId
            ? preservedCostCategory || 'borrow'
            : undefined;

    const updatedBillObj: Bill = {
        id: billId,
        items: newItems,
        total: clampedTotal,
        date: finalBillDate,
        status: 'completed',
        isUdhar: isHold,
        ...(isHold
            ? {
                  udharPaidAmount: editSplit.paidAmount,
                  udharAmount: editSplit.udharAmount,
              }
            : {}),
        pendingOfflineSync: isPendingOffline,
        ...(preservedUserId ? { userId: preservedUserId } : {}),
        ...(preservedUserName ? { userName: preservedUserName } : {}),
        ...(preservedUserEmail ? { userEmail: preservedUserEmail } : {}),
        ...(custName ? { customerName: custName } : {}),
        ...(custPhone ? { customerPhone: custPhone } : {}),
        ...(udhaarNote ? { udhaarNote } : {}),
        ...(linkedCostId ? { linkedOtherCostId: linkedCostId } : {}),
        ...(resolvedCostCategory ? { costCategory: resolvedCostCategory } : {}),
    };

    if (isPendingOffline) {
        saveOfflinePendingBills(
            pendingQueue.map((b) => (b.id === billId ? { ...b, ...updatedBillObj } : b))
        );
    } else {
        await commitOfflineReady(
            setDoc(
                billRef,
                {
                    items: newItems,
                    total: clampedTotal,
                    status: 'completed',
                    isUdhar: isHold,
                    udharPaidAmount: isHold ? editSplit.paidAmount : 0,
                    udharAmount: isHold ? editSplit.udharAmount : 0,
                    date: finalBillDate,
                    updatedAt: now,
                    ...(preservedUserId ? { userId: preservedUserId } : {}),
                    ...(preservedUserName ? { userName: preservedUserName } : {}),
                    ...(preservedUserEmail ? { userEmail: preservedUserEmail } : {}),
                    ...(holdOptions !== undefined || (!isHold && preservedLinkedOtherCostId)
                        ? {
                              customerName: isHold ? custName : '',
                              customerPhone: isHold ? custPhone : '',
                              udhaarNote: isHold ? udhaarNote : '',
                              linkedOtherCostId: linkedCostId || '',
                              costCategory: resolvedCostCategory || '',
                          }
                        : {}),
                },
                { merge: true }
            ),
            `bills/${billId}`,
            OperationType.UPDATE
        );
    }

    sqliteSaveBill(updatedBillObj).catch(() => {});
    window.dispatchEvent(new CustomEvent('offlineBillQueued', { detail: updatedBillObj }));
    window.dispatchEvent(
        new CustomEvent('offlineStockAdjust', {
            detail: Object.entries(stockDiffs)
                .filter(([, d]) => d.stockDiff !== 0 || d.soldCountDiff !== 0)
                .map(([pid, d]) => ({
                    productId: pid,
                    stockDelta: d.stockDiff,
                    soldDelta: d.soldCountDiff,
                })),
        })
    );

    if (isPendingOffline) return;

    const editStockTransitions: StockTransitionInput[] = [];
    for (const [productId, diffs] of Object.entries(stockDiffs)) {
        if (diffs.stockDiff === 0 && diffs.soldCountDiff === 0) continue;
        if (deletedIds.has(productId)) continue;
        const productRef = doc(db, 'products', productId);
        try {
            const productSnap: any = await Promise.race([
                getDoc(productRef),
                new Promise((_, reject) => setTimeout(() => reject(new Error('getDoc timeout')), 1200)),
            ]);
            if (productSnap && productSnap.exists() && !getDeletedProductIds().has(productId)) {
                const currentData = productSnap.data();
                const currentStock = Number(currentData?.stock ?? 0);
                const currentSold = Number(currentData?.soldCount ?? 0);
                let nextBatches = normalizeCostBatches(currentData?.costBatches, currentStock);
                if (diffs.stockDiff < 0) {
                    const consumed = consumeProductCostBatchesForSale(
                        { ...currentData, stock: currentStock },
                        Math.abs(diffs.stockDiff)
                    );
                    nextBatches = consumed.updatedCostBatches;
                } else if (diffs.stockDiff > 0) {
                    nextBatches = restoreProductCostBatchesFromDeletedSale(
                        currentData,
                        diffs.stockDiff,
                        diffs.oldCostPrice
                    );
                }
                const hasStockBatches =
                    isFrozenCategory(currentData?.category) ||
                    Boolean(currentData?.trackBatches) ||
                    (Array.isArray(currentData?.stockBatches) && currentData.stockBatches.length > 0);
                let nextStockBatches = hasStockBatches
                    ? normalizeStockBatches(currentData?.stockBatches, currentStock)
                    : undefined;
                if (hasStockBatches) {
                    if (diffs.stockDiff < 0) {
                        nextStockBatches = consumeStockBatchesForSale(
                            { ...currentData, id: productId, stock: currentStock },
                            Math.abs(diffs.stockDiff)
                        ).updatedStockBatches;
                    } else if (diffs.stockDiff > 0) {
                        nextStockBatches = restoreStockBatchesFromSale(
                            { ...currentData, id: productId, stock: currentStock },
                            diffs.stockDiff
                        );
                    }
                }
                const updatedProduct: Product = {
                    ...currentData,
                    name: currentData?.name || diffs.name,
                    price: Number(currentData?.price ?? diffs.price) || 0,
                    costBatches: nextBatches,
                    ...(nextStockBatches ? { trackBatches: true, stockBatches: nextStockBatches } : {}),
                    stock: Math.max(0, currentStock + diffs.stockDiff),
                    soldCount: Math.max(0, currentSold + diffs.soldCountDiff),
                    createdAt: Number(currentData?.createdAt) || now,
                    updatedAt: now,
                };
                saveLocalCostBatchesEntry(productId, updatedProduct.name, nextBatches);
                await commitOfflineReady(
                    setDoc(productRef, updatedProduct),
                    `products/${productId}`,
                    OperationType.UPDATE
                );
                sqliteSaveProduct({ ...updatedProduct, id: productId }).catch(() => {});
                if (diffs.stockDiff < 0) {
                    editStockTransitions.push({
                        productId,
                        productName: updatedProduct.name,
                        prevStock: currentStock,
                        nextStock: updatedProduct.stock,
                        category: currentData?.category,
                    });
                }
                window.dispatchEvent(
                    new CustomEvent('offlineStockAdjust', {
                        detail: [
                            {
                                productId,
                                exactStock: updatedProduct.stock,
                                exactSoldCount: updatedProduct.soldCount,
                                exactCostBatches: nextBatches,
                                ...(nextStockBatches ? { exactStockBatches: nextStockBatches } : {}),
                            },
                        ],
                    })
                );
            }
        } catch (prodErr) {
            console.warn(`Could not adjust stock for product ${productId} during bill edit:`, prodErr);
        }
    }
    if (editStockTransitions.length > 0) {
        publishStockTransitionAlerts(editStockTransitions).catch(() => {});
    }
};
