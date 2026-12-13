import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useMemo,
  useRef,
} from "react";
import {
  collection,
  onSnapshot,
  deleteDoc,
  doc,
  setDoc,
  getDoc,
} from "firebase/firestore";
import { db } from "./firebase";
import { useAuth } from "./AuthContext";
import { preloadProductImages } from "./imageUtils";
import { sqliteSaveProducts, sqliteSaveProduct, sqliteDeleteProduct, sqliteGetProducts, sqliteClearProducts } from "./sqliteAdapter";
import type { CostBatch } from "./firestoreHooks";
import {
  buildInitialStockBatchesForProduct,
  consumeStockBatchesForSale,
  isFrozenCategory,
  normalizePackSize,
  normalizeStockBatches,
  normalizeUnitMode,
  reconcileStockBatchesOnManualEdit,
  type ProductUnitMode,
  type StockBatch,
} from "./batchUtils";
import { scheduleStoreSnapshotSyncToEdge } from "./cloudflareEvents";
import { cancelNativeNotificationsForProduct } from "./utils";

let cachedDeletedIdsSet: Set<string> | null = null;
let cachedDeletedNamesSet: Set<string> | null = null;
let cachedBuyPricesMap: Record<string, number> | null = null;
let cachedCostBatchesMap: Record<string, CostBatch[]> | null = null;

export const getDeletedProductIds = (): Set<string> => {
  if (cachedDeletedIdsSet) return new Set(cachedDeletedIdsSet);
  try {
    const raw = localStorage.getItem("deleted_product_ids");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        cachedDeletedIdsSet = new Set(parsed.map(String));
        return new Set(cachedDeletedIdsSet);
      }
    }
  } catch {}
  cachedDeletedIdsSet = new Set<string>();
  return new Set<string>();
};

export const getDeletedProductNames = (): Set<string> => {
  if (cachedDeletedNamesSet) return new Set(cachedDeletedNamesSet);
  try {
    const raw = localStorage.getItem("deleted_product_names");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        cachedDeletedNamesSet = new Set(
          parsed.map((n) => String(n).toLowerCase().trim()).filter(Boolean)
        );
        return new Set(cachedDeletedNamesSet);
      }
    }
  } catch {}
  cachedDeletedNamesSet = new Set<string>();
  return new Set<string>();
};

export const markProductDeletedLocal = (id: string, name?: string) => {
  try {
    if (id) {
      const set = getDeletedProductIds();
      set.add(String(id));
      const trimmed = Array.from(set).slice(-500);
      cachedDeletedIdsSet = new Set(trimmed);
      localStorage.setItem("deleted_product_ids", JSON.stringify(trimmed));
    }
    if (name && String(name).trim()) {
      const nameSet = getDeletedProductNames();
      nameSet.add(String(name).toLowerCase().trim());
      const trimmedNames = Array.from(nameSet).slice(-500);
      cachedDeletedNamesSet = new Set(trimmedNames);
      localStorage.setItem("deleted_product_names", JSON.stringify(trimmedNames));
    }
  } catch {}
};

export const unmarkProductsDeletedLocal = (ids?: string[], names?: string[]) => {
  try {
    if (!ids && !names) {
      cachedDeletedIdsSet = new Set();
      cachedDeletedNamesSet = new Set();
      localStorage.removeItem("deleted_product_ids");
      localStorage.removeItem("deleted_product_names");
      localStorage.removeItem("products_purged_at");
      return;
    }
    if (ids && ids.length > 0) {
      const set = getDeletedProductIds();
      ids.forEach((id) => set.delete(String(id)));
      cachedDeletedIdsSet = new Set(set);
      localStorage.setItem("deleted_product_ids", JSON.stringify(Array.from(set)));
    }
    if (names && names.length > 0) {
      const nameSet = getDeletedProductNames();
      names.forEach((n) => nameSet.delete(String(n).toLowerCase().trim()));
      cachedDeletedNamesSet = new Set(nameSet);
      localStorage.setItem("deleted_product_names", JSON.stringify(Array.from(nameSet)));
    }
  } catch {}
};

/**
 * Removes stock alert events for deleted products (or clears the entire stock_alerts_feed when clearAll=true)
 * from both local storage tracking and Firestore `settings/stock_alerts_feed`.
 */
