export type ProductUnitMode = 'piece' | 'packet';

export const DEFAULT_FROZEN_EXPIRY_DAYS = 10;
export const EXPIRY_WARNING_DAYS = 2;

export interface StockBatch {
  id: string;
  lotNumber: string;
  addedAt: number;
  expiresAt?: number;
  initialQty: number;
  remainingQty: number;
  packetCount?: number;
  packSize?: number;
  note?: string;
}

export interface BatchUsageSlice {
  batchId?: string;
  lotNumber: string;
  qty: number;
  addedAt: number;
  expiresAt?: number;
}

export interface StockBatchProductLike {
  id?: string;
  name?: string;
  stock?: number;
  category?: string;
  unitMode?: ProductUnitMode | string;
  packSize?: number;
  trackBatches?: boolean;
  stockBatches?: StockBatch[];
}

export function normalizeUnitMode(mode?: string, packSize?: number): ProductUnitMode {
  if (mode === 'packet') return 'packet';
  if (Number(packSize) > 1 && mode !== 'piece') return 'packet';
  return 'piece';
}

export function normalizePackSize(unitMode?: string, rawPackSize?: number): number {
  const cleanMode = normalizeUnitMode(unitMode, rawPackSize);
  if (cleanMode !== 'packet') return 1;
  const parsed = Math.floor(Number(rawPackSize) || 0);
  return Math.min(1000, Math.max(2, parsed >= 2 ? parsed : 10));
}

export function toDateInputValue(ts: number = Date.now()): string {
  const d = new Date(Number(ts) > 0 ? Number(ts) : Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function fromDateInputValue(dateStr: string, fallbackNow: number = Date.now()): number {
  const clean = String(dateStr || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!match) return fallbackNow;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const todayStr = toDateInputValue(fallbackNow);
  if (clean === todayStr) {
    return fallbackNow;
  }
  const d = new Date(year, month, day, 12, 0, 0, 0);
  const ms = d.getTime();
  return Number.isFinite(ms) ? ms : fallbackNow;
}

export function computeDefaultExpiryAt(
  addedAt: number = Date.now(),
  days: number = DEFAULT_FROZEN_EXPIRY_DAYS
): number {
  const base = Number(addedAt) > 0 ? Number(addedAt) : Date.now();
  const d = new Date(base);
  d.setDate(d.getDate() + Math.max(1, Math.floor(days)));
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function getExpiryStatus(
  expiresAt?: number,
  now: number = Date.now()
): {
  hasExpiry: boolean;
  isExpired: boolean;
  isExpiringSoon: boolean;
  daysLeft: number;
  label: string;
  compactLabel: string;
  shortDate: string;
  tone: 'emerald' | 'amber' | 'red' | 'slate';
} {
  const exp = Number(expiresAt) || 0;
  if (exp <= 0) {
    return {
      hasExpiry: false,
      isExpired: false,
      isExpiringSoon: false,
      daysLeft: 999,
      label: '',
      compactLabel: '',
      shortDate: '',
      tone: 'slate',
    };
  }

  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const startExp = new Date(exp);
  startExp.setHours(0, 0, 0, 0);
  const daysLeft = Math.round((startExp.getTime() - startToday.getTime()) / 86400000);
  const expDateObj = new Date(exp);
  const sameYear = expDateObj.getFullYear() === new Date(now).getFullYear();
  const shortDate = expDateObj.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: '2-digit' }),
  });

  if (daysLeft < 0) {
    const overdue = Math.abs(daysLeft);
    return {
      hasExpiry: true,
      isExpired: true,
      isExpiringSoon: true,
      daysLeft,
      label: overdue === 1 ? 'Expired yesterday' : `Expired ${overdue}d ago`,
      compactLabel: `Exp -${overdue}d`,
      shortDate,
      tone: 'red',
    };
  }
  if (daysLeft === 0) {
    return {
      hasExpiry: true,
      isExpired: false,
      isExpiringSoon: true,
      daysLeft: 0,
      label: 'Expires today',
      compactLabel: 'Exp today',
      shortDate,
      tone: 'red',
    };
  }
  if (daysLeft === 1) {
    return {
      hasExpiry: true,
      isExpired: false,
      isExpiringSoon: true,
      daysLeft: 1,
      label: 'Expires tomorrow',
      compactLabel: 'Exp 1d',
      shortDate,
      tone: 'amber',
    };
  }
  if (daysLeft <= EXPIRY_WARNING_DAYS) {
    return {
      hasExpiry: true,
      isExpired: false,
      isExpiringSoon: true,
      daysLeft,
      label: `Expires in ${daysLeft} days`,
      compactLabel: `Exp ${daysLeft}d`,
      shortDate,
      tone: 'amber',
    };
  }
  return {
    hasExpiry: true,
    isExpired: false,
    isExpiringSoon: false,
    daysLeft,
    label: `${daysLeft}d shelf life`,
    compactLabel: `${daysLeft}d`,
    shortDate,
    tone: 'emerald',
  };
}

