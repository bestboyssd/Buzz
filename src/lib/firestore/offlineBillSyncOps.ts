import { doc, setDoc, getDoc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { sqliteSaveBill, sqliteDeleteBill } from '../sqliteAdapter';
import { publishStockTransitionAlerts, StockTransitionInput } from '../stockAlerts';
import { publishCloudflareEvent } from '../cloudflareEvents';
import {
    consumeStockBatchesForSale,
    isFrozenCategory,
    type BatchUsageSlice,
} from '../batchUtils';
import { saveLocalCostBatchesEntry } from '../ProductsContext';
import {
    type Product,
    type Bill,
    type BillItem,
    type SyncConflictItem,
    type SyncConflictRecord,
    consumeProductCostBatchesForSale,
    removeUdhaarOtherCost,
    getOfflinePendingBills,
    saveOfflinePendingBills,
    removeOfflinePendingBill,
} from './costBatchUtils';
import { logActivity } from './productAndAdminOps';

let isSyncingOfflineBillsLock = false;

export const syncOfflinePendingBills = async (): Promise<void> => {
    if (isSyncingOfflineBillsLock) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const queue = getOfflinePendingBills();
    if (queue.length === 0) return;

    isSyncingOfflineBillsLock = true;
    window.dispatchEvent(new CustomEvent('offlineSyncStateChanged', { detail: { syncing: true, count: queue.length } }));

    try {
        // Process oldest offline bills first
        const ordered = [...queue].sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0));

        for (const pendingBill of ordered) {
            if (typeof navigator !== 'undefined' && !navigator.onLine) break;
            const billId = String(pendingBill.id || `bill_${Date.now()}`);
            const billItems = Array.isArray(pendingBill.items) ? pendingBill.items : [];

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

            try {
                const updatedProductsForCache: Product[] = [];
                const syncStockTransitions: StockTransitionInput[] = [];
                let syncedItemsForBill: BillItem[] = billItems;
                await Promise.race([
                    runTransaction(db, async (tx) => {
                        updatedProductsForCache.length = 0;
                        syncStockTransitions.length = 0;
                        const productSnaps = new Map<string, any>();
                        for (const [productId] of aggregated.entries()) {
                            const productRef = doc(db, 'products', productId);
                            const snap = await tx.get(productRef);
                            productSnaps.set(productId, snap);
                        }

                        const conflictingItems: SyncConflictItem[] = [];
                        const liveSnapshots: Array<{ productId: string; stock: number; soldCount: number }> = [];

                        for (const [productId, req] of aggregated.entries()) {
                            const snap = productSnaps.get(productId);
                            if (!snap || !snap.exists()) {
                                conflictingItems.push({
                                    productId,
                                    name: req.name,
                                    requestedQty: req.quantity,
                                    availableStock: 0,
                                });
                            } else {
                                const data = snap.data();
                                const currentStock = Math.max(0, Number(data?.stock ?? 0));
                                const currentSold = Math.max(0, Number(data?.soldCount ?? 0));
                                liveSnapshots.push({ productId, stock: currentStock, soldCount: currentSold });
                                if (currentStock < req.quantity) {
                                    conflictingItems.push({
                                        productId,
                                        name: data?.name || req.name,
                                        requestedQty: req.quantity,
                                        availableStock: currentStock,
                                    });
                                }
                            }
                        }

                        if (conflictingItems.length > 0) {
                            const conflictErr: any = new Error(
                                conflictingItems
                                    .map(
                                        (c) =>
                                            `${c.name} (billed ${c.requestedQty} offline, only ${c.availableStock} left online)`
                                    )
                                    .join(', ')
                            );
                            conflictErr.isOfflineStockConflict = true;
                            conflictErr.conflictingItems = conflictingItems;
                            conflictErr.liveSnapshots = liveSnapshots;
                            throw conflictErr;
                        }

                        const now = Date.now();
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

                            syncStockTransitions.push({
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

                        const syncedItems = billItems.map((it) => {
                            const fifoCost = consumedUnitCostByProdId.get(it.productId);
                            const usedBatches = consumedStockBatchesByProdId.get(it.productId);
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
                        syncedItemsForBill = syncedItems;

                        tx.set(doc(db, 'bills', billId), {
                            items: syncedItems,
                            total: Math.min(10000, Math.max(0, Number(pendingBill.total) || 0)),
                            date: Number(pendingBill.date) || Date.now(),
                            status: pendingBill.status || 'completed',
                            isUdhar: Boolean(pendingBill.isUdhar),
                            ...(pendingBill.udharPaidAmount !== undefined
                                ? { udharPaidAmount: Number(pendingBill.udharPaidAmount) || 0 }
                                : {}),
                            ...(pendingBill.udharAmount !== undefined
                                ? { udharAmount: Number(pendingBill.udharAmount) || 0 }
                                : {}),
                            ...(pendingBill.userId ? { userId: pendingBill.userId } : {}),
                            ...(pendingBill.userName ? { userName: pendingBill.userName } : {}),
                            ...(pendingBill.userEmail ? { userEmail: pendingBill.userEmail } : {}),
                            ...(pendingBill.customerName ? { customerName: pendingBill.customerName } : {}),
                            ...(pendingBill.customerPhone ? { customerPhone: pendingBill.customerPhone } : {}),
                            ...(pendingBill.udhaarNote ? { udhaarNote: pendingBill.udhaarNote } : {}),
                            ...(pendingBill.linkedOtherCostId ? { linkedOtherCostId: pendingBill.linkedOtherCostId } : {}),
                            ...(pendingBill.costCategory ? { costCategory: pendingBill.costCategory } : {}),
                        });
                    }),
                    new Promise((_, reject) =>
                        setTimeout(() => reject(new Error('Sync transaction timeout')), 8000)
                    ),
                ]);

                // Offline bill succeeded server stock validation!
                removeOfflinePendingBill(billId);
                if (syncStockTransitions.length > 0) {
                    publishStockTransitionAlerts(syncStockTransitions).catch(() => {});
                }
                const syncedBill: Bill = { ...pendingBill, items: syncedItemsForBill, pendingOfflineSync: false };
                sqliteSaveBill(syncedBill).catch(() => {});
                window.dispatchEvent(new CustomEvent('offlineBillQueued', { detail: syncedBill }));
                window.dispatchEvent(new CustomEvent('offlineConflictResolvedByRetry', { detail: { billId, conflictId: `conflict_${billId}` } }));
                if (updatedProductsForCache.length > 0) {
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
                }
                // If this bill previously had a sync_conflicts entry, mark it resolved via retry
                const existingConflictRef = doc(db, 'sync_conflicts', `conflict_${billId}`);
                getDoc(existingConflictRef)
                    .then((snap) => {
                        if (snap.exists() && snap.data()?.status === 'unresolved') {
                            return setDoc(
                                existingConflictRef,
                                {
                                    status: 'resolved_retried',
                                    resolvedAt: Date.now(),
                                    resolvedBy: `${pendingBill.userName || 'Cashier'} (Retry All)`,
                                },
                                { merge: true }
                            );
                        }
                    })
                    .catch(() => {});
            } catch (syncErr: any) {
                if (syncErr?.isOfflineStockConflict) {
                    const conflictId = `conflict_${billId}`;
                    const nowTs = Date.now();
                    const normalizedConflicts: SyncConflictItem[] = (syncErr.conflictingItems || []).map((c: any) => ({
                        productId: String(c.productId || ''),
                        name: String(c.name || c.productName || 'Product'),
                        productName: String(c.productName || c.name || 'Product'),
                        requestedQty: Number(c.requestedQty) || 0,
                        availableStock: Number(c.availableStock) || 0,
                    }));
                    const conflictRecord: SyncConflictRecord = {
                        id: conflictId,
                        billId,
                        items: billItems,
                        conflictingItems: normalizedConflicts,
                        conflicts: normalizedConflicts,
                        total: Number(pendingBill.total) || 0,
                        billDate: Number(pendingBill.date) || nowTs,
                        createdAt: Number(pendingBill.date) || nowTs,
                        failedAt: nowTs,
                        conflictDetectedAt: nowTs,
                        userId: pendingBill.userId || '',
                        userName: pendingBill.userName || 'Staff',
                        userEmail: pendingBill.userEmail || '',
                        ...(pendingBill.isUdhar ? { isUdhar: true } : {}),
                        ...(pendingBill.udharPaidAmount !== undefined
                            ? { udharPaidAmount: Number(pendingBill.udharPaidAmount) || 0 }
                            : {}),
                        ...(pendingBill.udharAmount !== undefined
                            ? { udharAmount: Number(pendingBill.udharAmount) || 0 }
                            : {}),
                        ...(pendingBill.customerName ? { customerName: pendingBill.customerName } : {}),
                        ...(pendingBill.customerPhone ? { customerPhone: pendingBill.customerPhone } : {}),
                        ...(pendingBill.udhaarNote ? { udhaarNote: pendingBill.udhaarNote } : {}),
                        ...(pendingBill.linkedOtherCostId ? { linkedOtherCostId: pendingBill.linkedOtherCostId } : {}),
                        ...(pendingBill.costCategory ? { costCategory: pendingBill.costCategory } : {}),
                        reason: `Offline bill #${billId.slice(-5)} failed validation because stock was already billed online: ${syncErr.message}`,
                        status: 'unresolved',
                    };

                    try {
                        await setDoc(doc(db, 'sync_conflicts', conflictId), conflictRecord, { merge: true });
                    } catch (conflictWriteError) {
                        console.warn('Offline stock conflict was not saved; bill remains queued for retry:', conflictWriteError);
                        window.dispatchEvent(new CustomEvent('offlineSyncDeferred'));
                        break;
                    }

                    // Retire the local bill only after its conflict is safely visible to the cashier and admins.
                    removeOfflinePendingBill(billId);
                    sqliteDeleteBill(billId).catch(() => {});
                    if (pendingBill.isUdhar || pendingBill.linkedOtherCostId) {
                        removeUdhaarOtherCost(billId, pendingBill.linkedOtherCostId).catch(() => {});
                    }
                    window.dispatchEvent(new CustomEvent('offlineBillRejected', { detail: { billId } }));

                    if (Array.isArray(syncErr.liveSnapshots) && syncErr.liveSnapshots.length > 0) {
                        window.dispatchEvent(
                            new CustomEvent('offlineStockAdjust', {
                                detail: syncErr.liveSnapshots.map((s: any) => ({
                                    productId: s.productId,
                                    exactStock: s.stock,
                                    exactSoldCount: s.soldCount,
                                })),
                            })
                        );
                    }

                    publishCloudflareEvent({
                        id: conflictId,
                        kind: 'conflict',
                        severity: 'high',
                        title: `⚠️ Offline Bill #${billId.slice(-5)} Stock Conflict`,
                        body: conflictRecord.reason,
                        canonicalKey: `offline_conflict_${conflictId}`,
                        targetAudience: 'admins',
                        realAdminsOnly: true,
                        targetUid: conflictRecord.userId || undefined,
                        excludeOriginator: false,
                        sourceUid: conflictRecord.userId || undefined,
                        timestamp: nowTs,
                    }).catch(() => {});

                    logActivity(
                        'sync_conflict',
                        conflictRecord.reason,
                        conflictRecord.userId || 'offline_user',
                        conflictRecord.userName || 'Staff',
                        conflictRecord.userEmail || ''
                    ).catch(() => {});

                    window.dispatchEvent(
                        new CustomEvent('offlineSyncConflictDetected', { detail: conflictRecord })
                    );
                } else {
                    console.warn('Offline bill sync deferred due to network:', syncErr);
                    window.dispatchEvent(new CustomEvent('offlineSyncDeferred'));
                    break;
                }
            }
        }
    } finally {
        isSyncingOfflineBillsLock = false;
        window.dispatchEvent(
            new CustomEvent('offlineSyncStateChanged', {
                detail: { syncing: false, count: getOfflinePendingBills().length },
            })
        );
    }
};

export const retryAllOfflineConflictBills = async (conflictsToRetry: SyncConflictRecord[]): Promise<void> => {
    const existingQueue = getOfflinePendingBills();
    const byId = new Map<string, Bill>();
    existingQueue.forEach((b) => {
        if (b && b.id) byId.set(String(b.id), b);
    });
    conflictsToRetry.forEach((c) => {
        if (!c || !c.billId) return;
        byId.set(String(c.billId), {
            id: c.billId,
            items: Array.isArray(c.items) ? c.items : [],
            total: Number(c.total) || 0,
            date: Number(c.billDate || c.createdAt) || Date.now(),
            status: 'completed',
            isUdhar: Boolean(c.isUdhar),
            ...(c.udharPaidAmount !== undefined ? { udharPaidAmount: Number(c.udharPaidAmount) || 0 } : {}),
            ...(c.udharAmount !== undefined ? { udharAmount: Number(c.udharAmount) || 0 } : {}),
            ...(c.customerName ? { customerName: c.customerName } : {}),
            ...(c.customerPhone ? { customerPhone: c.customerPhone } : {}),
            ...(c.udhaarNote ? { udhaarNote: c.udhaarNote } : {}),
            ...(c.linkedOtherCostId ? { linkedOtherCostId: c.linkedOtherCostId } : {}),
            ...(c.costCategory ? { costCategory: c.costCategory } : {}),
            pendingOfflineSync: true,
            userId: c.userId || '',
            userName: c.userName || 'Staff',
            userEmail: c.userEmail || '',
        });
    });
    const combined = Array.from(byId.values());
    if (combined.length > 0) {
        saveOfflinePendingBills(combined);
    }
    await syncOfflinePendingBills();
};

export const resolveSyncConflictVoid = async (conflictId: string, adminName: string) => {
    await setDoc(
        doc(db, 'sync_conflicts', conflictId),
        {
            status: 'resolved_voided',
            resolvedAt: Date.now(),
            resolvedBy: adminName || 'Admin',
        },
        { merge: true }
    );
};

export const resolveSyncConflictForceApprove = async (
    conflict: SyncConflictRecord,
    adminName: string
) => {
    const now = Date.now();
    const clampedTotal = Math.min(10000, Math.max(0, Number(conflict.total) || 0));
    const billDate = Number(conflict.billDate || conflict.createdAt) || now;
    const isUdhar = Boolean(conflict.isUdhar);
    const approvedBill: Bill = {
        id: conflict.billId,
        items: conflict.items || [],
        total: clampedTotal,
        date: billDate,
        status: 'completed',
        isUdhar,
        ...(isUdhar && conflict.udharPaidAmount !== undefined
            ? { udharPaidAmount: Number(conflict.udharPaidAmount) || 0 }
            : {}),
        ...(isUdhar && conflict.udharAmount !== undefined
            ? { udharAmount: Number(conflict.udharAmount) || 0 }
            : {}),
        ...(conflict.customerName ? { customerName: conflict.customerName } : {}),
        ...(conflict.customerPhone ? { customerPhone: conflict.customerPhone } : {}),
        ...(conflict.udhaarNote ? { udhaarNote: conflict.udhaarNote } : {}),
        ...(conflict.linkedOtherCostId ? { linkedOtherCostId: conflict.linkedOtherCostId } : {}),
        ...(conflict.costCategory ? { costCategory: conflict.costCategory } : {}),
        pendingOfflineSync: false,
        ...(conflict.userId ? { userId: conflict.userId } : {}),
        ...(conflict.userName ? { userName: conflict.userName } : {}),
        ...(conflict.userEmail ? { userEmail: conflict.userEmail } : {}),
    };

    await setDoc(
        doc(db, 'bills', conflict.billId),
        {
            items: approvedBill.items,
            total: approvedBill.total,
            date: approvedBill.date,
            status: 'completed',
            isUdhar,
            ...(approvedBill.udharPaidAmount !== undefined
                ? { udharPaidAmount: approvedBill.udharPaidAmount }
                : {}),
            ...(approvedBill.udharAmount !== undefined
                ? { udharAmount: approvedBill.udharAmount }
                : {}),
            ...(approvedBill.customerName ? { customerName: approvedBill.customerName } : {}),
            ...(approvedBill.customerPhone ? { customerPhone: approvedBill.customerPhone } : {}),
            ...(approvedBill.udhaarNote ? { udhaarNote: approvedBill.udhaarNote } : {}),
            ...(approvedBill.linkedOtherCostId ? { linkedOtherCostId: approvedBill.linkedOtherCostId } : {}),
            ...(approvedBill.costCategory ? { costCategory: approvedBill.costCategory } : {}),
            ...(approvedBill.userId ? { userId: approvedBill.userId } : {}),
            ...(approvedBill.userName ? { userName: approvedBill.userName } : {}),
            ...(approvedBill.userEmail ? { userEmail: approvedBill.userEmail } : {}),
        },
        { merge: true }
    );
    sqliteSaveBill(approvedBill).catch(() => {});
    window.dispatchEvent(new CustomEvent('offlineBillQueued', { detail: approvedBill }));

    const qtyByProduct = new Map<string, { qty: number; fallbackName: string }>();
    for (const item of conflict.items || []) {
        if (!item?.productId) continue;
        const pid = String(item.productId);
        const qty = Math.max(1, Number(item.quantity) || 1);
        const existing = qtyByProduct.get(pid);
        if (existing) {
            existing.qty += qty;
        } else {
            qtyByProduct.set(pid, { qty, fallbackName: item.name || 'Product' });
        }
    }

    const forceApprovedTransitions: StockTransitionInput[] = [];
    for (const [productId, agg] of qtyByProduct.entries()) {
        try {
            const pRef = doc(db, 'products', productId);
            const pSnap = await getDoc(pRef);
            if (pSnap.exists()) {
                const pData = pSnap.data();
                const curStock = Math.max(0, Number(pData?.stock ?? 0));
                const curSold = Math.max(0, Number(pData?.soldCount ?? 0));
                const nextStock = Math.max(0, curStock - agg.qty);
                const nextSold = curSold + agg.qty;
                const { updatedCostBatches } = consumeProductCostBatchesForSale(
                    { ...pData, stock: curStock },
                    agg.qty
                );
                const hasStockBatches =
                    isFrozenCategory(pData?.category) ||
                    Boolean(pData?.trackBatches) ||
                    (Array.isArray(pData?.stockBatches) && pData.stockBatches.length > 0);
                const nextStockBatches = hasStockBatches
                    ? consumeStockBatchesForSale(
                          {
                              id: productId,
                              stock: curStock,
                              trackBatches: pData?.trackBatches,
                              stockBatches: pData?.stockBatches,
                              unitMode: pData?.unitMode,
                              packSize: pData?.packSize,
                              category: pData?.category,
                          },
                          agg.qty
                      ).updatedStockBatches
                    : undefined;
                await setDoc(
                    pRef,
                    {
                        stock: nextStock,
                        soldCount: nextSold,
                        costBatches: updatedCostBatches,
                        ...(hasStockBatches
                            ? {
                                  trackBatches: true,
                                  stockBatches: nextStockBatches || [],
                              }
                            : {}),
                        updatedAt: now,
                    },
                    { merge: true }
                );
                saveLocalCostBatchesEntry(productId, pData?.name || agg.fallbackName, updatedCostBatches);
                forceApprovedTransitions.push({
                    productId,
                    productName: pData?.name || agg.fallbackName,
                    prevStock: curStock,
                    nextStock,
                    category: pData?.category,
                });
                window.dispatchEvent(
                    new CustomEvent('offlineStockAdjust', {
                        detail: [
                            {
                                productId,
                                exactStock: nextStock,
                                exactSoldCount: nextSold,
                                exactCostBatches: updatedCostBatches,
                                ...(nextStockBatches ? { exactStockBatches: nextStockBatches } : {}),
                            },
                        ],
                    })
                );
            }
        } catch {}
    }
    if (forceApprovedTransitions.length > 0) {
        publishStockTransitionAlerts(forceApprovedTransitions).catch(() => {});
    }

    await setDoc(
        doc(db, 'sync_conflicts', conflict.id),
        {
            status: 'resolved_forced',
            resolvedAt: now,
            resolvedBy: adminName || 'Admin',
        },
        { merge: true }
    );
};