export const purgeStockAlertsForDeletedProducts = async (
  productIds?: string[],
  productNames?: string[],
  clearAll: boolean = false
): Promise<void> => {
  const idSet = new Set((productIds || []).map((id) => String(id).trim()).filter(Boolean));
  const nameSet = new Set(
    (productNames || []).map((n) => String(n).toLowerCase().trim()).filter(Boolean)
  );

  // 1. Clean local stock tracking & buy price maps so stale stock states or buy-cost reminders never fire
  try {
    if (clearAll) {
      cachedBuyPricesMap = {};
      cachedCostBatchesMap = {};
      localStorage.removeItem("last_seen_stocks_v1");
      localStorage.removeItem("unset_buy_cost_first_seen_v1");
      localStorage.removeItem("local_product_buy_prices");
      localStorage.removeItem("local_product_cost_batches");
    } else if (idSet.size > 0 || nameSet.size > 0) {
      const rawStocks = localStorage.getItem("last_seen_stocks_v1");
      if (rawStocks) {
        const parsed = JSON.parse(rawStocks);
        if (parsed && typeof parsed === "object") {
          idSet.forEach((id) => delete parsed[id]);
          localStorage.setItem("last_seen_stocks_v1", JSON.stringify(parsed));
        }
      }
      const rawFirstSeen = localStorage.getItem("unset_buy_cost_first_seen_v1");
      if (rawFirstSeen) {
        const parsed = JSON.parse(rawFirstSeen);
        if (parsed && typeof parsed === "object") {
          idSet.forEach((id) => delete parsed[id]);
          localStorage.setItem("unset_buy_cost_first_seen_v1", JSON.stringify(parsed));
        }
      }
      const buyPrices = { ...getLocalSavedBuyPricesMap() };
      idSet.forEach((id) => delete buyPrices[`id:${id}`]);
      nameSet.forEach((n) => delete buyPrices[`name:${n}`]);
      cachedBuyPricesMap = buyPrices;
      localStorage.setItem("local_product_buy_prices", JSON.stringify(buyPrices));

      const batchesMap = { ...getLocalSavedCostBatchesMap() };
      idSet.forEach((id) => delete batchesMap[`id:${id}`]);
      nameSet.forEach((n) => delete batchesMap[`name:${n}`]);
      cachedCostBatchesMap = batchesMap;
      localStorage.setItem("local_product_cost_batches", JSON.stringify(batchesMap));
    }
  } catch {}

  // 2. Clean Firestore `settings/product_buy_prices` so deleted products do not remain in cloud settings
  try {
    const buyPricesRef = doc(db, "settings", "product_buy_prices");
    if (clearAll) {
      await setDoc(buyPricesRef, { items: {}, updatedAt: Date.now() });
    } else if (idSet.size > 0 || nameSet.size > 0) {
      const bpSnap = await getDoc(buyPricesRef);
      if (bpSnap.exists()) {
        const bpData = bpSnap.data();
        const existingItems =
          bpData?.items && typeof bpData.items === "object" ? { ...bpData.items } : {};
        let bpChanged = false;
        for (const key of Object.keys(existingItems)) {
          const entry = existingItems[key];
          const entryId = String(entry?.id || key || "").trim();
          const entryName = String(entry?.name || "").toLowerCase().trim();
          if ((entryId && idSet.has(entryId)) || (entryName && nameSet.has(entryName))) {
            delete existingItems[key];
            bpChanged = true;
          }
        }
        if (bpChanged) {
          await setDoc(buyPricesRef, { items: existingItems, updatedAt: Date.now() });
        }
      }
    }
  } catch {}

  // 3. Clean Firestore `settings/stock_alerts_feed`
  try {
    const feedRef = doc(db, "settings", "stock_alerts_feed");
    if (clearAll) {
      await setDoc(
        feedRef,
        { latestAlerts: [], items: [], updatedAt: Date.now() },
        { merge: true }
      );
      return;
    }

    if (idSet.size === 0 && nameSet.size === 0) return;

    const snap = await getDoc(feedRef);
    if (!snap.exists()) return;
    const data = snap.data();
    const latestAlerts: any[] = Array.isArray(data?.latestAlerts) ? data.latestAlerts : [];
    const items: any[] = Array.isArray(data?.items) ? data.items : [];

    const shouldKeep = (entry: any) => {
      if (!entry || typeof entry !== "object") return false;
      const pid = String(entry.productId || "").trim();
      const pname = String(entry.productName || "").toLowerCase().trim();
      if (pid && idSet.has(pid)) return false;
      if (pname && nameSet.has(pname)) return false;
      return true;
    };

    const filteredLatest = latestAlerts.filter(shouldKeep);
    const filteredItems = items.filter(shouldKeep);

    if (
      filteredLatest.length !== latestAlerts.length ||
      filteredItems.length !== items.length
    ) {
      await setDoc(
        feedRef,
        {
          latestAlerts: filteredLatest,
          items: filteredItems,
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    }
  } catch {}
};

export const isDummyProduct = (raw: any) => {
  if (!raw || typeof raw !== "object") return true;
  const p = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? { ...raw.data, ...raw } : raw;
  const id = String(p.id || "").toLowerCase().trim();
  const rawName = typeof p.name === "string" ? p.name.trim() : "";
  const name = rawName.toLowerCase();
  const hasInvalidPrice =
    p.price === undefined || p.price === null || isNaN(Number(p.price));

  return (
    !rawName ||
    hasInvalidPrice ||
    ["p1", "p2", "p3", "p4", "p5", "p6", "p7"].includes(id) ||
    name.includes("bytes test")
  );
};

export const getLocalSavedBuyPricesMap = (): Record<string, number> => {
  if (cachedBuyPricesMap) return cachedBuyPricesMap;
  try {
    const raw = localStorage.getItem("local_product_buy_prices");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        cachedBuyPricesMap = parsed;
        return cachedBuyPricesMap;
      }
    }
  } catch {}
  cachedBuyPricesMap = {};
  return cachedBuyPricesMap;
};

export const saveLocalBuyPriceEntry = (id?: string, name?: string, costPrice?: number) => {
  if (costPrice === undefined || costPrice === null || isNaN(Number(costPrice)) || Number(costPrice) < 0) return;
  try {
    const map = getLocalSavedBuyPricesMap();
    const numCost = Number(costPrice);
    let changed = false;
    if (id) {
      const k = `id:${String(id).trim()}`;
      if (map[k] !== numCost) {
        map[k] = numCost;
        changed = true;
      }
    }
    if (name) {
      const k = `name:${String(name).toLowerCase().trim()}`;
      if (map[k] !== numCost) {
        map[k] = numCost;
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem("local_product_buy_prices", JSON.stringify(map));
    }
  } catch {}
};

export const getLocalSavedCostBatchesMap = (): Record<string, CostBatch[]> => {
  if (cachedCostBatchesMap) return cachedCostBatchesMap;
  try {
    const raw = localStorage.getItem("local_product_cost_batches");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        cachedCostBatchesMap = parsed;
        return cachedCostBatchesMap;
      }
    }
  } catch {}
  cachedCostBatchesMap = {};
  return cachedCostBatchesMap;
};

