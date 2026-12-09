import { Capacitor } from "@capacitor/core";
import {
  CapacitorSQLite,
  SQLiteConnection,
  SQLiteDBConnection,
} from "@capacitor-community/sqlite";
import Dexie, { type Table } from "dexie";
import { Product } from "./ProductsContext";
import { Bill } from "./firestoreHooks";

// Web IndexedDB Fallback for browser/preview environments
class WebDatabase extends Dexie {
  products!: Table<Product, string>;
  bills!: Table<Bill, string>;
  ai_chat_history!: Table<{ accountKey: string; messagesJson: string; updatedAt: number }, string>;

  constructor() {
    super("buzz_local_cache");
    this.version(1).stores({
      products: "id, name, price, stock, category, createdAt, soldCount",
      bills: "id, total, date, status",
    });
    this.version(2).stores({
      products: "id, name, price, stock, category, createdAt, soldCount",
      bills: "id, total, date, status",
      ai_chat_history: "accountKey, updatedAt",
    });
  }
}

const webDb = new WebDatabase();

let sqliteConn: SQLiteConnection | null = null;
let dbInstance: SQLiteDBConnection | null = null;
let isInitialized = false;
let initPromise: Promise<void> | null = null;

const DB_NAME = "buzz_local_cache";

/**
 * Initialize SQLite database on Android/iOS native platform,
 * or setup fallback IndexedDB on web/preview.
 * Guarded with a 1200ms timeout so native bridge locks can never stall UI operations.
 */
export async function initSQLiteCache(): Promise<void> {
  if (isInitialized) return;
  if (initPromise) return initPromise;

  const rawInit = (async () => {
    try {
      if (Capacitor.isNativePlatform()) {
        sqliteConn = new SQLiteConnection(CapacitorSQLite);
        const retCC = (await sqliteConn.checkConnectionsConsistency()).result;
        const isConn = (await sqliteConn.isConnection(DB_NAME, false)).result;

        if (retCC && isConn) {
          dbInstance = await sqliteConn.retrieveConnection(DB_NAME, false);
        } else {
          dbInstance = await sqliteConn.createConnection(
            DB_NAME,
            false,
            "no-encryption",
            1,
            false
          );
        }

        await dbInstance.open();

        // Create products and bills tables
        const createSchemaQuery = `
          CREATE TABLE IF NOT EXISTS products (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            price REAL NOT NULL,
            stock INTEGER NOT NULL,
            category TEXT,
            image TEXT,
            createdAt INTEGER,
            soldCount INTEGER,
            metaJson TEXT,
            syncedAt INTEGER
          );
          CREATE TABLE IF NOT EXISTS bills (
            id TEXT PRIMARY KEY,
            items TEXT NOT NULL,
            total REAL NOT NULL,
            date INTEGER NOT NULL,
            status TEXT,
            isUdhar INTEGER DEFAULT 0,
            udharPaidAmount REAL DEFAULT 0,
            udharAmount REAL DEFAULT 0,
            customerName TEXT,
            customerPhone TEXT,
            udhaarNote TEXT,
            linkedOtherCostId TEXT,
            costCategory TEXT,
            syncedAt INTEGER
          );
          CREATE TABLE IF NOT EXISTS ai_chat_history (
            accountKey TEXT PRIMARY KEY,
            messagesJson TEXT NOT NULL,
            updatedAt INTEGER NOT NULL
          );
        `;
        await dbInstance.execute(createSchemaQuery);
        // Safe non-destructive migration for existing Android installs
        const udharCols = [
          "ALTER TABLE products ADD COLUMN metaJson TEXT;",
          "ALTER TABLE bills ADD COLUMN isUdhar INTEGER DEFAULT 0;",
          "ALTER TABLE bills ADD COLUMN udharPaidAmount REAL DEFAULT 0;",
          "ALTER TABLE bills ADD COLUMN udharAmount REAL DEFAULT 0;",
          "ALTER TABLE bills ADD COLUMN customerName TEXT;",
          "ALTER TABLE bills ADD COLUMN customerPhone TEXT;",
          "ALTER TABLE bills ADD COLUMN udhaarNote TEXT;",
          "ALTER TABLE bills ADD COLUMN linkedOtherCostId TEXT;",
          "ALTER TABLE bills ADD COLUMN costCategory TEXT;",
        ];
        for (const alterSql of udharCols) {
          try {
            await dbInstance.execute(alterSql);
          } catch {
            // Column already exists
          }
        }
        console.log("Capacitor SQLite database initialized successfully on native platform");
      } else {
        await webDb.open();
        console.log("Local database cache initialized (Web/IndexedDB mode)");
      }
      isInitialized = true;
    } catch (err) {
      console.warn("SQLite initialization warning (using resilient Web fallback):", err);
      isInitialized = true;
    }
  })();

  initPromise = Promise.race([
    rawInit,
    new Promise<void>((resolve) =>
      setTimeout(() => {
        isInitialized = true;
        resolve();
      }, 1200)
    ),
  ]);

  return initPromise;
}

