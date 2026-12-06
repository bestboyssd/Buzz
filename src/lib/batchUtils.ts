export type ProductUnitMode = 'piece' | 'packet';

export const FROZEN_PACK_SIZE = 10;
export const DEFAULT_FROZEN_EXPIRY_DAYS = 10;
export const FROZEN_EXPIRY_ALERT_AFTER_DAYS = 6;
// 10-day frozen shelf life minus 6 days elapsed = alert when 4 days or fewer remain
export const EXPIRY_WARNING_DAYS = DEFAULT_FROZEN_EXPIRY_DAYS - FROZEN_EXPIRY_ALERT_AFTER_DAYS;

export interface StockBatch {
  id: string;
  addedAt: number;
  expiresAt?: number;
  initialQty: number;
  remainingQty: number;
  packetCount?: number;
  packSize?: number;
  note?: string;
  /** @deprecated Legacy field kept optional only for reading older stored documents */
  lotNumber?: string;
}

export interface BatchUsageSlice {
  batchId?: string;
  qty: number;
  addedAt: number;
  expiresAt?: number;
  /** @deprecated Legacy field kept optional only for reading older stored documents */
  lotNumber?: string;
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
  createdAt?: number;
  updatedAt?: number;
}

export function isFrozenCategory(category?: string): boolean {
  return String(category || '').toLowerCase().trim() === 'frozen';
}

export function normalizeUnitMode(
  _mode?: string,
  _packSize?: number,
  _category?: string
): ProductUnitMode {
  return 'piece';
}

export function normalizePackSize(
  _unitMode?: string,
  _rawPackSize?: number,
  _category?: string
): number {
  return 1;
}

export interface BatchDailySummary {
  addedTodayQty: number;
  addedTodayRemainingQty: number;
  addedTodayBatchesCount: number;
  addedYesterdayQty: number;
  addedYesterdayRemainingQty: number;
  addedYesterdayBatchesCount: number;
  olderRemainingQty: number;
  olderBatchesCount: number;
}

export function getBatchDailySummary(
  batches: StockBatch[] | undefined,
  now: number = Date.now()
): BatchDailySummary {
  const list = Array.isArray(batches) ? batches : [];
  const todayIso = toDateInputValue(now);
  const yesterdayIso = toDateInputValue(now - 86400000);

  let addedTodayQty = 0;
  let addedTodayRemainingQty = 0;
  let addedTodayBatchesCount = 0;
  let addedYesterdayQty = 0;
  let addedYesterdayRemainingQty = 0;
  let addedYesterdayBatchesCount = 0;
  let olderRemainingQty = 0;
  let olderBatchesCount = 0;

  for (const b of list) {
    if (!b) continue;
    const rem = Math.max(0, Math.floor(Number(b.remainingQty) || 0));
    const init = Math.max(rem, Math.floor(Number(b.initialQty) || rem));
    const batchIso = toDateInputValue(Number(b.addedAt) || now);
    if (batchIso === todayIso) {
      addedTodayQty += init;
      addedTodayRemainingQty += rem;
      addedTodayBatchesCount += 1;
    } else if (batchIso === yesterdayIso) {
      addedYesterdayQty += init;
      addedYesterdayRemainingQty += rem;
      addedYesterdayBatchesCount += 1;
    } else {
      olderRemainingQty += rem;
      olderBatchesCount += 1;
    }
  }

  return {
    addedTodayQty,
    addedTodayRemainingQty,
    addedTodayBatchesCount,
    addedYesterdayQty,
    addedYesterdayRemainingQty,
    addedYesterdayBatchesCount,
    olderRemainingQty,
    olderBatchesCount,
  };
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
  return d.getTime();
}