export const saveLocalCostBatchesEntry = (id?: string, name?: string, batches?: CostBatch[]) => {
  if (!Array.isArray(batches)) return;
  try {
    const map = getLocalSavedCostBatchesMap();
    const clean = batches
      .filter(
        (b) =>
          b &&
          typeof b === "object" &&
          !isNaN(Number(b.costPrice)) &&
          Number(b.costPrice) > 0 &&
          Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0)) > 0
      )
      .map((b, idx) => {
        const rem = Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0));
        const initQty = Math.max(rem, Number(b.quantity ?? b.remainingQty ?? rem));
        return {
          id: String(b.id || `batch_${Date.now()}_${idx}`),
          costPrice: Number(b.costPrice),
          remainingQty: rem,
          quantity: initQty,
          effectiveDate: Number(b.effectiveDate || b.createdAt) || Date.now(),
          createdAt: Number(b.createdAt) || Date.now(),
          ...(b.note ? { note: String(b.note) } : {}),
        };
      });
    if (id) map[`id:${String(id).trim()}`] = clean;
    if (name) map[`name:${String(name).toLowerCase().trim()}`] = clean;
    localStorage.setItem("local_product_cost_batches", JSON.stringify(map));
  } catch {}
};

export const normalizeAndDedupeProducts = (items: any[]): Product[] => {
  const deletedIds = getDeletedProductIds();
  const deletedNames = getDeletedProductNames();
  const savedBuyPrices = getLocalSavedBuyPricesMap();
  const savedCostBatches = getLocalSavedCostBatchesMap();
  let buyPricesModified = false;
  let costBatchesModified = false;
  const map = new Map<string, Product>();
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item =
      rawItem.data && typeof rawItem.data === "object" && !Array.isArray(rawItem.data)
        ? { ...rawItem.data, ...rawItem, id: rawItem.id || rawItem.data.id }
        : rawItem;
    if (isDummyProduct(item)) continue;
    const cleanName = String(item.name || "").trim();
    const lowerName = cleanName.toLowerCase();
    const idStr = item.id ? String(item.id).trim() : undefined;
    if (idStr && deletedIds.has(idStr)) continue;
    if (lowerName && deletedNames.has(lowerName)) continue;

    const currentStock = Math.max(0, Number(item.stock) || 0);

    let rawBatches: any[] | undefined = Array.isArray(item.costBatches)
      ? item.costBatches
      : idStr && Array.isArray(savedCostBatches[`id:${idStr}`])
      ? savedCostBatches[`id:${idStr}`]
      : cleanName && Array.isArray(savedCostBatches[`name:${lowerName}`])
      ? savedCostBatches[`name:${lowerName}`]
      : undefined;

    let normalizedBatches: CostBatch[] | undefined = undefined;
    if (Array.isArray(rawBatches)) {
      let remainingCap = currentStock;
      const cleaned: CostBatch[] = [];
      for (let i = 0; i < rawBatches.length; i++) {
        const b = rawBatches[i];
        if (!b || typeof b !== "object") continue;
        const cp = Number(b.costPrice);
        const rawRem = Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0));
        if (isNaN(cp) || cp <= 0 || rawRem <= 0) continue;
        const clampedRem = Math.min(rawRem, Math.max(0, remainingCap));
        if (clampedRem <= 0) continue;
        remainingCap -= clampedRem;
        cleaned.push({
          id: String(b.id || `batch_${Date.now()}_${i}`),
          costPrice: cp,
          remainingQty: clampedRem,
          quantity: Math.max(clampedRem, Number(b.quantity ?? rawRem)),
          effectiveDate: Number(b.effectiveDate || b.createdAt) || Date.now(),
          createdAt: Number(b.createdAt) || Date.now(),
          ...(b.note ? { note: String(b.note) } : {}),
        });
      }
      normalizedBatches = cleaned;
      if (idStr) {
        savedCostBatches[`id:${idStr}`] = cleaned;
        costBatchesModified = true;
      }
      if (cleanName) {
        savedCostBatches[`name:${lowerName}`] = cleaned;
        costBatchesModified = true;
      }
    }

    let resolvedCostPrice: number | undefined = undefined;
    if (
      item.costPrice !== undefined &&
      item.costPrice !== null &&
      String(item.costPrice).trim() !== "" &&
      !isNaN(Number(item.costPrice)) &&
      Number(item.costPrice) >= 0
    ) {
      resolvedCostPrice = Number(item.costPrice);
    } else if (
      item.buyPrice !== undefined &&
      item.buyPrice !== null &&
      String(item.buyPrice).trim() !== "" &&
      !isNaN(Number(item.buyPrice)) &&
      Number(item.buyPrice) >= 0
    ) {
      resolvedCostPrice = Number(item.buyPrice);
    } else if (idStr && savedBuyPrices[`id:${idStr}`] !== undefined) {
      resolvedCostPrice = Number(savedBuyPrices[`id:${idStr}`]);
    } else if (cleanName && savedBuyPrices[`name:${lowerName}`] !== undefined) {
      resolvedCostPrice = Number(savedBuyPrices[`name:${lowerName}`]);
    } else if (Array.isArray(normalizedBatches) && normalizedBatches.length > 0) {
      const lastBatch = normalizedBatches[normalizedBatches.length - 1];
      if (lastBatch && !isNaN(Number(lastBatch.costPrice)) && Number(lastBatch.costPrice) >= 0) {
        resolvedCostPrice = Number(lastBatch.costPrice);
      }
    }

    if (resolvedCostPrice !== undefined) {
      if (idStr && savedBuyPrices[`id:${idStr}`] !== resolvedCostPrice) {
        savedBuyPrices[`id:${idStr}`] = resolvedCostPrice;
        buyPricesModified = true;
      }
      if (cleanName && savedBuyPrices[`name:${lowerName}`] !== resolvedCostPrice) {
        savedBuyPrices[`name:${lowerName}`] = resolvedCostPrice;
        buyPricesModified = true;
      }
    }

    const isFrozen = isFrozenCategory(item.category);
    const rawUnitMode = normalizeUnitMode(item.unitMode, item.packSize, item.category);
    const resolvedPackSize = normalizePackSize(rawUnitMode, item.packSize, item.category);
    const resolvedTrackBatches =
      isFrozen ||
      Boolean(item.trackBatches) ||
      (Array.isArray(item.stockBatches) && item.stockBatches.length > 0);
    let resolvedStockBatches =
      Array.isArray(item.stockBatches) && item.stockBatches.length > 0
        ? reconcileStockBatchesOnManualEdit(
            {
              ...item,
              category: isFrozen ? "frozen" : item.category,
              trackBatches: true,
              stockBatches: item.stockBatches,
            },
            currentStock,
            currentStock
          )
        : resolvedTrackBatches
          ? normalizeStockBatches(item.stockBatches, currentStock)
          : undefined;

    if (isFrozen && currentStock > 0 && (!resolvedStockBatches || resolvedStockBatches.length === 0)) {
      const rawTs = Number(item.updatedAt) || Number(item.createdAt) || Date.now();
      const TenDaysMs = 10 * 86400000;
      const anchorTs = rawTs > Date.now() - TenDaysMs ? rawTs : Date.now();
      resolvedStockBatches = buildInitialStockBatchesForProduct(
        {
          id: idStr,
          name: cleanName,
          category: "frozen",
          unitMode: rawUnitMode,
          packSize: resolvedPackSize,
          trackBatches: true,
        },
        currentStock,
        { addedAt: anchorTs, forceTrack: true }
      ).stockBatches;
    }

    const normalized: Product = {
      ...item,
      id: idStr,
      name: cleanName,
      price: Math.max(0, Number(item.price) || 0),
      unitMode: rawUnitMode,
      packSize: resolvedPackSize,
      ...(resolvedTrackBatches ? { trackBatches: true } : {}),
      ...(resolvedStockBatches && resolvedStockBatches.length > 0
        ? { stockBatches: resolvedStockBatches }
        : {}),
      ...(resolvedCostPrice !== undefined ? { costPrice: resolvedCostPrice } : {}),
      ...(normalizedBatches !== undefined ? { costBatches: normalizedBatches } : {}),
      stock: currentStock,
      soldCount: Math.max(0, Number(item.soldCount) || 0),
      createdAt: Number(item.createdAt) || Date.now(),
    };
    const key = lowerName || normalized.id || "";
    if (!map.has(key)) {
      map.set(key, normalized);
    } else {
      const existing = map.get(key)!;
      map.set(key, {
        ...existing,
        ...(existing.costPrice === undefined && normalized.costPrice !== undefined
          ? { costPrice: normalized.costPrice }
          : {}),
        ...((!existing.costBatches || existing.costBatches.length === 0) &&
        normalized.costBatches &&
        normalized.costBatches.length > 0
          ? { costBatches: normalized.costBatches }
          : {}),
        ...((!existing.stockBatches || existing.stockBatches.length === 0) &&
        normalized.stockBatches &&
        normalized.stockBatches.length > 0
          ? { stockBatches: normalized.stockBatches, trackBatches: true }
          : {}),
      });
    }
  }

  try {
    if (buyPricesModified) {
      localStorage.setItem("local_product_buy_prices", JSON.stringify(savedBuyPrices));
    }
    if (costBatchesModified) {
      localStorage.setItem("local_product_cost_batches", JSON.stringify(savedCostBatches));
    }
  } catch {}

  return sortCatalogProducts(Array.from(map.values()));
};