const savedProductSignatures = new Map<string, string>();

function serializeProductMeta(p: Product): string {
  try {
    const payload: Record<string, any> = {};
    if (p.unitMode) payload.unitMode = p.unitMode;
    if (p.packSize !== undefined && Number(p.packSize) > 1) payload.packSize = Number(p.packSize);
    if (p.trackBatches) payload.trackBatches = true;
    if (Array.isArray(p.stockBatches) && p.stockBatches.length > 0) payload.stockBatches = p.stockBatches;
    if (p.costPrice !== undefined && !isNaN(Number(p.costPrice))) payload.costPrice = Number(p.costPrice);
    if (Array.isArray(p.costBatches) && p.costBatches.length > 0) payload.costBatches = p.costBatches;
    return JSON.stringify(payload);
  } catch {
    return "{}";
  }
}

function hydrateProductRow(row: any): Product {
  if (!row || typeof row !== "object") return row;
  const copy: any = { ...row };
  if (typeof row.metaJson === "string" && row.metaJson.trim()) {
    try {
      const meta = JSON.parse(row.metaJson);
      if (meta && typeof meta === "object") {
        if (meta.unitMode !== undefined) copy.unitMode = meta.unitMode;
        if (meta.packSize !== undefined) copy.packSize = Number(meta.packSize);
        if (meta.trackBatches !== undefined) copy.trackBatches = Boolean(meta.trackBatches);
        if (Array.isArray(meta.stockBatches)) copy.stockBatches = meta.stockBatches;
        if (meta.costPrice !== undefined) copy.costPrice = Number(meta.costPrice);
        if (Array.isArray(meta.costBatches)) copy.costBatches = meta.costBatches;
      }
    } catch {}
  }
  delete copy.metaJson;
  return copy as Product;
}

function computeProductSignature(p: Product): string {
  const imgStr = typeof p.image === "string" ? p.image : "";
  const imgSig = imgStr ? `${imgStr.length}:${imgStr.slice(-32)}` : p.image ? "1" : "0";
  const batchSig = Array.isArray(p.stockBatches)
    ? p.stockBatches.map((b) => `${b.id}:${b.remainingQty}:${b.expiresAt || 0}`).join(",")
    : "";
  const costBatchSig = Array.isArray(p.costBatches)
    ? p.costBatches.map((b) => `${b.id}:${b.remainingQty}:${b.costPrice}`).join(",")
    : "";
  const costSig = p.costPrice !== undefined && !isNaN(Number(p.costPrice)) ? Number(p.costPrice) : "";
  return `${p.id}|${p.name || ""}|${Number(p.price) || 0}|${costSig}|${costBatchSig}|${Number(p.stock) || 0}|${p.category || ""}|${Number(p.soldCount) || 0}|${p.unitMode || "piece"}|${Number(p.packSize) || 1}|${p.trackBatches ? 1 : 0}|${batchSig}|${Number(p.updatedAt || p.createdAt) || 0}|${imgSig}`;
}

