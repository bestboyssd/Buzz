import { auth } from './firebase';
import {
  getDeviceId,
  buildCanonicalStockKey,
  showLocalNotification,
  buildNotificationSlotKey,
  cancelNativeNotificationsForProduct,
} from './utils';
import { publishCloudflareEvents } from './cloudflareEvents';

export type StockAlertSeverity = 'out_of_stock' | 'critical_low' | 'low_stock';

export const FROZEN_LOW_STOCK_THRESHOLD = 50;
export const DEFAULT_LOW_STOCK_THRESHOLD = 10;

export function isFrozenProductCategory(category?: string | null): boolean {
  return String(category || '').trim().toLowerCase() === 'frozen';
}

export function getLowStockAlertThreshold(category?: string | null): number {
  return isFrozenProductCategory(category)
    ? FROZEN_LOW_STOCK_THRESHOLD
    : DEFAULT_LOW_STOCK_THRESHOLD;
}

export interface StockTransitionInput {
  productId: string;
  productName: string;
  prevStock: number;
  nextStock: number;
  category?: string;
}

export interface StockAlertFeedEntry {
  id: string;
  productId: string;
  productName: string;
  type: StockAlertSeverity;
  stock: number;
  prevStock: number;
  timestamp: number;
  sourceUid?: string;
  sourceDeviceId?: string;
}

const RECENT_LOCAL_TRANSITIONS = new Map<string, number>();
const LOCAL_TRANSITION_TTL_MS = 30 * 1000;

/**
 * Determines whether a stock level drop crosses a threshold that warrants an instant alert.
 * Frozen items trigger `low_stock` when dropping to <= 50 (from > 50); non-frozen items trigger at <= 10 (from > 10).
 */
export function classifyStockTransition(
  prevStock: number,
  nextStock: number,
  category?: string | null
): StockAlertSeverity | null {
  const prev = Math.max(0, Number(prevStock) || 0);
  const next = Math.max(0, Number(nextStock) || 0);
  if (next >= prev) return null;
  if (next === 0 && prev > 0) return 'out_of_stock';
  if (next > 0 && next <= 3 && prev > 3) return 'critical_low';
  const lowThreshold = getLowStockAlertThreshold(category);
  if (next > 3 && next <= lowThreshold && prev > lowThreshold) return 'low_stock';
  return null;
}

/**
 * Checks whether a stock alert event was already published very recently
 * so rapid retries don't spam duplicate publish requests.
 */
export function wasStockTransitionRecentlyHandled(
  productId: string,
  type: StockAlertSeverity,
  stock: number
): boolean {
  const key = `${productId}:${type}:${stock}`;
  const last = RECENT_LOCAL_TRANSITIONS.get(key) || 0;
  return Date.now() - last < LOCAL_TRANSITION_TTL_MS;
}

export function markStockTransitionHandled(
  productId: string,
  type: StockAlertSeverity,
  stock: number
): void {
  const key = `${productId}:${type}:${stock}`;
  const now = Date.now();
  RECENT_LOCAL_TRANSITIONS.set(key, now);
  if (RECENT_LOCAL_TRANSITIONS.size > 150) {
    for (const [k, ts] of RECENT_LOCAL_TRANSITIONS.entries()) {
      if (now - ts > LOCAL_TRANSITION_TTL_MS) {
        RECENT_LOCAL_TRANSITIONS.delete(k);
      }
    }
  }
}

export function formatStockAlertNotification(entry: {
  productName: string;
  type: StockAlertSeverity;
  stock: number;
}): { title: string; body: string } {
  if (entry.type === 'out_of_stock') {
    return {
      title: '🚫 Out of Stock Alert',
      body: `"${entry.productName}" just ran out of stock (0 left)!`,
    };
  }
  if (entry.type === 'critical_low') {
    return {
      title: '⚠️ Critical Low Stock',
      body: `"${entry.productName}" has only ${entry.stock} unit${entry.stock === 1 ? '' : 's'} left!`,
    };
  }
  return {
    title: '📉 Low Stock Alert',
    body: `"${entry.productName}" is running low (${entry.stock} left).`,
  };
}

/**
 * Determines whether a stock alert should trigger a notification on this device.
 * Prevents fresh installs and newly signed-in users from receiving historical alerts.
 */
