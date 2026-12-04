import { useState, useEffect, useMemo } from 'react';
import {
    collection,
    query,
    onSnapshot,
    deleteDoc,
    doc,
    orderBy,
    setDoc,
    getDocs,
    writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { useAuth } from '../AuthContext';
import { sqliteSaveProduct, sqliteDeleteProduct } from '../sqliteAdapter';
import { publishStockTransitionAlerts } from '../stockAlerts';
import {
    buildInitialStockBatchesForProduct,
    isFrozenCategory,
    normalizeStockBatches,
    normalizeUnitMode,
    normalizePackSize,
    reconcileStockBatchesOnManualEdit,
} from '../batchUtils';
import {
    markProductDeletedLocal,
    unmarkProductsDeletedLocal,
    getDeletedProductIds,
    getDeletedProductNames,
    purgeStockAlertsForDeletedProducts,
    saveLocalBuyPriceEntry,
    saveLocalCostBatchesEntry,
} from '../ProductsContext';
import {
    type Product,
    type Bill,
    type BillItem,
    commitOfflineReady,
    normalizeCostBatches,
} from './costBatchUtils';

export function useProducts(searchQuery: string = '') {
    const [products, setProducts] = useState<Product[]>([]);
    const [loading, setLoading] = useState(true);
    const { user } = useAuth();

    useEffect(() => {
        if (!user) {
            setProducts([]);
            setLoading(false);
            return;
        }

        const q = query(
            collection(db, 'products'),
            orderBy('createdAt', 'desc')
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const data: Product[] = [];
            snapshot.forEach((docSnap) => {
                data.push({ id: docSnap.id, ...docSnap.data() } as Product);
            });
            data.sort((a, b) => (b.soldCount || 0) - (a.soldCount || 0));
            setProducts(data);
            setLoading(false);
        }, (error) => {
            handleFirestoreError(error, OperationType.LIST, 'products');
        });

        return () => unsubscribe();
    }, [user]);

    const filtered = useMemo(() => {
        if (!searchQuery) return products;
        const lower = searchQuery.toLowerCase();
        return products.filter(p => (p.name || '').toLowerCase().includes(lower));
    }, [products, searchQuery]);

    return { products: filtered, loading };
}

export function useBills() {
    const [bills, setBills] = useState<Bill[]>([]);
    const [loading, setLoading] = useState(true);
    const { user } = useAuth();

    useEffect(() => {
        if (!user) {
            setBills([]);
            setLoading(false);
            return;
        }

        const q = query(
            collection(db, 'bills'),
            orderBy('date', 'desc')
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const data: Bill[] = [];
            snapshot.forEach((docSnap) => {
                data.push({ id: docSnap.id, ...docSnap.data() } as Bill);
            });
            setBills(data);
            setLoading(false);
        }, (error) => {
            handleFirestoreError(error, OperationType.LIST, 'bills');
        });

        return () => unsubscribe();
    }, [user]);

    return { bills, loading };
}

export const addProduct = async (product: Omit<Product, 'id'>, existingId?: string): Promise<string> => {
    const newDocRef = existingId ? doc(db, 'products', existingId) : doc(collection(db, 'products'));
    const cleanName = String(product.name || '').trim();
    unmarkProductsDeletedLocal([newDocRef.id], cleanName ? [cleanName] : undefined);
    const resolvedCostPrice =
        product.costPrice !== undefined && product.costPrice !== null && !isNaN(Number(product.costPrice)) && Number(product.costPrice) >= 0
            ? Math.min(10000, Math.max(0, Number(product.costPrice)))
            : undefined;
    const cleanStock = Math.min(10000, Math.max(0, Number(product.stock) || 0));
    const unitMode = normalizeUnitMode(product.unitMode, product.packSize);
    const packSize = unitMode === 'packet' ? normalizePackSize('packet', product.packSize) : 1;
    const isFrozen = isFrozenCategory(product.category);
    const trackBatches =
        isFrozen ||
        Boolean(product.trackBatches) ||
        (Array.isArray(product.stockBatches) && product.stockBatches.length > 0);
    const createdAtMs = Number(product.createdAt) || Date.now();
    let cleanStockBatches = trackBatches
        ? normalizeStockBatches(product.stockBatches, cleanStock)
        : undefined;
    if (trackBatches && cleanStock > 0 && (!cleanStockBatches || cleanStockBatches.length === 0)) {
        cleanStockBatches = buildInitialStockBatchesForProduct(
            {
                name: cleanName,
                category: product.category,
                unitMode,
                packSize,
                trackBatches: true,
            },
            cleanStock,
            { addedAt: createdAtMs, forceTrack: true }
        ).stockBatches;
    }
    const normalizedProduct: Omit<Product, 'id'> = {
        ...product,
        name: cleanName,
        price: Math.min(10000, Math.max(0, Number(product.price) || 0)),
        ...(resolvedCostPrice !== undefined ? { costPrice: resolvedCostPrice } : {}),
        unitMode,
        packSize,
        ...(trackBatches ? { trackBatches: true } : {}),
        ...(cleanStockBatches && cleanStockBatches.length > 0 ? { stockBatches: cleanStockBatches } : {}),
        stock: cleanStock,
        soldCount: Math.max(0, Number(product.soldCount) || 0),
        createdAt: createdAtMs,
        updatedAt: Date.now(),
    };
    if (resolvedCostPrice !== undefined) {
        saveLocalBuyPriceEntry(newDocRef.id, cleanName, resolvedCostPrice);
        setDoc(
            doc(db, 'settings', 'product_buy_prices'),
            {
                items: {
                    [newDocRef.id]: {
                        id: newDocRef.id,
                        name: cleanName,
                        costPrice: resolvedCostPrice,
                        updatedAt: Date.now(),
                    },
                },
                updatedAt: Date.now(),
            },
            { merge: true }
        ).catch(() => {});
    }
    sqliteSaveProduct({ id: newDocRef.id, ...normalizedProduct }).catch(() => {});
    await commitOfflineReady(
        setDoc(newDocRef, normalizedProduct),
        'products',
        OperationType.CREATE
    );
    return newDocRef.id;
};