/**
 * Clear all products from local SQLite / IndexedDB cache
 */
export async function sqliteClearProducts(): Promise<void> {
  savedProductSignatures.clear();
  try {
    localStorage.setItem("local_products_fallback", "[]");
  } catch (_) {}

  await initSQLiteCache();
  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      await dbInstance.execute(`DELETE FROM products;`);
    } else {
      await webDb.products.clear();
    }
  } catch (err) {
    console.warn("Failed clearing products from SQLite cache:", err);
  }
}

/**
 * Cache all products locally in SQLite database (mirroring exact active catalog).
 * Uses incremental diffing so unchanged products and their base64 images are not
 * repeatedly serialized across the Capacitor bridge on every snapshot or screen wake.
 */
export async function sqliteSaveProducts(products: Product[]): Promise<void> {
  const safeProducts = Array.isArray(products) ? products.filter((p) => Boolean(p && p.id)) : [];

  await initSQLiteCache();

  try {
    if (safeProducts.length === 0) {
      savedProductSignatures.clear();
      if (Capacitor.isNativePlatform() && dbInstance) {
        await dbInstance.execute(`DELETE FROM products;`);
      } else {
        await webDb.products.clear();
      }
      return;
    }

    const wasColdCache = savedProductSignatures.size === 0;
    const activeIds = new Set<string>();
    const changedProducts: Product[] = [];

    for (const p of safeProducts) {
      if (!p.id) continue;
      activeIds.add(p.id);
      const sig = computeProductSignature(p);
      if (savedProductSignatures.get(p.id) !== sig) {
        changedProducts.push(p);
        savedProductSignatures.set(p.id, sig);
      }
    }

    const removedIdsSet = new Set<string>();
    for (const oldId of Array.from(savedProductSignatures.keys())) {
      if (!activeIds.has(oldId)) {
        removedIdsSet.add(oldId);
        savedProductSignatures.delete(oldId);
      }
    }

    // On cold start, also prune rows persisted from an earlier session that were deleted while app was closed
    if (wasColdCache) {
      try {
        if (Capacitor.isNativePlatform() && dbInstance) {
          const existingRes = await dbInstance.query(`SELECT id FROM products;`);
          for (const row of existingRes.values || []) {
            const rowId = String(row?.id || "");
            if (rowId && !activeIds.has(rowId)) {
              removedIdsSet.add(rowId);
            }
          }
        } else {
          const existingKeys = await webDb.products.toCollection().primaryKeys();
          for (const k of existingKeys) {
            const keyStr = String(k || "");
            if (keyStr && !activeIds.has(keyStr)) {
              removedIdsSet.add(keyStr);
            }
          }
        }
      } catch {}
    }

    const removedIds = Array.from(removedIdsSet);

    if (changedProducts.length === 0 && removedIds.length === 0) {
      return;
    }

    if (Capacitor.isNativePlatform() && dbInstance) {
      const set: Array<{ statement: string; values: any[] }> = [];

      for (const delId of removedIds) {
        set.push({
          statement: `DELETE FROM products WHERE id = ?;`,
          values: [delId],
        });
      }

      for (const p of changedProducts) {
        if (!p.id) continue;
        const img = typeof p.image === "string" ? p.image : "";
        set.push({
          statement: `INSERT OR REPLACE INTO products (id, name, price, stock, category, image, createdAt, soldCount, metaJson, syncedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          values: [
            p.id,
            p.name || "",
            Number(p.price) || 0,
            Number(p.stock) || 0,
            p.category || "fresh",
            img,
            Number(p.createdAt) || Date.now(),
            Number(p.soldCount) || 0,
            serializeProductMeta(p),
            Date.now(),
          ],
        });
      }

      if (set.length > 0) {
        await dbInstance.executeSet(set);
      }
    } else {
      if (removedIds.length > 0) {
        await webDb.products.bulkDelete(removedIds);
      }
      if (changedProducts.length > 0) {
        await webDb.products.bulkPut(changedProducts);
      }
    }
  } catch (err) {
    console.warn("Failed saving products to SQLite cache:", err);
  }
}

/**
 * Save or update a single product in local SQLite
 */
export async function sqliteSaveProduct(product: Product): Promise<void> {
  await initSQLiteCache();
  if (!product.id) return;

  try {
    let mergedProduct: Product = product;
    try {
      let existingRow: Product | undefined;
      if (Capacitor.isNativePlatform() && dbInstance) {
        const existingRes = await dbInstance.query(
          `SELECT * FROM products WHERE id = ? LIMIT 1;`,
          [product.id]
        );
        existingRow = existingRes.values?.[0]
          ? hydrateProductRow(existingRes.values[0])
          : undefined;
      } else {
        existingRow = await webDb.products.get(product.id);
      }

      if (!existingRow) {
        const raw = localStorage.getItem("local_products_fallback");
        if (raw) {
          const arr = JSON.parse(raw);
          if (Array.isArray(arr)) {
            existingRow = arr.find((p: any) => p && p.id === product.id);
          }
        }
      }

      if (existingRow) {
        mergedProduct = {
          ...existingRow,
          ...product,
          image: product.image !== undefined ? product.image : existingRow.image,
        };
      }
    } catch {}

    if (Capacitor.isNativePlatform() && dbInstance) {
      const img = typeof mergedProduct.image === "string" ? mergedProduct.image : "";
      const query = `INSERT OR REPLACE INTO products (id, name, price, stock, category, image, createdAt, soldCount, metaJson, syncedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`;
      await dbInstance.run(query, [
        mergedProduct.id,
        mergedProduct.name || "",
        Number(mergedProduct.price) || 0,
        Number(mergedProduct.stock) || 0,
        mergedProduct.category || "fresh",
        img,
        Number(mergedProduct.createdAt) || Date.now(),
        Number(mergedProduct.soldCount) || 0,
        serializeProductMeta(mergedProduct),
        Date.now(),
      ]);
    } else {
      await webDb.products.put(mergedProduct);
    }
    savedProductSignatures.set(mergedProduct.id, computeProductSignature(mergedProduct));
  } catch (err) {
    console.warn("Failed saving single product to SQLite cache:", err);
  }
}

/**
 * Remove product from local SQLite cache
 */
export async function sqliteDeleteProduct(id: string): Promise<void> {
  await initSQLiteCache();
  if (!id) return;

  try {
    savedProductSignatures.delete(id);
    if (Capacitor.isNativePlatform() && dbInstance) {
      await dbInstance.run(`DELETE FROM products WHERE id = ?;`, [id]);
    } else {
      await webDb.products.delete(id);
    }
  } catch (err) {
    console.warn("Failed deleting product from SQLite cache:", err);
  }
}

/**
 * Retrieve cached products from SQLite
 */
export async function sqliteGetProducts(): Promise<Product[]> {
  await initSQLiteCache();

  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      const res = await dbInstance.query(`SELECT * FROM products ORDER BY soldCount DESC, createdAt DESC;`);
      if (res.values && res.values.length > 0) {
        return res.values.map(hydrateProductRow);
      }
    } else {
      const items = await webDb.products.toArray();
      if (items && items.length > 0) {
        return items;
      }
    }
  } catch (err) {
    console.warn("Failed reading products from SQLite cache:", err);
  }

  // Fallback to localStorage
  try {
    const cached = localStorage.getItem("local_products_fallback");
    if (cached) return JSON.parse(cached);
  } catch (_) {}

  return [];
}

/**
 * Clear all bills from local SQLite / IndexedDB cache
 */
export async function sqliteClearBills(): Promise<void> {
  try {
    localStorage.setItem("local_bills_fallback", "[]");
  } catch (_) {}

  await initSQLiteCache();
  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      await dbInstance.execute(`DELETE FROM bills;`);
    } else {
      await webDb.bills.clear();
    }
  } catch (err) {
    console.warn("Failed clearing bills from SQLite cache:", err);
  }
}

/**
 * Cache all bills locally in SQLite database
 */
export async function sqliteSaveBills(bills: Bill[]): Promise<void> {
  const safeBills = Array.isArray(bills) ? bills.filter((b) => Boolean(b && b.id)) : [];

  try {
    localStorage.setItem("local_bills_fallback", JSON.stringify(safeBills.slice(0, 60)));
  } catch (_) {}

  await initSQLiteCache();

  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      await dbInstance.execute(`DELETE FROM bills;`);
      if (safeBills.length > 0) {
        const set = safeBills.map((b) => ({
          statement: `INSERT OR REPLACE INTO bills (id, items, total, date, status, isUdhar, udharPaidAmount, udharAmount, customerName, customerPhone, udhaarNote, linkedOtherCostId, costCategory, syncedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          values: [
            b.id!,
            JSON.stringify(b.items || []),
            Number(b.total) || 0,
            Number(b.date) || Date.now(),
            b.status || "completed",
            b.isUdhar ? 1 : 0,
            Number(b.udharPaidAmount) || 0,
            Number(b.udharAmount) || 0,
            b.customerName || "",
            b.customerPhone || "",
            b.udhaarNote || "",
            b.linkedOtherCostId || "",
            b.costCategory || "",
            Date.now(),
          ],
        }));

        await dbInstance.executeSet(set);
      }
    } else {
      await webDb.bills.clear();
      if (safeBills.length > 0) {
        await webDb.bills.bulkPut(safeBills);
      }
    }
  } catch (err) {
    console.warn("Failed saving bills to SQLite cache:", err);
  }
}

/**
 * Save single bill in local SQLite
 */
export async function sqliteSaveBill(bill: Bill): Promise<void> {
  await initSQLiteCache();
  if (!bill.id) return;

  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      const query = `INSERT OR REPLACE INTO bills (id, items, total, date, status, isUdhar, udharPaidAmount, udharAmount, customerName, customerPhone, udhaarNote, linkedOtherCostId, costCategory, syncedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`;
      await dbInstance.run(query, [
        bill.id,
        JSON.stringify(bill.items || []),
        Number(bill.total) || 0,
        Number(bill.date) || Date.now(),
        bill.status || "completed",
        bill.isUdhar ? 1 : 0,
        Number(bill.udharPaidAmount) || 0,
        Number(bill.udharAmount) || 0,
        bill.customerName || "",
        bill.customerPhone || "",
        bill.udhaarNote || "",
        bill.linkedOtherCostId || "",
        bill.costCategory || "",
        Date.now(),
      ]);
    } else {
      await webDb.bills.put(bill);
    }
  } catch (err) {
    console.warn("Failed saving single bill to SQLite cache:", err);
  }
}