/**
 * Deterministic, single-source-of-truth product catalog sort comparator used across
 * localStorage, SQLite, Firestore snapshots, Home POS, and Products screen.
 * Sorts by popularity (soldCount descending), then createdAt descending, then name ascending, then id ascending.
 */
export const sortCatalogProducts = (items: Product[]): Product[] => {
  return [...items].sort((a, b) => {
    const countA = Number(a.soldCount) || 0;
    const countB = Number(b.soldCount) || 0;
    if (countB !== countA) return countB - countA;
    const timeA = Number(a.createdAt) || 0;
    const timeB = Number(b.createdAt) || 0;
    if (timeB !== timeA) return timeB - timeA;
    const nameCmp = String(a.name || "").localeCompare(String(b.name || ""));
    if (nameCmp !== 0) return nameCmp;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });
};

export interface Product {
  id?: string;
  name: string;
  price: number;
  costPrice?: number;
  costBatches?: CostBatch[];
  stock: number;
  category?: "fresh" | "frozen" | "cold drinks" | "cold-drink" | string;
  unitMode?: ProductUnitMode;
  packSize?: number;
  trackBatches?: boolean;
  stockBatches?: StockBatch[];
  image?: any;
  createdAt: number;
  soldCount?: number;
  updatedAt?: number;
}

interface ProductsContextType {
  products: Product[];
  loading: boolean;
  isCloudSynced: boolean;
  addProductOptimistic: (prod: Product) => void;
  updateProductOptimistic: (id: string, updates: Partial<Product>) => void;
  removeProductOptimistic: (id: string, name?: string) => void;
  clearProductsOptimistic: () => void;
  restoreProductsOptimistic: (restoredProducts: Product[], replaceExisting?: boolean) => void;
  syncCatalogSalesCountsFromBills: (salesByProductId: Record<string, number>, salesByProductName?: Record<string, number>) => void;
}

const ProductsContext = createContext<ProductsContextType>({
  products: [],
  loading: true,
  isCloudSynced: false,
  addProductOptimistic: () => {},
  updateProductOptimistic: () => {},
  removeProductOptimistic: () => {},
  clearProductsOptimistic: () => {},
  restoreProductsOptimistic: () => {},
  syncCatalogSalesCountsFromBills: () => {},
});

const persistLocalProductsFallback = (items: Product[]) => {
  try {
    // Strip heavy base64/Bytes payloads before JSON.stringify so localStorage stays <20KB and never blocks the main thread;
    // full product images are persisted asynchronously in SQLite / IndexedDB.
    const light = items.map(({ image, ...rest }) => ({
      ...rest,
      image: typeof image === "string" && image.length < 2048 ? image : undefined,
    }));
    localStorage.setItem("local_products_fallback", JSON.stringify(light));
  } catch {}
};