export function formatBatchDateShort(ts: number): string {
  const safeTs = Number(ts) > 0 ? Number(ts) : Date.now();
  const todayStr = toDateInputValue(Date.now());
  const yesterdayStr = toDateInputValue(Date.now() - 86400000);
  const targetStr = toDateInputValue(safeTs);
  if (targetStr === todayStr) return 'Today';
  if (targetStr === yesterdayStr) return 'Yesterday';
  const d = new Date(safeTs);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: '2-digit' }),
  });
}

export function formatBatchAgeLabel(ts: number, now: number = Date.now()): string {
  const safeTs = Number(ts) > 0 ? Number(ts) : now;
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const startAdded = new Date(safeTs);
  startAdded.setHours(0, 0, 0, 0);
  const days = Math.max(0, Math.round((startToday.getTime() - startAdded.getTime()) / 86400000));
  if (days === 0) return 'Added today';
  if (days === 1) return '1 day ago';
  return `${days} days ago`;
}

export function generateDefaultLotNumber(
  productName?: string,
  addedAt: number = Date.now(),
  existingBatches: StockBatch[] = []
): string {
  const alpha = String(productName || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 3);
  const prefix = alpha.length >= 2 ? alpha : 'LOT';
  const d = new Date(Number(addedAt) > 0 ? Number(addedAt) : Date.now());
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dateCode = `${dd}${mm}`;
  const base = `${prefix}-${dateCode}`;

  const used = new Set(
    (Array.isArray(existingBatches) ? existingBatches : [])
      .map((b) => String(b?.lotNumber || '').trim().toUpperCase())
      .filter(Boolean)
  );
  for (let seq = 1; seq <= 99; seq++) {
    const candidate = `${base}-${String(seq).padStart(2, '0')}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  return `${base}-${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
}

export function formatStockWithUnits(
  stock: number,
  unitMode?: string,
  packSize?: number
): {
  isPacket: boolean;
  packSize: number;
  totalPieces: number;
  packets: number;
  loosePieces: number;
  primary: string;
  secondary?: string;
  compactPos: string;
} {
  const totalPieces = Math.max(0, Math.floor(Number(stock) || 0));
  const cleanMode = normalizeUnitMode(unitMode, packSize);
  const cleanPack = normalizePackSize(cleanMode, packSize);

  if (cleanMode !== 'packet' || cleanPack <= 1) {
    return {
      isPacket: false,
      packSize: 1,
      totalPieces,
      packets: 0,
      loosePieces: totalPieces,
      primary: `${totalPieces} pcs`,
      compactPos: `${totalPieces} left`,
    };
  }

  const packets = Math.floor(totalPieces / cleanPack);
  const loosePieces = totalPieces % cleanPack;

  if (totalPieces === 0) {
    return {
      isPacket: true,
      packSize: cleanPack,
      totalPieces: 0,
      packets: 0,
      loosePieces: 0,
      primary: '0 pkt',
      secondary: `0 pcs (1 pkt = ${cleanPack})`,
      compactPos: 'Sold out',
    };
  }

  if (packets > 0 && loosePieces === 0) {
    return {
      isPacket: true,
      packSize: cleanPack,
      totalPieces,
      packets,
      loosePieces: 0,
      primary: `${packets} pkt`,
      secondary: `${totalPieces} pcs total`,
      compactPos: `${packets} pkt (${totalPieces})`,
    };
  }

  if (packets > 0 && loosePieces > 0) {
    return {
      isPacket: true,
      packSize: cleanPack,
      totalPieces,
      packets,
      loosePieces,
      primary: `${packets} pkt + ${loosePieces} pcs`,
      secondary: `${totalPieces} pcs total`,
      compactPos: `${packets}p+${loosePieces} left`,
    };
  }

  return {
    isPacket: true,
    packSize: cleanPack,
    totalPieces,
    packets: 0,
    loosePieces,
    primary: `${loosePieces} pcs`,
    secondary: `< 1 pkt (${cleanPack} pcs/pkt)`,
    compactPos: `${loosePieces} pcs left`,
  };
}

export function normalizeStockBatches(
  rawBatches: any,
  maxStockCap?: number
): StockBatch[] {
  if (!Array.isArray(rawBatches) || rawBatches.length === 0) return [];
  const cleanList: StockBatch[] = [];
  for (let i = 0; i < rawBatches.length; i++) {
    const b = rawBatches[i];
    if (!b || typeof b !== 'object') continue;
    const rem = Math.max(0, Math.floor(Number(b.remainingQty ?? b.quantity ?? 0)));
    if (rem <= 0) continue;
    const init = Math.max(rem, Math.floor(Number(b.initialQty ?? b.quantity ?? rem)));
    const addedAt = Number(b.addedAt || b.effectiveDate || b.createdAt) || Date.now();
    const expiresAtRaw = Number(b.expiresAt || 0);
    const lotNumber = String(b.lotNumber || '').trim() || generateDefaultLotNumber(undefined, addedAt, cleanList);
    const packSize = b.packSize !== undefined && Number(b.packSize) > 1 ? Math.floor(Number(b.packSize)) : undefined;
    const packetCount =
      b.packetCount !== undefined && Number(b.packetCount) > 0
        ? Math.round(Number(b.packetCount) * 100) / 100
        : packSize
        ? Math.round((init / packSize) * 100) / 100
        : undefined;
    cleanList.push({
      id: String(b.id || `sbatch_${addedAt}_${i}`),
      lotNumber,
      addedAt,
      ...(expiresAtRaw > 0 ? { expiresAt: expiresAtRaw } : {}),
      initialQty: init,
      remainingQty: rem,
      ...(packetCount !== undefined ? { packetCount } : {}),
      ...(packSize !== undefined ? { packSize } : {}),
      ...(b.note ? { note: String(b.note).trim() } : {}),
    });
  }

  // FIFO order: earliest expiry first if set, otherwise oldest addedAt first
  cleanList.sort((a, b) => a.addedAt - b.addedAt);

  if (maxStockCap !== undefined && !isNaN(Number(maxStockCap))) {
    let cap = Math.max(0, Math.floor(Number(maxStockCap)));
    const clamped: StockBatch[] = [];
    for (const batch of cleanList) {
      if (cap <= 0) break;
      const take = Math.min(batch.remainingQty, cap);
      cap -= take;
      clamped.push({
        ...batch,
        remainingQty: take,
      });
    }
    return clamped;
  }

  return cleanList;
}

export function createStockBatch(input: {
  lotNumber?: string;
  addedAt?: number;
  expiresAt?: number;
  isFrozen?: boolean;
  qtyPieces: number;
  packetCount?: number;
  packSize?: number;
  productName?: string;
  existingBatches?: StockBatch[];
  note?: string;
}): StockBatch {
  const addedAt = Number(input.addedAt) > 0 ? Number(input.addedAt) : Date.now();
  const qty = Math.max(1, Math.floor(Number(input.qtyPieces) || 1));
  const lotNumber =
    String(input.lotNumber || '').trim() ||
    generateDefaultLotNumber(input.productName, addedAt, input.existingBatches);
  const expiresAt =
    Number(input.expiresAt) > 0
      ? Number(input.expiresAt)
      : input.isFrozen
      ? computeDefaultExpiryAt(addedAt, DEFAULT_FROZEN_EXPIRY_DAYS)
      : undefined;
  const cleanPackSize =
    input.packSize !== undefined && Number(input.packSize) > 1
      ? Math.floor(Number(input.packSize))
      : undefined;
  const cleanPacketCount =
    input.packetCount !== undefined && Number(input.packetCount) > 0
      ? Math.round(Number(input.packetCount) * 100) / 100
      : undefined;

  return {
    id: `lot_${addedAt}_${Math.random().toString(36).slice(2, 7)}`,
    lotNumber,
    addedAt,
    ...(expiresAt !== undefined && expiresAt > 0 ? { expiresAt } : {}),
    initialQty: qty,
    remainingQty: qty,
    ...(cleanPacketCount !== undefined ? { packetCount: cleanPacketCount } : {}),
    ...(cleanPackSize !== undefined ? { packSize: cleanPackSize } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
  };
}

export function appendStockBatch(
  existingBatches: StockBatch[] | undefined,
  newBatch: StockBatch
): StockBatch[] {
  const normalized = normalizeStockBatches(existingBatches || []);
  normalized.push(newBatch);
  normalized.sort((a, b) => a.addedAt - b.addedAt);
  return normalized;
}

export function previewStockBatchesForSale(
  product: StockBatchProductLike | null | undefined,
  saleQty: number
): BatchUsageSlice[] {
  const qty = Math.max(1, Math.floor(Number(saleQty) || 1));
  if (!product) return [];
  const stockCap =
    product.stock !== undefined && !isNaN(Number(product.stock))
      ? Math.max(0, Math.floor(Number(product.stock)))
      : undefined;
  const batches = normalizeStockBatches(product.stockBatches, stockCap);
  if (batches.length === 0) return [];

  let remainingToSell = qty;
  const slices: BatchUsageSlice[] = [];
  for (const b of batches) {
    if (remainingToSell <= 0) break;
    const take = Math.min(b.remainingQty, remainingToSell);
    if (take > 0) {
      slices.push({
        batchId: b.id,
        lotNumber: b.lotNumber,
        qty: take,
        addedAt: b.addedAt,
        ...(b.expiresAt ? { expiresAt: b.expiresAt } : {}),
      });
      remainingToSell -= take;
    }
  }
  return slices;
}

export function consumeStockBatchesForSale(
  product: StockBatchProductLike | null | undefined,
  saleQty: number
): { updatedStockBatches: StockBatch[]; batchesUsed: BatchUsageSlice[] } {
  const qty = Math.max(1, Math.floor(Number(saleQty) || 1));
  if (!product) {
    return { updatedStockBatches: [], batchesUsed: [] };
  }
  const stockCap =
    product.stock !== undefined && !isNaN(Number(product.stock))
      ? Math.max(0, Math.floor(Number(product.stock)))
      : undefined;
  const batches = normalizeStockBatches(product.stockBatches, stockCap);
  if (batches.length === 0) {
    return { updatedStockBatches: [], batchesUsed: [] };
  }

  let remainingToSell = qty;
  const updatedStockBatches: StockBatch[] = [];
  const batchesUsed: BatchUsageSlice[] = [];

  for (const b of batches) {
    const rem = Math.max(0, Math.floor(Number(b.remainingQty) || 0));
    if (rem <= 0) continue;
    if (remainingToSell > 0) {
      const take = Math.min(rem, remainingToSell);
      batchesUsed.push({
        batchId: b.id,
        lotNumber: b.lotNumber,
        qty: take,
        addedAt: b.addedAt,
        ...(b.expiresAt ? { expiresAt: b.expiresAt } : {}),
      });
      remainingToSell -= take;
      const left = rem - take;
      if (left > 0) {
        updatedStockBatches.push({
          ...b,
          remainingQty: left,
        });
      }
    } else {
      updatedStockBatches.push({ ...b });
    }
  }

  return { updatedStockBatches, batchesUsed };
}

export function restoreStockBatchesFromSale(
  product: StockBatchProductLike | null | undefined,
  restoredQty: number,
  batchesUsed?: BatchUsageSlice[]
): StockBatch[] {
  const qty = Math.max(0, Math.floor(Number(restoredQty) || 0));
  const current = normalizeStockBatches(product?.stockBatches);
  const trackEnabled = Boolean(product?.trackBatches || current.length > 0);
  if (qty <= 0 || !trackEnabled) {
    return current;
  }

  const next = current.map((b) => ({ ...b }));
  const isFrozen = String(product?.category || '').toLowerCase().trim() === 'frozen';

  if (Array.isArray(batchesUsed) && batchesUsed.length > 0) {
    let remainingToRestore = qty;
    for (const slice of batchesUsed) {
      if (remainingToRestore <= 0) break;
      const restorePart = Math.min(remainingToRestore, Math.max(1, Math.floor(Number(slice.qty) || 0)));
      const existing = next.find(
        (b) =>
          (slice.batchId && b.id === slice.batchId) ||
          (slice.lotNumber && b.lotNumber === slice.lotNumber)
      );
      if (existing) {
        existing.remainingQty += restorePart;
        existing.initialQty = Math.max(existing.initialQty, existing.remainingQty);
      } else {
        const addedAt = Number(slice.addedAt) || Date.now();
        const expiresAt =
          Number(slice.expiresAt) > 0
            ? Number(slice.expiresAt)
            : isFrozen
            ? computeDefaultExpiryAt(addedAt, DEFAULT_FROZEN_EXPIRY_DAYS)
            : undefined;
        next.push({
          id: slice.batchId || `lot_restored_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          lotNumber: slice.lotNumber || generateDefaultLotNumber(product?.name, addedAt, next),
          addedAt,
          ...(expiresAt ? { expiresAt } : {}),
          initialQty: restorePart,
          remainingQty: restorePart,
          note: 'Restored from deleted bill',
        });
      }
      remainingToRestore -= restorePart;
    }
    const hasPriorExpiry = next.some((b) => Number(b.expiresAt || 0) > 0);
    if (remainingToRestore > 0) {
      if (next.length > 0) {
        next[0].remainingQty += remainingToRestore;
        next[0].initialQty = Math.max(next[0].initialQty, next[0].remainingQty);
      } else {
        next.push(
          createStockBatch({
            productName: product?.name,
            qtyPieces: remainingToRestore,
            isFrozen: isFrozen || hasPriorExpiry,
            packSize: product?.unitMode === 'packet' ? product.packSize : undefined,
          })
        );
      }
    }
  } else if (next.length > 0) {
    next[0].remainingQty += qty;
    next[0].initialQty = Math.max(next[0].initialQty, next[0].remainingQty);
  } else {
    next.push(
      createStockBatch({
        productName: product?.name,
        qtyPieces: qty,
        isFrozen,
        packSize: product?.unitMode === 'packet' ? product.packSize : undefined,
      })
    );
  }

  next.sort((a, b) => a.addedAt - b.addedAt);
  return next;
}

export function reconcileStockBatchesOnManualEdit(
  product: StockBatchProductLike,
  prevStock: number,
  nextStock: number
): StockBatch[] {
  const prev = Math.max(0, Math.floor(Number(prevStock) || 0));
  const next = Math.max(0, Math.floor(Number(nextStock) || 0));
  const currentBatches = normalizeStockBatches(product.stockBatches, prev);
  if (!product.trackBatches && currentBatches.length === 0) {
    return currentBatches;
  }

  if (next === 0) return [];
  if (next < prev) {
    return consumeStockBatchesForSale({ ...product, stock: prev, stockBatches: currentBatches }, prev - next)
      .updatedStockBatches;
  }
  if (next > prev) {
    const delta = next - prev;
    const isFrozen = String(product.category || '').toLowerCase().trim() === 'frozen';
    const hasPriorExpiry = currentBatches.some((b) => Number(b.expiresAt || 0) > 0);
    const packSize = product.unitMode === 'packet' ? normalizePackSize('packet', product.packSize) : undefined;
    const newBatch = createStockBatch({
      productName: product.name,
      qtyPieces: delta,
      isFrozen: isFrozen || hasPriorExpiry,
      packSize,
      packetCount: packSize && packSize > 1 ? Math.round((delta / packSize) * 100) / 100 : undefined,
      existingBatches: currentBatches,
      addedAt: Date.now(),
    });
    return appendStockBatch(currentBatches, newBatch);
  }
  return currentBatches;
}