/**
 * Delete a single bill from local SQLite cache
 */
export async function sqliteDeleteBill(billId: string): Promise<void> {
  await initSQLiteCache();
  if (!billId) return;

  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      const query = `DELETE FROM bills WHERE id = ?;`;
      await dbInstance.run(query, [billId]);
    } else {
      await webDb.bills.delete(billId);
    }
  } catch (err) {
    console.warn("Failed deleting bill from SQLite cache:", err);
  }
}

/**
 * Retrieve cached bills from SQLite
 */
export async function sqliteGetBills(): Promise<Bill[]> {
  await initSQLiteCache();

  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      const res = await dbInstance.query(`SELECT * FROM bills ORDER BY date DESC;`);
      if (res.values && res.values.length > 0) {
        return res.values.map((v: any) => ({
          ...v,
          isUdhar: Boolean(v.isUdhar === 1 || v.isUdhar === true || v.status === "on_udhar"),
          udharPaidAmount: Number(v.udharPaidAmount) > 0 ? Number(v.udharPaidAmount) : undefined,
          udharAmount: Number(v.udharAmount) > 0 ? Number(v.udharAmount) : undefined,
          customerName: v.customerName || undefined,
          customerPhone: v.customerPhone || undefined,
          udhaarNote: v.udhaarNote || undefined,
          linkedOtherCostId: v.linkedOtherCostId || undefined,
          costCategory: v.costCategory || undefined,
          items: typeof v.items === "string" ? JSON.parse(v.items) : v.items,
        })) as Bill[];
      }
    } else {
      const items = await webDb.bills.toArray();
      if (items && items.length > 0) {
        return items;
      }
    }
  } catch (err) {
    console.warn("Failed reading bills from SQLite cache:", err);
  }

  try {
    const cached = localStorage.getItem("local_bills_fallback");
    if (cached) return JSON.parse(cached);
  } catch (_) {}

  return [];
}