export const updateProduct = async (
    id: string,
    data: Partial<Product>,
    knownPrevStock?: number
): Promise<void> => {
    if (getDeletedProductIds().has(String(id))) return;
    if (data.name && getDeletedProductNames().has(String(data.name).toLowerCase().trim())) {
        unmarkProductsDeletedLocal([id], [data.name]);
    }
    const sanitizedData: Partial<Product> = { ...data };
    if (sanitizedData.stock !== undefined) {
        sanitizedData.stock = Math.min(10000, Math.max(0, Number(sanitizedData.stock) || 0));
    }
    if (sanitizedData.price !== undefined) {
        sanitizedData.price = Math.min(10000, Math.max(0, Number(sanitizedData.price) || 0));
    }
    if (sanitizedData.unitMode !== undefined) {
        sanitizedData.unitMode = normalizeUnitMode(sanitizedData.unitMode, sanitizedData.packSize);
        if (sanitizedData.unitMode === 'packet') {
            sanitizedData.packSize = normalizePackSize('packet', sanitizedData.packSize);
        } else if (sanitizedData.packSize === undefined) {
            sanitizedData.packSize = 1;
        }
    } else if (sanitizedData.packSize !== undefined) {
        sanitizedData.packSize = normalizePackSize('packet', sanitizedData.packSize);
    }
    if (isFrozenCategory(sanitizedData.category)) {
        sanitizedData.trackBatches = true;
    }
    if (Array.isArray(sanitizedData.stockBatches)) {
        sanitizedData.stockBatches = normalizeStockBatches(
            sanitizedData.stockBatches,
            sanitizedData.stock
        );
        if (sanitizedData.stockBatches.length > 0 && sanitizedData.trackBatches === undefined) {
            sanitizedData.trackBatches = true;
        }
    }
    if (Array.isArray(sanitizedData.costBatches)) {
        sanitizedData.costBatches = normalizeCostBatches(
            sanitizedData.costBatches,
            sanitizedData.stock
        );
        saveLocalCostBatchesEntry(id, sanitizedData.name, sanitizedData.costBatches);
    }
    if (sanitizedData.costPrice !== undefined || Array.isArray(sanitizedData.costBatches)) {
        if (sanitizedData.costPrice !== undefined) {
            sanitizedData.costPrice = Math.min(10000, Math.max(0, Number(sanitizedData.costPrice) || 0));
            saveLocalBuyPriceEntry(id, sanitizedData.name, sanitizedData.costPrice);
            if (sanitizedData.costPrice > 0) {
                backfillPreviousUnsetBillsWithBuyPrice(
                    id,
                    sanitizedData.name || '',
                    sanitizedData.costPrice
                );
            }
        }
        setDoc(
            doc(db, 'settings', 'product_buy_prices'),
            {
                items: {
                    [id]: {
                        id,
                        ...(sanitizedData.name ? { name: sanitizedData.name } : {}),
                        ...(sanitizedData.costPrice !== undefined
                            ? { costPrice: sanitizedData.costPrice }
                            : {}),
                        ...(Array.isArray(sanitizedData.costBatches)
                            ? { costBatches: sanitizedData.costBatches }
                            : {}),
                        updatedAt: Date.now(),
                    },
                },
                updatedAt: Date.now(),
            },
            { merge: true }
        ).catch(() => {});
    }
    const payload = { ...sanitizedData, updatedAt: Date.now() };

    let prevStockForAlert: number | null =
        typeof knownPrevStock === 'number' && Number.isFinite(knownPrevStock)
            ? Math.max(0, knownPrevStock)
            : null;
    let prodNameForAlert = sanitizedData.name || '';
    let prodCategoryForAlert = sanitizedData.category || '';
    if (sanitizedData.stock !== undefined) {
        try {
            const rawLocal = localStorage.getItem('local_products_fallback');
            if (rawLocal) {
                const parsed = JSON.parse(rawLocal);
                if (Array.isArray(parsed)) {
                    const match = parsed.find((p: any) => String(p?.id || '') === String(id));
                    if (match) {
                        const matchPrevStock = Math.max(0, Number(match.stock ?? 0));
                        if (prevStockForAlert === null) {
                            prevStockForAlert = matchPrevStock;
                        }
                        if (!prodNameForAlert && match.name) prodNameForAlert = String(match.name);
                        if (!prodCategoryForAlert && match.category) prodCategoryForAlert = String(match.category);
                        if (
                            !Array.isArray(sanitizedData.stockBatches) &&
                            (isFrozenCategory(sanitizedData.category || match.category) ||
                                Boolean(sanitizedData.trackBatches ?? match.trackBatches) ||
                                (Array.isArray(match.stockBatches) && match.stockBatches.length > 0))
                        ) {
                            const basePrev = prevStockForAlert !== null ? prevStockForAlert : matchPrevStock;
                            const autoBatches = reconcileStockBatchesOnManualEdit(
                                {
                                    ...match,
                                    category: sanitizedData.category || match.category,
                                    trackBatches: true,
                                },
                                basePrev,
                                sanitizedData.stock
                            );
                            sanitizedData.trackBatches = true;
                            sanitizedData.stockBatches = autoBatches;
                            payload.trackBatches = true;
                            payload.stockBatches = autoBatches;
                        }
                    }
                }
            }
        } catch {}
    }

    sqliteSaveProduct({ id, ...payload } as Product).catch(() => {});
    await commitOfflineReady(
        setDoc(doc(db, 'products', id), payload, { merge: true }),
        `products/${id}`,
        OperationType.UPDATE
    );

    if (sanitizedData.stock !== undefined && prevStockForAlert !== null) {
        publishStockTransitionAlerts([
            {
                productId: String(id),
                productName: prodNameForAlert || 'Product',
                prevStock: prevStockForAlert,
                nextStock: Number(sanitizedData.stock),
                category: prodCategoryForAlert,
            },
        ]).catch(() => {});
    }
};