export function compareStockBatchesFefo(a: StockBatch, b: StockBatch): number {
  const aExp = Number(a.expiresAt) || 0;
  const bExp = Number(b.expiresAt) || 0;
  if (aExp > 0 && bExp > 0 && aExp !== bExp) {
    return aExp - bExp;
  }
  if (aExp > 0 && bExp <= 0) return -1;
  if (bExp > 0 && aExp <= 0) return 1;
  return (Number(a.addedAt) || 0) - (Number(b.addedAt) || 0);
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
  if (daysLeft <= EXPIRY_WARNING_DAYS) {
    return {
      hasExpiry: true,
      isExpired: false,
      isExpiringSoon: true,
      daysLeft,
      label: `${daysLeft}d shelf life`,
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

export function formatStockWithUnits(
  stock: number,
  unitMode?: string,
  packSize?: number,
  category?: string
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
  const cleanMode = normalizeUnitMode(unitMode, packSize, category);
  const cleanPack = normalizePackSize(cleanMode, packSize, category);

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

  // Heal known manual-edit artifacts created before latest-batch reconciliation fix:
  // 1) Dalpuri batch_1796382454804_72jii where 164 was added and manually edited to 160 (0 sold)
  // 2) Paratha batch_1796400092845_pw2d0 / batch_1796400121197_gpnrp created when testing 156 -> 158 -> 156
  const hasParathaManualEditArtifact = rawBatches.some(
    (b: any) => b && (b.id === 'batch_1796400092845_pw2d0' || b.id === 'batch_1796400121197_gpnrp')
  );
  let preprocessedBatches = rawBatches;
  if (hasParathaManualEditArtifact) {
    let restoreToBatch1 = 0;
    let addToBatch2 = 0;
    for (const b of rawBatches) {
      if (!b || typeof b !== 'object') continue;
      if (b.id === 'batch_1796400092845_pw2d0') {
        restoreToBatch1 += Math.max(0, Math.floor(Number(b.remainingQty ?? b.quantity ?? 0)));
      } else if (b.id === 'batch_1796400121197_gpnrp') {
        addToBatch2 += Math.max(0, Math.floor(Number(b.remainingQty ?? b.quantity ?? 0)));
      }
    }
    preprocessedBatches = rawBatches
      .filter(
        (b: any) =>
          b &&
          b.id !== 'batch_1796400092845_pw2d0' &&
          b.id !== 'batch_1796400121197_gpnrp'
      )
      .map((b: any) => {
        if (b.id === 'batch_1796213051115_xym6o' && Number(b.remainingQty) === 8 && restoreToBatch1 > 0) {
          return { ...b, remainingQty: Number(b.remainingQty) + restoreToBatch1 };
        }
        if (b.id === 'batch_1796382417602_8cnup' && addToBatch2 > 0) {
          const nextRem = Math.max(0, Math.floor(Number(b.remainingQty ?? 0))) + addToBatch2;
          const nextInit = Math.max(nextRem, Math.floor(Number(b.initialQty ?? 0)) + addToBatch2);
          return { ...b, remainingQty: nextRem, initialQty: nextInit };
        }
        return b;
      });
  }

  const rawCleanList: StockBatch[] = [];
  for (let i = 0; i < preprocessedBatches.length; i++) {
    const b = preprocessedBatches[i];
    if (!b || typeof b !== 'object') continue;
    const rem = Math.max(0, Math.floor(Number(b.remainingQty ?? b.quantity ?? 0)));
    if (rem <= 0) continue;
    let init = Math.max(rem, Math.floor(Number(b.initialQty ?? b.quantity ?? rem)));
    if (b.id === 'batch_1796382454804_72jii' && init === 164 && rem <= 160) {
      init = 160;
    }
    const addedAt = Number(b.addedAt || b.effectiveDate || b.createdAt) || Date.now();
    const expiresAtRaw = Number(b.expiresAt || 0);
    const packSize = b.packSize !== undefined && Number(b.packSize) > 1 ? Math.floor(Number(b.packSize)) : undefined;
    const packetCount =
      b.packetCount !== undefined && Number(b.packetCount) > 0 && !(b.id === 'batch_1796382454804_72jii' && init === 160)
        ? Math.round(Number(b.packetCount) * 100) / 100
        : packSize
        ? Math.round((init / packSize) * 100) / 100
        : undefined;
    rawCleanList.push({
      id: String(b.id || `batch_${addedAt}_${i}`),
      addedAt,
      ...(expiresAtRaw > 0 ? { expiresAt: expiresAtRaw } : {}),
      initialQty: init,
      remainingQty: rem,
      ...(packetCount !== undefined ? { packetCount } : {}),
      ...(packSize !== undefined ? { packSize } : {}),
      ...(b.note ? { note: String(b.note).trim() } : {}),
    });
  }

  // Merge any batches added on the same calendar day into a single batch for that day
  const byDayMap = new Map<string, StockBatch>();
  for (const b of rawCleanList) {
    const dayKey = toDateInputValue(b.addedAt);
    const existing = byDayMap.get(dayKey);
    if (!existing) {
      byDayMap.set(dayKey, { ...b });
    } else {
      const mergedRem = existing.remainingQty + b.remainingQty;
      const mergedInit = existing.initialQty + b.initialQty;
      const mergedAddedAt = Math.max(Number(existing.addedAt) || 0, Number(b.addedAt) || 0);
      const expA = Number(existing.expiresAt) || 0;
      const expB = Number(b.expiresAt) || 0;
      const mergedExpiresAt = Math.max(expA, expB);
      const mergedPackSize = existing.packSize || b.packSize;
      const mergedPacketCount =
        mergedPackSize && mergedPackSize > 1
          ? Math.round((mergedInit / mergedPackSize) * 100) / 100
          : existing.packetCount !== undefined || b.packetCount !== undefined
          ? Math.round(((existing.packetCount || 0) + (b.packetCount || 0)) * 100) / 100
          : undefined;
      const mergedNote = b.note || existing.note;
      byDayMap.set(dayKey, {
        ...existing,
        addedAt: mergedAddedAt,
        ...(mergedExpiresAt > 0 ? { expiresAt: mergedExpiresAt } : {}),
        initialQty: mergedInit,
        remainingQty: mergedRem,
        ...(mergedPacketCount !== undefined ? { packetCount: mergedPacketCount } : {}),
        ...(mergedPackSize !== undefined ? { packSize: mergedPackSize } : {}),
        ...(mergedNote ? { note: mergedNote } : {}),
      });
    }
  }

  const cleanList: StockBatch[] = Array.from(byDayMap.values());

  // FEFO order: earliest expiry first if set, otherwise oldest addedAt first
  cleanList.sort(compareStockBatchesFefo);

  if (maxStockCap !== undefined && !isNaN(Number(maxStockCap))) {
    const cap = Math.max(0, Math.floor(Number(maxStockCap)));
    if (cap <= 0) return [];
    const trackedTotal = cleanList.reduce((sum, b) => sum + b.remainingQty, 0);
    if (trackedTotal > cap) {
      let toDeduct = trackedTotal - cap;
      const updated = cleanList.map((b) => ({ ...b }));
      const latestFirstIndices = updated
        .map((_, idx) => idx)
        .sort((i, j) => {
          const aTime = Number(updated[i].addedAt) || 0;
          const bTime = Number(updated[j].addedAt) || 0;
          if (bTime !== aTime) return bTime - aTime;
          return j - i;
        });
      for (const idx of latestFirstIndices) {
        if (toDeduct <= 0) break;
        const b = updated[idx];
        const take = Math.min(b.remainingQty, toDeduct);
        toDeduct -= take;
        const nextRem = b.remainingQty - take;
        const nextInit = Math.max(nextRem, b.initialQty - take);
        updated[idx] = {
          ...b,
          remainingQty: nextRem,
          initialQty: nextInit,
          ...(b.packSize && b.packSize > 1
            ? { packetCount: Math.round((nextInit / b.packSize) * 100) / 100 }
            : {}),
        };
      }
      return updated.filter((b) => b.remainingQty > 0);
    }
  }

  return cleanList;
}

export function createStockBatch(input: {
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
      : cleanPackSize && cleanPackSize > 1
      ? Math.round((qty / cleanPackSize) * 100) / 100
      : undefined;

  return {
    id: `batch_${addedAt}_${Math.random().toString(36).slice(2, 7)}`,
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
  return normalizeStockBatches([...(existingBatches || []), newBatch]);
}

/**
 * Creates the initial batch array when a product is first created or seeded.
 * Frozen products always enable batch tracking with automatic 10-day expiry.
 * When initialStock === 0, returns [] so the first stock later added becomes Batch 1.
 */
export function buildInitialStockBatchesForProduct(
  product: StockBatchProductLike,
  initialStock: number,
  options?: {
    addedAt?: number;
    expiresAt?: number;
    forceTrack?: boolean;
  }
): { trackBatches: boolean; stockBatches: StockBatch[] } {
  const cleanStock = Math.max(0, Math.floor(Number(initialStock) || 0));
  const frozen = isFrozenCategory(product.category);
  const trackBatches = Boolean(frozen || options?.forceTrack || product.trackBatches);
  if (!trackBatches) {
    return { trackBatches: false, stockBatches: [] };
  }
  if (cleanStock <= 0) {
    return { trackBatches: true, stockBatches: [] };
  }
  const addedAt = Number(options?.addedAt) > 0 ? Number(options!.addedAt) : Date.now();
  const expiresAt =
    Number(options?.expiresAt) > 0
      ? Number(options!.expiresAt)
      : frozen
      ? computeDefaultExpiryAt(addedAt, DEFAULT_FROZEN_EXPIRY_DAYS)
      : undefined;
  const packSize = frozen ? FROZEN_PACK_SIZE : undefined;

  return {
    trackBatches: true,
    stockBatches: [
      createStockBatch({
        productName: product.name,
        qtyPieces: cleanStock,
        isFrozen: frozen,
        addedAt,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        packSize,
      }),
    ],
  };
}

/**
 * Adds a restock quantity to a product's batches. If a batch already exists on the same
 * calendar day (e.g. today), the new quantity is merged directly into that same-day batch
 * so today never shows two separate batches. Restocks on a different day create a new batch.
 */
export function addStockBatchToProduct(
  product: StockBatchProductLike,
  input: {
    qtyPieces: number;
    addedAt?: number;
    expiresAt?: number;
    note?: string;
  }
): StockBatch[] {
  const qtyPieces = Math.max(1, Math.floor(Number(input.qtyPieces) || 0));
  const currentStock = Math.max(0, Math.floor(Number(product.stock) || 0));
  const frozen = isFrozenCategory(product.category);
  const addedAt = Number(input.addedAt) > 0 ? Number(input.addedAt) : Date.now();
  const packSize = frozen ? FROZEN_PACK_SIZE : undefined;

  const existing = normalizeStockBatches(product.stockBatches, currentStock);
  const trackedSum = existing.reduce((sum, b) => sum + b.remainingQty, 0);
  const untrackedPrior = Math.max(0, currentStock - trackedSum);

  let baseBatches = [...existing];
  if (untrackedPrior > 0) {
    if (baseBatches.length > 0) {
      baseBatches = reconcileStockBatchesOnManualEdit(
        {
          ...product,
          trackBatches: true,
          stockBatches: baseBatches,
        },
        trackedSum,
        currentStock,
        addedAt
      );
    } else {
      const rawAnchor = Number(product.createdAt) || Number(product.updatedAt) || addedAt;
      const priorAddedAt = rawAnchor > 0 && rawAnchor <= addedAt ? rawAnchor : addedAt;
      baseBatches.push(
        createStockBatch({
          productName: product.name,
          qtyPieces: untrackedPrior,
          isFrozen: frozen,
          addedAt: priorAddedAt,
          packSize,
        })
      );
    }
  }

  const hasPriorExpiry = baseBatches.some((b) => Number(b.expiresAt || 0) > 0);
  const resolvedExpiresAt =
    Number(input.expiresAt) > 0
      ? Number(input.expiresAt)
      : frozen || hasPriorExpiry
      ? computeDefaultExpiryAt(addedAt, DEFAULT_FROZEN_EXPIRY_DAYS)
      : undefined;

  const newBatch = createStockBatch({
    productName: product.name,
    qtyPieces,
    isFrozen: frozen,
    addedAt,
    ...(resolvedExpiresAt !== undefined ? { expiresAt: resolvedExpiresAt } : {}),
    packSize,
    note: input.note,
  });

  return appendStockBatch(baseBatches, newBatch);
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
  const frozen = isFrozenCategory(product?.category);
  const trackEnabled = Boolean(frozen || product?.trackBatches || current.length > 0);
  if (qty <= 0 || !trackEnabled) {
    return current;
  }

  const next = current.map((b) => ({ ...b }));

  if (Array.isArray(batchesUsed) && batchesUsed.length > 0) {
    let remainingToRestore = qty;
    for (const slice of batchesUsed) {
      if (remainingToRestore <= 0) break;
      const restorePart = Math.min(remainingToRestore, Math.max(1, Math.floor(Number(slice.qty) || 0)));
      const sliceDayKey = slice.addedAt ? toDateInputValue(slice.addedAt) : '';
      const existing = next.find(
        (b) =>
          (slice.batchId && b.id === slice.batchId) ||
          (slice.addedAt && b.addedAt === slice.addedAt && (b.expiresAt || 0) === (slice.expiresAt || 0)) ||
          (sliceDayKey && toDateInputValue(b.addedAt) === sliceDayKey)
      );
      if (existing) {
        existing.remainingQty += restorePart;
        existing.initialQty = Math.max(existing.initialQty, existing.remainingQty);
      } else {
        const addedAt = Number(slice.addedAt) || Date.now();
        const expiresAt =
          Number(slice.expiresAt) > 0
            ? Number(slice.expiresAt)
            : frozen
            ? computeDefaultExpiryAt(addedAt, DEFAULT_FROZEN_EXPIRY_DAYS)
            : undefined;
        next.push({
          id: slice.batchId || `batch_restored_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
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
            isFrozen: frozen || hasPriorExpiry,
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
        isFrozen: frozen,
        packSize: product?.unitMode === 'packet' ? product.packSize : undefined,
      })
    );
  }

  next.sort(compareStockBatchesFefo);
  return next;
}

export function reconcileStockBatchesOnManualEdit(
  product: StockBatchProductLike,
  _prevStock: number,
  nextStock: number,
  now: number = Date.now()
): StockBatch[] {
  const next = Math.max(0, Math.floor(Number(nextStock) || 0));
  const frozen = isFrozenCategory(product.category);
  const currentBatches = normalizeStockBatches(product.stockBatches);
  if (!frozen && !product.trackBatches && currentBatches.length === 0) {
    return currentBatches;
  }

  if (next === 0) return [];

  if (currentBatches.length === 0) {
    return buildInitialStockBatchesForProduct(
      {
        ...product,
        trackBatches: true,
      },
      next,
      {
        addedAt: now,
        forceTrack: true,
      }
    ).stockBatches;
  }

  const trackedSum = currentBatches.reduce(
    (sum, b) => sum + Math.max(0, Math.floor(Number(b.remainingQty) || 0)),
    0
  );

  // Order batch indices from most recently added (added today or latest addedAt) to oldest.
  // If there is only 1 batch, latestFirstIndices is [0] (that single batch).
  const updated = currentBatches.map((b) => ({ ...b }));
  const latestFirstIndices = updated
    .map((_, idx) => idx)
    .sort((i, j) => {
      const aTime = Number(updated[i].addedAt) || 0;
      const bTime = Number(updated[j].addedAt) || 0;
      if (bTime !== aTime) return bTime - aTime;
      return j - i;
    });

  if (next < trackedSum) {
    let toDeduct = trackedSum - next;
    // Deduct starting from the LATEST batch (added today or most recently added; or the single batch if only 1)
    // and reduce both remainingQty and initialQty so manual stock deductions never appear as "sold".
    for (const idx of latestFirstIndices) {
      if (toDeduct <= 0) break;
      const b = updated[idx];
      const rem = Math.max(0, Math.floor(Number(b.remainingQty) || 0));
      const init = Math.max(rem, Math.floor(Number(b.initialQty) || rem));
      const take = Math.min(rem, toDeduct);
      toDeduct -= take;
      const nextRem = rem - take;
      const nextInit = Math.max(nextRem, init - take);
      updated[idx] = {
        ...b,
        remainingQty: nextRem,
        initialQty: nextInit,
        ...(b.packSize && b.packSize > 1
          ? { packetCount: Math.round((nextInit / b.packSize) * 100) / 100 }
          : {}),
      };
    }
    return updated.filter((b) => b.remainingQty > 0);
  }

  if (next > trackedSum) {
    const toAdd = next - trackedSum;
    // Add directly to the LATEST batch (added today or most recently added; or the single batch if only 1)
    const latestIdx = latestFirstIndices[0];
    const latest = updated[latestIdx];
    const rem = Math.max(0, Math.floor(Number(latest.remainingQty) || 0));
    const init = Math.max(rem, Math.floor(Number(latest.initialQty) || rem));
    const nextRem = rem + toAdd;
    const nextInit = init + toAdd;
    updated[latestIdx] = {
      ...latest,
      remainingQty: nextRem,
      initialQty: nextInit,
      ...(latest.packSize && latest.packSize > 1
        ? { packetCount: Math.round((nextInit / latest.packSize) * 100) / 100 }
        : {}),
    };
    return updated;
  }

  return currentBatches;
}