export function ProductsProvider({ children }: { children: React.ReactNode }) {
  // Initialize immediately from localStorage cache so catalog never flashes empty
  const [products, setProducts] = useState<Product[]>(() => {
    try {
      const cached = localStorage.getItem("local_products_fallback");
      if (cached) {
        const parsed = JSON.parse(cached) as Product[];
        const clean = normalizeAndDedupeProducts(parsed);
        preloadProductImages(clean);
        return clean;
      }
    } catch (e) {
      console.warn("Failed reading initial local_products_fallback", e);
    }
    return [];
  });

  const [loading, setLoading] = useState(true);
  const [isCloudSynced, setIsCloudSynced] = useState(false);
  const { user } = useAuth();
  const userRef = useRef(user);
  userRef.current = user;
  const lastSeenStocks = useRef<Record<string, number>>((() => {
    try {
      const saved = localStorage.getItem("last_seen_stocks_v1");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === "object") return parsed;
      }
      const fallback = localStorage.getItem("local_products_fallback");
      if (fallback) {
        const arr = JSON.parse(fallback);
        if (Array.isArray(arr)) {
          const map: Record<string, number> = {};
          arr.forEach((p: any) => {
            if (p && p.id !== undefined) map[String(p.id)] = Number(p.stock) || 0;
          });
          return map;
        }
      }
    } catch {}
    return {};
  })());
  const hasReceivedFirestoreSnapshot = useRef(false);

  // 1. Initial hydration from SQLite persistent database cache (restores full base64 images stripped from localStorage)
  useEffect(() => {
    const mountTime = Date.now();
    sqliteGetProducts()
      .then((cachedProds) => {
        if (hasReceivedFirestoreSnapshot.current) return;
        const purgedAt = Number(localStorage.getItem("products_purged_at") || "0");
        if (purgedAt >= mountTime) return;

        if (cachedProds && cachedProds.length > 0) {
          const clean = normalizeAndDedupeProducts(cachedProds);
          if (clean.length === 0) return;
          preloadProductImages(clean);
          setProducts((prev) => {
            if (hasReceivedFirestoreSnapshot.current) return prev;
            if (prev.length === 0) return clean;
            // Merge full images from SQLite into any lightweight localStorage fallback items
            const sqliteById = new Map<string, Product>();
            const sqliteByName = new Map<string, Product>();
            clean.forEach((sp) => {
              if (sp.id) sqliteById.set(sp.id, sp);
              if (sp.name) sqliteByName.set(sp.name.toLowerCase().trim(), sp);
            });
            const hydrated = prev.map((item) => {
              if (item.image) return item;
              const match =
                (item.id ? sqliteById.get(item.id) : undefined) ||
                (item.name ? sqliteByName.get(item.name.toLowerCase().trim()) : undefined);
              return match?.image ? { ...item, image: match.image } : item;
            });
            return normalizeAndDedupeProducts([...hydrated, ...clean]);
          });
          setLoading(false);
        }
      })
      .catch((e) => {
        console.warn("Error hydrating from SQLite cache:", e);
      });
  }, []);

  const syncCatalogSalesCountsFromBills = React.useCallback(
    (salesByProductId: Record<string, number>, salesByProductName: Record<string, number> = {}) => {
      setProducts((prev) => {
        if (!Array.isArray(prev) || prev.length === 0) return prev;
        let anyChanged = false;
        const updated = prev.map((p) => {
          const idCount = p.id ? Number(salesByProductId[p.id]) || 0 : 0;
          const nameKey = String(p.name || "").toLowerCase().trim();
          const nameCount = nameKey ? Number(salesByProductName[nameKey]) || 0 : 0;
          const computedSold = Math.max(Number(p.soldCount) || 0, idCount, nameCount);
          if (computedSold !== (Number(p.soldCount) || 0)) {
            anyChanged = true;
            const nextProd = { ...p, soldCount: computedSold };
            sqliteSaveProduct(nextProd).catch(() => {});
            if (p.id && typeof navigator !== "undefined" && navigator.onLine) {
              setDoc(doc(db, "products", p.id), { soldCount: computedSold }, { merge: true }).catch(() => {});
            }
            return nextProd;
          }
          return p;
        });
        if (!anyChanged) return prev;
        const sorted = sortCatalogProducts(updated);
        persistLocalProductsFallback(sorted);
        return sorted;
      });
    },
    []
  );

  const addProductOptimistic = (newProd: Product) => {
    if (isDummyProduct(newProd)) return;
    unmarkProductsDeletedLocal(
      newProd.id ? [newProd.id] : undefined,
      newProd.name ? [newProd.name] : undefined
    );
    preloadProductImages([newProd]);
    sqliteSaveProduct(newProd).catch(() => {});
    setProducts((prev) => {
      const filtered = prev.filter(
        (p) =>
          !isDummyProduct(p) &&
          p.id !== newProd.id &&
          (p.name || "").toLowerCase().trim() !== (newProd.name || "").toLowerCase().trim()
      );
      const updated = normalizeAndDedupeProducts([newProd, ...filtered]);
      persistLocalProductsFallback(updated);
      return updated;
    });
  };

  const updateProductOptimistic = (id: string, updates: Partial<Product>) => {
    if (getDeletedProductIds().has(String(id))) return;
    if (updates.name && getDeletedProductNames().has(String(updates.name).toLowerCase().trim())) {
      unmarkProductsDeletedLocal([id], [updates.name]);
    }
    if (updates.image) preloadProductImages([{ image: updates.image }]);
    setProducts((prev) => {
      const updated = normalizeAndDedupeProducts(
        prev
          .filter((p) => !isDummyProduct(p))
          .map((p) => {
            if (p.id === id) {
              const merged = { ...p, ...updates, id };
              sqliteSaveProduct(merged).catch(() => {});
              return merged;
            }
            return p;
          })
      );
      persistLocalProductsFallback(updated);
      return updated;
    });
  };

  const removeProductOptimistic = (id: string, explicitName?: string) => {
    const targetObj = products.find((p) => p.id === id);
    const resolvedName = explicitName || targetObj?.name || "";
    const lowerName = resolvedName.toLowerCase().trim();

    // Also find any duplicate entries with the same name so they are removed together
    const matchingIds = new Set<string>([String(id)]);
    products.forEach((p) => {
      if (p.id && lowerName && (p.name || "").toLowerCase().trim() === lowerName) {
        matchingIds.add(String(p.id));
      }
    });

    matchingIds.forEach((delId) => {
      markProductDeletedLocal(delId, resolvedName);
      sqliteDeleteProduct(delId).catch(() => {});
    });

    setProducts((prev) => {
      const updated = prev.filter(
        (p) =>
          !isDummyProduct(p) &&
          (!p.id || !matchingIds.has(String(p.id))) &&
          (!lowerName || (p.name || "").toLowerCase().trim() !== lowerName)
      );
      persistLocalProductsFallback(updated);
      if (updated.length === 0) {
        sqliteClearProducts().catch(() => {});
        purgeStockAlertsForDeletedProducts(undefined, undefined, true).catch(() => {});
      } else {
        purgeStockAlertsForDeletedProducts(
          Array.from(matchingIds),
          resolvedName ? [resolvedName] : undefined,
          false
        ).catch(() => {});
      }
      return updated;
    });
  };

  const clearProductsOptimistic = () => {
    try {
      const currentIds = products.map((p) => p.id).filter(Boolean) as string[];
      const currentNames = products
        .map((p) => (p.name || "").toLowerCase().trim())
        .filter(Boolean);
      const idSet = getDeletedProductIds();
      currentIds.forEach((id) => idSet.add(String(id)));
      const trimmedIds = Array.from(idSet).slice(-500);
      cachedDeletedIdsSet = new Set(trimmedIds);
      localStorage.setItem("deleted_product_ids", JSON.stringify(trimmedIds));

      const nameSet = getDeletedProductNames();
      currentNames.forEach((n) => nameSet.add(n));
      const trimmedNames = Array.from(nameSet).slice(-500);
      cachedDeletedNamesSet = new Set(trimmedNames);
      localStorage.setItem(
        "deleted_product_names",
        JSON.stringify(trimmedNames)
      );

      localStorage.setItem("products_purged_at", String(Date.now()));
      localStorage.setItem("local_products_fallback", "[]");
    } catch {}
    sqliteClearProducts().catch(() => {});
    purgeStockAlertsForDeletedProducts(undefined, undefined, true).catch(() => {});
    setProducts([]);
  };

  const restoreProductsOptimistic = (
    restoredProducts: Product[],
    replaceExisting: boolean = false
  ) => {
    if (!Array.isArray(restoredProducts)) return;
    if (!replaceExisting && restoredProducts.length === 0) return;
    unmarkProductsDeletedLocal();

    if (replaceExisting) {
      const nextBuyPrices: Record<string, number> = {};
      const nextCostBatches: Record<string, CostBatch[]> = {};
      const nextStocks: Record<string, number> = {};
      restoredProducts.forEach((p) => {
        const idStr = p.id ? String(p.id).trim() : "";
        const nameLower = String(p.name || "").toLowerCase().trim();
        if (p.costPrice !== undefined && !isNaN(Number(p.costPrice)) && Number(p.costPrice) >= 0) {
          if (idStr) nextBuyPrices[`id:${idStr}`] = Number(p.costPrice);
          if (nameLower) nextBuyPrices[`name:${nameLower}`] = Number(p.costPrice);
        }
        if (Array.isArray(p.costBatches) && p.costBatches.length > 0) {
          if (idStr) nextCostBatches[`id:${idStr}`] = p.costBatches;
          if (nameLower) nextCostBatches[`name:${nameLower}`] = p.costBatches;
        }
        if (idStr) {
          nextStocks[idStr] = Math.max(0, Number(p.stock) || 0);
        }
      });
      cachedBuyPricesMap = nextBuyPrices;
      cachedCostBatchesMap = nextCostBatches;
      lastSeenStocks.current = nextStocks;
      try {
        localStorage.setItem("local_product_buy_prices", JSON.stringify(nextBuyPrices));
        localStorage.setItem("local_product_cost_batches", JSON.stringify(nextCostBatches));
        localStorage.setItem("last_seen_stocks_v1", JSON.stringify(nextStocks));
      } catch {}
    }

    setProducts((prev) => {
      const source = replaceExisting ? restoredProducts : [...restoredProducts, ...prev];
      const merged = sortCatalogProducts(normalizeAndDedupeProducts(source));
      preloadProductImages(merged);
      persistLocalProductsFallback(merged);
      sqliteSaveProducts(merged).catch(() => {});
      return merged;
    });
  };

  useEffect(() => {
    const handleOfflineStockAdjust = (e: Event) => {
      const custom = e as CustomEvent<
        Array<{
          productId: string;
          stockDelta?: number;
          soldDelta?: number;
          exactStock?: number;
          exactSoldCount?: number;
          exactCostBatches?: CostBatch[];
          exactStockBatches?: StockBatch[];
        }>
      >;
      const adjustments = custom.detail;
      if (!Array.isArray(adjustments) || adjustments.length === 0) return;

      const deletedIds = getDeletedProductIds();
      const adjMap = new Map(
        adjustments
          .filter((a) => a && a.productId && !deletedIds.has(String(a.productId)))
          .map((a) => [a.productId, a])
      );
      if (adjMap.size === 0) return;

      setProducts((prev) => {
        const updated = prev.map((p) => {
          if (!p.id || !adjMap.has(p.id)) return p;
          const adj = adjMap.get(p.id)!;
          const nextStock =
            adj.exactStock !== undefined
              ? Math.max(0, Number(adj.exactStock) || 0)
              : Math.max(0, (Number(p.stock) || 0) + (Number(adj.stockDelta) || 0));
          const nextSold =
            adj.exactSoldCount !== undefined
              ? Math.max(0, Number(adj.exactSoldCount) || 0)
              : Math.max(0, (Number(p.soldCount) || 0) + (Number(adj.soldDelta) || 0));

          let nextBatches: CostBatch[] | undefined = p.costBatches;
          if (Array.isArray(adj.exactCostBatches)) {
            nextBatches = adj.exactCostBatches;
          } else if (Array.isArray(p.costBatches) && p.costBatches.length > 0 && Number(adj.stockDelta) < 0) {
            let toConsume = Math.abs(Number(adj.stockDelta));
            const remainingBatches: CostBatch[] = [];
            for (const b of p.costBatches) {
              const rem = Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0));
              if (rem <= 0) continue;
              if (toConsume > 0) {
                const take = Math.min(rem, toConsume);
                toConsume -= take;
                const left = rem - take;
                if (left > 0) {
                  remainingBatches.push({ ...b, remainingQty: left });
                }
              } else {
                remainingBatches.push({ ...b, remainingQty: rem });
              }
            }
            nextBatches = remainingBatches;
          }

          if (Array.isArray(nextBatches)) {
            saveLocalCostBatchesEntry(p.id, p.name, nextBatches);
          }

          let nextStockBatches: StockBatch[] | undefined = p.stockBatches;
          if (Array.isArray(adj.exactStockBatches)) {
            nextStockBatches = normalizeStockBatches(
              adj.exactStockBatches,
              nextStock
            );
          } else if (
            Array.isArray(p.stockBatches) &&
            p.stockBatches.length > 0 &&
            Number(adj.stockDelta) < 0
          ) {
            nextStockBatches = consumeStockBatchesForSale(
              { ...p, stock: Math.max(0, Number(p.stock) || 0) },
              Math.abs(Number(adj.stockDelta))
            ).updatedStockBatches;
          } else if (
            Array.isArray(p.stockBatches) &&
            p.stockBatches.length > 0 &&
            adj.exactStock !== undefined &&
            nextStock < Math.max(0, Number(p.stock) || 0)
          ) {
            const diff = Math.max(0, Number(p.stock) || 0) - nextStock;
            nextStockBatches = consumeStockBatchesForSale(
              { ...p, stock: Math.max(0, Number(p.stock) || 0) },
              diff
            ).updatedStockBatches;
          }

          const merged: Product = {
            ...p,
            stock: nextStock,
            soldCount: nextSold,
            ...(nextBatches !== undefined ? { costBatches: nextBatches } : {}),
            ...(nextStockBatches !== undefined ? { stockBatches: nextStockBatches } : {}),
          };
          sqliteSaveProduct(merged).catch(() => {});
          return merged;
        });
        persistLocalProductsFallback(updated);
        return updated;
      });
    };

    window.addEventListener("offlineStockAdjust", handleOfflineStockAdjust);
    return () => window.removeEventListener("offlineStockAdjust", handleOfflineStockAdjust);
  }, []);

  useEffect(() => {
    let isMounted = true;
    let unsubscribeSnapshot: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const startSubscription = () => {
      if (!isMounted) return;
      const collRef = collection(db, "products");

      unsubscribeSnapshot = onSnapshot(
        collRef,
        (snapshot) => {
          if (!isMounted) return;
          hasReceivedFirestoreSnapshot.current = true;
          setIsCloudSynced(true);
          const deletedIds = getDeletedProductIds();
          const deletedNames = getDeletedProductNames();
          const namesToUnmark: string[] = [];
          const data: Product[] = [];
          const seenLiveByName = new Map<string, { id: string; updatedAt: number }>();

          snapshot.forEach((docSnap) => {
            const p = { ...docSnap.data(), id: docSnap.id } as Product;
            const lowerName = String(p.name || "").toLowerCase().trim();
            if (isDummyProduct(p) || deletedIds.has(docSnap.id)) {
              // Actively purge dummy or explicitly ID-deleted product docs from database and SQLite
              deleteDoc(doc(db, "products", docSnap.id)).catch(() => {});
              sqliteDeleteProduct(docSnap.id).catch(() => {});
            } else {
              // If a product with a new ID exists on the server with a name that was previously deleted locally,
              // unmark the name so a newly created product from another device is never wiped out.
              if (lowerName && deletedNames.has(lowerName)) {
                if (!snapshot.metadata.fromCache) {
                  deletedNames.delete(lowerName);
                  namesToUnmark.push(lowerName);
                } else {
                  return;
                }
              }

              // If duplicate docs with the exact same name exist in Firestore, keep the most recently updated one and purge the ghost duplicate
              if (lowerName && seenLiveByName.has(lowerName)) {
                const prevSeen = seenLiveByName.get(lowerName)!;
                const currTime = Number(p.updatedAt || p.createdAt || 0);
                if (currTime > prevSeen.updatedAt) {
                  deleteDoc(doc(db, "products", prevSeen.id)).catch(() => {});
                  sqliteDeleteProduct(prevSeen.id).catch(() => {});
                  const idx = data.findIndex((item) => item.id === prevSeen.id);
                  if (idx !== -1) data.splice(idx, 1);
                  seenLiveByName.set(lowerName, { id: docSnap.id, updatedAt: currTime });
                  data.push(p);
                } else {
                  deleteDoc(doc(db, "products", docSnap.id)).catch(() => {});
                  sqliteDeleteProduct(docSnap.id).catch(() => {});
                }
              } else {
                if (lowerName) {
                  seenLiveByName.set(lowerName, {
                    id: docSnap.id,
                    updatedAt: Number(p.updatedAt || p.createdAt || 0),
                  });
                }
                data.push(p);
              }
            }
          });

          if (namesToUnmark.length > 0) {
            unmarkProductsDeletedLocal(undefined, namesToUnmark);
          }

          // Normalize and deduplicate products first so we evaluate clean canonical stock per product
          const cleanData = normalizeAndDedupeProducts(data);

          // If any product in Firestore had multiple batches added on the same day, persist the coalesced single batch
          if (!snapshot.metadata.fromCache) {
            const rawById = new Map<string, Product>();
            for (const rawP of data) {
              if (rawP?.id) rawById.set(rawP.id, rawP);
            }
            for (const cleanP of cleanData) {
              if (!cleanP?.id || !Array.isArray(cleanP.stockBatches)) continue;
              const rawP = rawById.get(cleanP.id);
              const rawPositive = Array.isArray(rawP?.stockBatches)
                ? rawP!.stockBatches!.filter((b: any) => b && Number(b.remainingQty ?? b.quantity ?? 0) > 0)
                : [];
              if (rawPositive.length > cleanP.stockBatches.length && cleanP.stockBatches.length > 0) {
                setDoc(
                  doc(db, "products", cleanP.id),
                  { stockBatches: cleanP.stockBatches, trackBatches: true },
                  { merge: true }
                ).catch(() => {});
              }
            }
          }

          // Sort in memory using the canonical deterministic comparator
          const sortedCleanData = sortCatalogProducts(cleanData);

          preloadProductImages(sortedCleanData);
          setProducts(sortedCleanData);
          persistLocalProductsFallback(sortedCleanData);

          // Update local stock cache snapshot & cancel obsolete native tray notifications when products restock or run out
          const nextStockMap: Record<string, number> = { ...lastSeenStocks.current };
          for (const prod of cleanData) {
            if (!prod?.id) continue;
            const prevSeen = lastSeenStocks.current[prod.id];
            const nextStockVal = Math.max(0, Number(prod.stock) || 0);
            nextStockMap[prod.id] = nextStockVal;
            const isFrz = isFrozenCategory(prod.category);
            const lowThresh = isFrz ? 50 : 10;
            if (prevSeen !== undefined && prevSeen > 0 && nextStockVal <= 0) {
              cancelNativeNotificationsForProduct(prod.id, "expiry");
            } else if (prevSeen !== undefined && prevSeen <= lowThresh && nextStockVal > lowThresh) {
              cancelNativeNotificationsForProduct(prod.id, "stock");
            }
          }
          lastSeenStocks.current = nextStockMap;
          try {
            localStorage.setItem("last_seen_stocks_v1", JSON.stringify(nextStockMap));
          } catch {}

          // Persist to local SQLite database cache (also clears SQLite if sortedCleanData is empty)
          sqliteSaveProducts(sortedCleanData).catch((e) => {
            console.warn("Failed saving products to SQLite cache:", e);
          });
          scheduleStoreSnapshotSyncToEdge({ products: sortedCleanData });

          // If the authoritative catalog is empty, ensure stock_alerts_feed is wiped clean so deleted products never alert
          if (sortedCleanData.length === 0) {
            purgeStockAlertsForDeletedProducts(undefined, undefined, true).catch(() => {});
          } else {
            // Prune any stale alerts in stock_alerts_feed belonging to products no longer in sortedCleanData
            const validIds = new Set(sortedCleanData.map((p) => String(p.id || "")).filter(Boolean));
            const feedRef = doc(db, "settings", "stock_alerts_feed");
            getDoc(feedRef)
              .then((snap) => {
                if (!snap.exists()) return;
                const fData = snap.data();
                const latest: any[] = Array.isArray(fData?.latestAlerts) ? fData.latestAlerts : [];
                const items: any[] = Array.isArray(fData?.items) ? fData.items : [];
                const nextLatest = latest.filter((it) => it && validIds.has(String(it.productId || "")));
                const nextItems = items.filter((it) => it && validIds.has(String(it.productId || "")));
                if (nextLatest.length !== latest.length || nextItems.length !== items.length) {
                  setDoc(
                    feedRef,
                    { latestAlerts: nextLatest, items: nextItems, updatedAt: Date.now() },
                    { merge: true }
                  ).catch(() => {});
                }
              })
              .catch(() => {});
          }

          setLoading(false);
        },
        (error) => {
          console.warn("Firestore products fetch failed. Loading SQLite cache...", error);
          if (!hasReceivedFirestoreSnapshot.current) {
            sqliteGetProducts()
              .then((cached) => {
                if (!isMounted) return;
                if (cached && cached.length > 0) {
                  const clean = normalizeAndDedupeProducts(cached);
                  preloadProductImages(clean);
                  setProducts(clean);
                }
              })
              .catch((e) => {
                console.warn("Failed reading SQLite on error", e);
              })
              .finally(() => {
                if (isMounted) setLoading(false);
              });
          } else if (isMounted) {
            setLoading(false);
          }
          if (isMounted) {
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
              if (unsubscribeSnapshot) {
                unsubscribeSnapshot();
                unsubscribeSnapshot = null;
              }
              startSubscription();
            }, 2000);
          }
        }
      );
    };

    startSubscription();

    return () => {
      isMounted = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (unsubscribeSnapshot) unsubscribeSnapshot();
    };
  }, [user?.uid]);

  // Daily morning stock reminders are now generated and delivered once per business day
  // by the Cloudflare Server Cron ("30 3 * * *" -> 9:00 AM IST) via BuzzNotificationHub.

  return (
    <ProductsContext.Provider
      value={{
        products,
        loading,
        isCloudSynced,
        addProductOptimistic,
        updateProductOptimistic,
        removeProductOptimistic,
        clearProductsOptimistic,
        restoreProductsOptimistic,
        syncCatalogSalesCountsFromBills,
      }}
    >
      {children}
    </ProductsContext.Provider>
  );
}

export function useGlobalProducts(searchQuery: string = "") {
  const context = useContext(ProductsContext);

  const filtered = useMemo(() => {
    if (!searchQuery) return context.products;
    const lower = searchQuery.toLowerCase().trim();
    return context.products.filter((p) =>
      (p.name || "").toLowerCase().includes(lower)
    );
  }, [context.products, searchQuery]);

  return {
    ...context,
    allProducts: context.products,
    products: filtered,
  };
}