export function shouldNotifyFeedStockAlert(params: {
  eventTimestamp: number;
  baselineTimestamp: number;
  isFirstSnapshot: boolean;
  hasPriorNotifiedHistory: boolean;
  fromSelf: boolean;
  alreadyHandledNative: boolean;
  recentlyHandledLocal: boolean;
}): boolean {
  if (params.fromSelf || params.alreadyHandledNative || params.recentlyHandledLocal) {
    return false;
  }
  if (params.isFirstSnapshot || !params.hasPriorNotifiedHistory) {
    return false;
  }
  if ((Number(params.eventTimestamp) || 0) <= (Number(params.baselineTimestamp) || 0)) {
    return false;
  }
  return true;
}

/**
 * Determines whether the daily out-of-stock / low-stock reminder should be silently
 * seeded instead of firing a notification on fresh install or first login.
 */
export function shouldSuppressInitialInstallStockReminder(params: {
  hasDeviceBaselineSeeded: boolean;
  hasUserBaselineSeeded: boolean;
  isBrandNewAccount?: boolean;
}): boolean {
  if (params.isBrandNewAccount) return true;
  if (!params.hasDeviceBaselineSeeded || !params.hasUserBaselineSeeded) return true;
  return false;
}

/**
 * Publishes threshold stock drops ONLY to the authoritative Cloudflare Server Notification Hub.
 * Zero local notification firing & zero redundant Firestore feed writes: the server deduplicates
 * by canonicalKey and pushes ONCE instantly to every connected device.
 */
export async function publishStockTransitionAlerts(
  transitions: StockTransitionInput[]
): Promise<void> {
  if (!Array.isArray(transitions) || transitions.length === 0) return;

  const now = Date.now();
  const currentUid = auth.currentUser?.uid || '';
  const deviceId = getDeviceId();
  const entriesByProduct = new Map<string, StockAlertFeedEntry>();

  for (const t of transitions) {
    if (!t?.productId) continue;
    const prevStock = Math.max(0, Number(t.prevStock) || 0);
    const nextStock = Math.max(0, Number(t.nextStock) || 0);
    if (nextStock <= 0) {
      cancelNativeNotificationsForProduct(String(t.productId), 'expiry');
    }
    const type = classifyStockTransition(prevStock, nextStock, t.category);
    if (!type) continue;

    if (wasStockTransitionRecentlyHandled(t.productId, type, nextStock)) {
      continue;
    }
    markStockTransitionHandled(t.productId, type, nextStock);

    const productName = String(t.productName || 'Product').trim() || 'Product';
    const eventId = `stock_${type}_${t.productId}_${nextStock}_${now}`;
    entriesByProduct.set(String(t.productId), {
      id: eventId,
      productId: String(t.productId),
      productName,
      type,
      stock: nextStock,
      prevStock,
      timestamp: now,
      sourceUid: currentUid,
      sourceDeviceId: deviceId,
    });
  }

  const entries = Array.from(entriesByProduct.values());
  if (entries.length === 0) return;

  const published = await publishCloudflareEvents(
    entries.map((entry) => {
      const { title, body } = formatStockAlertNotification(entry);
      return {
        id: entry.id,
        kind: 'stock' as const,
        severity: entry.type,
        title,
        body,
        canonicalKey: buildCanonicalStockKey(entry.type, entry.productId, entry.stock),
        targetAudience: 'all' as const,
        excludeOriginator: false,
        sourceUid: entry.sourceUid || currentUid,
        sourceDeviceId: entry.sourceDeviceId || deviceId,
        productId: entry.productId,
        productName: entry.productName,
        stock: entry.stock,
        timestamp: entry.timestamp,
      };
    })
  );

  // If offline or edge hub temporarily unreachable, still notify locally using evolving product slot
  if (!published) {
    for (const entry of entries) {
      const { title, body } = formatStockAlertNotification(entry);
      const canonicalKey = buildCanonicalStockKey(entry.type, entry.productId, entry.stock);
      showLocalNotification(title, body, '/pwa-192x192.png', canonicalKey, {
        slotKey: buildNotificationSlotKey({
          kind: 'stock',
          productId: entry.productId,
          canonicalKey,
        }),
      }).catch(() => {});
    }
  }
}