/**
 * Retroactively backfills `costPrice` onto any previous bills where a line item matching
 * `productId` or `productName` was billed while its buy price was unset (`costPrice` missing or <= 0).
 */
export const backfillPreviousUnsetBillsWithBuyPrice = (
    productId: string,
    productName: string,
    newBuyPrice: number
): void => {
    const cleanCost = Math.min(10000, Math.max(0, Number(newBuyPrice) || 0));
    if (cleanCost <= 0) return;
    const targetId = String(productId || '').toLowerCase().trim();
    const targetName = String(productName || '').toLowerCase().trim();
    if (!targetId && !targetName) return;

    try {
        localStorage.removeItem('local_z_reports_fallback');
        window.dispatchEvent(
            new CustomEvent('backfillBillsProductBuyPrice', {
                detail: {
                    productId: String(productId || '').trim(),
                    productName: String(productName || '').trim(),
                    costPrice: cleanCost,
                },
            })
        );
    } catch {}

    getDocs(collection(db, 'bills'))
        .then(async (snap) => {
            const updates: Array<{ id: string; items: BillItem[] }> = [];
            snap.forEach((docSnap) => {
                const data = docSnap.data();
                const rawItems = Array.isArray(data?.items) ? data.items : [];
                let modified = false;
                const nextItems = rawItems.map((it: any) => {
                    if (!it || typeof it !== 'object') return it;
                    const itId = String(it.productId || it.id || '').toLowerCase().trim();
                    const itName = String(it.name || '').toLowerCase().trim();
                    const matchesProduct =
                        (targetId && itId === targetId) || (targetName && itName === targetName);
                    const hasExistingPositiveCost =
                        it.costPrice !== undefined &&
                        it.costPrice !== null &&
                        !isNaN(Number(it.costPrice)) &&
                        Number(it.costPrice) > 0;
                    if (matchesProduct && !hasExistingPositiveCost) {
                        modified = true;
                        return { ...it, costPrice: cleanCost };
                    }
                    return it;
                });
                if (modified) {
                    updates.push({ id: docSnap.id, items: nextItems });
                }
            });

            for (let i = 0; i < updates.length; i += 400) {
                const batch = writeBatch(db);
                updates.slice(i, i + 400).forEach((u) => {
                    batch.update(doc(db, 'bills', u.id), { items: u.items });
                });
                await batch.commit();
            }
        })
        .catch(() => {});
};