/**
 * Save Buzz AI chat history for an account in local SQLite / IndexedDB
 */
export async function sqliteSaveAiChatHistory(
  accountKey: string,
  messagesJson: string,
  updatedAt: number = Date.now()
): Promise<void> {
  if (!accountKey) return;
  try {
    localStorage.setItem(accountKey, messagesJson);
    localStorage.setItem(`${accountKey}_updated_at`, String(updatedAt));
  } catch (_) {}

  await initSQLiteCache();
  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      await dbInstance.run(
        `INSERT OR REPLACE INTO ai_chat_history (accountKey, messagesJson, updatedAt) VALUES (?, ?, ?);`,
        [accountKey, messagesJson, updatedAt]
      );
    } else {
      await webDb.ai_chat_history.put({
        accountKey,
        messagesJson,
        updatedAt,
      });
    }
  } catch (err) {
    console.warn("Failed saving AI chat history to SQLite cache:", err);
  }
}

/**
 * Retrieve Buzz AI chat history for an account from local SQLite / IndexedDB
 */
export async function sqliteGetAiChatHistory(
  accountKey: string
): Promise<{ messagesJson: string; updatedAt: number } | null> {
  if (!accountKey) return null;
  await initSQLiteCache();

  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      const res = await dbInstance.query(
        `SELECT messagesJson, updatedAt FROM ai_chat_history WHERE accountKey = ? LIMIT 1;`,
        [accountKey]
      );
      const row = res.values?.[0];
      if (row && typeof row.messagesJson === "string" && row.messagesJson.trim()) {
        return {
          messagesJson: row.messagesJson,
          updatedAt: Number(row.updatedAt) || 0,
        };
      }
    } else {
      const item = await webDb.ai_chat_history.get(accountKey);
      if (item && typeof item.messagesJson === "string" && item.messagesJson.trim()) {
        return {
          messagesJson: item.messagesJson,
          updatedAt: Number(item.updatedAt) || 0,
        };
      }
    }
  } catch (err) {
    console.warn("Failed reading AI chat history from SQLite cache:", err);
  }

  try {
    const cached = localStorage.getItem(accountKey);
    if (cached && cached.trim()) {
      const ts = Number(localStorage.getItem(`${accountKey}_updated_at`)) || 0;
      return { messagesJson: cached, updatedAt: ts };
    }
  } catch (_) {}

  return null;
}

/**
 * Clear Buzz AI chat history for an account from local SQLite / IndexedDB
 */
export async function sqliteClearAiChatHistory(accountKey: string): Promise<void> {
  if (!accountKey) return;
  try {
    localStorage.removeItem(accountKey);
    localStorage.removeItem(`${accountKey}_updated_at`);
  } catch (_) {}

  await initSQLiteCache();
  try {
    if (Capacitor.isNativePlatform() && dbInstance) {
      await dbInstance.run(`DELETE FROM ai_chat_history WHERE accountKey = ?;`, [accountKey]);
    } else {
      await webDb.ai_chat_history.delete(accountKey);
    }
  } catch (err) {
    console.warn("Failed clearing AI chat history from SQLite cache:", err);
  }
}