export const deleteProduct = async (id: string, productName?: string): Promise<void> => {
    const cleanName = productName ? String(productName).trim() : '';
    markProductDeletedLocal(id, cleanName || undefined);
    sqliteDeleteProduct(id).catch(() => {});
    purgeStockAlertsForDeletedProducts(
        [id],
        cleanName ? [cleanName] : undefined,
        false
    ).catch(() => {});

    if (cleanName) {
        const lowerTarget = cleanName.toLowerCase();
        getDocs(collection(db, 'products'))
            .then((snap) => {
                snap.forEach((docSnap) => {
                    const dName = String(docSnap.data()?.name || '').toLowerCase().trim();
                    if (docSnap.id === id || (lowerTarget && dName === lowerTarget)) {
                        markProductDeletedLocal(docSnap.id, cleanName);
                        sqliteDeleteProduct(docSnap.id).catch(() => {});
                        deleteDoc(doc(db, 'products', docSnap.id)).catch(() => {});
                    }
                });
            })
            .catch(() => {});
    }

    await commitOfflineReady(
        deleteDoc(doc(db, 'products', id)),
        `products/${id}`,
        OperationType.DELETE
    );
};

export function useAdminPin() {
    const [pin, setPin] = useState<string>(() => localStorage.getItem('adminPin') || '8521');
    const [loading, setLoading] = useState(true);
    const { user } = useAuth();

    useEffect(() => {
        const handlePinUpdated = (e: Event) => {
            const customEvent = e as CustomEvent<string>;
            if (customEvent.detail) {
                setPin(String(customEvent.detail));
            } else {
                const localPin = localStorage.getItem('adminPin');
                if (localPin) setPin(localPin);
            }
        };
        window.addEventListener('adminPinUpdated', handlePinUpdated);

        if (!user) {
            setLoading(false);
            return () => window.removeEventListener('adminPinUpdated', handlePinUpdated);
        }

        const unsubscribe = onSnapshot(doc(db, 'settings', 'admin_pin'), (docSnap) => {
            if (docSnap.exists() && docSnap.data().pin) {
                const remotePin = String(docSnap.data().pin);
                setPin(remotePin);
                localStorage.setItem('adminPin', remotePin);
            } else {
                const localPin = localStorage.getItem('adminPin');
                setPin(localPin || '8521');
            }
            setLoading(false);
        }, (error) => {
            const localPin = localStorage.getItem('adminPin');
            setPin(localPin || '8521');
            setLoading(false);
            console.debug("Could not fetch admin PIN from database:", error.message || error);
        });

        return () => {
            unsubscribe();
            window.removeEventListener('adminPinUpdated', handlePinUpdated);
        };
    }, [user]);

    return { adminPin: pin, loading };
}

export const updateAdminPin = async (_userId: string, newPin: string) => {
    localStorage.setItem('adminPin', newPin);
    window.dispatchEvent(new CustomEvent('adminPinUpdated', { detail: newPin }));
    await commitOfflineReady(
        setDoc(doc(db, 'settings', 'admin_pin'), { pin: newPin }, { merge: true }),
        'settings/admin_pin',
        OperationType.UPDATE
    );
};

export interface ActivityLog {
    id?: string;
    eventType: 'failed_login' | 'privilege_change' | 'stock_modification' | 'backup' | string;
    description: string;
    timestamp: number;
    userId: string;
    userName: string;
    userEmail: string;
}

export const logActivity = async (
    eventType: 'failed_login' | 'privilege_change' | 'stock_modification' | 'backup' | string,
    description: string,
    userId: string,
    userName: string,
    userEmail: string
) => {
    try {
        const logRef = doc(collection(db, 'activity_logs'));
        setDoc(logRef, {
            eventType,
            description,
            timestamp: Date.now(),
            userId,
            userName,
            userEmail,
        }).catch((e) => {
            console.debug('Failed to log activity:', e);
        });
    } catch (e) {
        console.debug('Failed to log activity:', e);
    }
};
