import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';
import { auth } from './firebase';

// TODO(zero-delay-dupe): On Capacitor.isNativePlatform(), keep JS showLocalNotification strictly for
// foreground (`visibilityState === 'visible'`) in-app banners only—do not post background OS tray
// notifications here since BuzzRealtimeSyncService/BuzzNotificationWorker owns native background OS
// alerts (otherwise MainActivity.onPause `resumeTimers()` + native worker race and double-post).
// Also skip Service Worker registration in src/main.tsx on Capacitor native & coordinate hidden Web tabs.

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export const MAX_BILL_AMOUNT = 10000;
export const MAX_PRODUCT_STOCK = 10000;

export function formatPrice(price: number | string | undefined | null): string {
  if (price === undefined || price === null || price === '') {
    return '0';
  }
  const cleaned = typeof price === 'string' ? price.replace(/[^0-9.-]/g, '') : price;
  const num = Number(cleaned);
  if (Number.isNaN(num)) {
    return '0';
  }
  if (!Number.isFinite(num)) {
    return num > 0 ? MAX_BILL_AMOUNT.toString() : '0';
  }
  const safeNum = Math.max(0, num);
  if (Number.isInteger(safeNum)) {
    return safeNum.toString();
  }
  return safeNum.toFixed(2).replace(/\.00$/, '');
}

const recentNotificationsMemory = new Map<string, number>();
const DEDUPE_WINDOW_MS = 4000;
const KEYED_DEDUPE_WINDOW_MS = 180000; // 3 minutes for explicit dedupe tags
let notificationSeqCounter = 0;
let channelInitialized = false;
let notificationQueuePromise: Promise<void> = Promise.resolve();

const HIGH_PRIORITY_CHANNEL_ID = 'buzz_pos_alerts_high_v3';

export function getDeterministicNotificationId(key: string): number {
    if (!key) return 10001;
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
        hash = (Math.imul(hash, 31) + key.charCodeAt(i)) | 0;
    }
    const pos = hash === -2147483648 ? 0 : Math.abs(hash);
    return (pos % 800000000) + 10000;
}

const nativeHandledMemoryCache = new Map<string, number>();
const NATIVE_CANONICAL_STOCK_TTL_MS = 180000;
let lastSyncedContextSignature = '';
let pendingNativeBridgeTasks: Array<() => void> = [];
let nativeBridgeFlushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleNativeBridgeTask(task: () => void): void {
    if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) return;
    pendingNativeBridgeTasks.push(task);
    if (nativeBridgeFlushTimer !== null) return;
    nativeBridgeFlushTimer = setTimeout(() => {
        nativeBridgeFlushTimer = null;
        const batch = pendingNativeBridgeTasks.splice(0, 8);
        for (const fn of batch) {
            try {
                fn();
            } catch {}
        }
        if (pendingNativeBridgeTasks.length > 0) {
            scheduleNativeBridgeTask(() => {});
        }
    }, 120);
}

export function syncNativeNotificationContext(
    userUid: string,
    userEmail: string,
    isAdmin: boolean,
    isRealAdmin: boolean,
    deviceId: string
): void {
    try {
        if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) return;
        const cleanUid = userUid || '';
        const cleanEmail = userEmail || '';
        const cleanAdmin = Boolean(isAdmin);
        const cleanRealAdmin = Boolean(isRealAdmin);
        const cleanDevice = deviceId || '';
        const sig = `${cleanUid}|${cleanEmail}|${cleanAdmin}|${cleanRealAdmin}|${cleanDevice}`;
        if (sig === lastSyncedContextSignature) return;
        lastSyncedContextSignature = sig;

        const nativeExporter = (window as any).AndroidExporter;
        if (nativeExporter && typeof nativeExporter.syncNotificationContext === 'function') {
            nativeExporter.syncNotificationContext(
                cleanUid,
                cleanEmail,
                cleanAdmin,
                cleanRealAdmin,
                cleanDevice
            );
        }
    } catch {}
}

export type NativeAlertKind =
    | 'broadcast'
    | 'security'
    | 'stock'
    | 'conflict'
    | 'digest'
    | 'reminder';

export function getSharedNativeEventCursor(): number {
    try {
        if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) return 0;
        const nativeExporter = (window as any).AndroidExporter;
        if (nativeExporter && typeof nativeExporter.getLastEventCursor === 'function') {
            const val = Number(nativeExporter.getLastEventCursor());
            return Number.isFinite(val) && val > 0 ? val : 0;
        }
    } catch {}
    return 0;
}

export function setSharedNativeEventCursor(cursor: number): void {
    try {
        const safeCursor = Math.floor(Number(cursor) || 0);
        if (safeCursor <= 0) return;
        if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) return;
        const nativeExporter = (window as any).AndroidExporter;
        if (nativeExporter && typeof nativeExporter.setLastEventCursor === 'function') {
            nativeExporter.setLastEventCursor(safeCursor);
        }
    } catch {}
}

export function markNativeAlertHandled(
    kind: NativeAlertKind,
    key: string,
    timestamp: number = Date.now()
): void {
    try {
        const cleanKey = (key || '').trim();
        if (!cleanKey) return;
        const ts = Number(timestamp) || Date.now();
        const memKey = `${kind}::${cleanKey}`;
        const prevTs = nativeHandledMemoryCache.get(memKey) || 0;
        if (prevTs > 0 && ts <= prevTs && !cleanKey.startsWith('stock_canonical_')) {
            return;
        }
        if (cleanKey.startsWith('stock_canonical_') && prevTs > 0 && ts - prevTs < 30000) {
            return;
        }
        if (nativeHandledMemoryCache.size > 600) {
            const oldest = nativeHandledMemoryCache.keys().next().value;
            if (oldest) nativeHandledMemoryCache.delete(oldest);
        }
        nativeHandledMemoryCache.set(memKey, ts);

        if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) return;
        // Write synchronously to Android SharedPreferences so background worker can NEVER double-notify
        const nativeExporter = (window as any).AndroidExporter;
        if (nativeExporter && typeof nativeExporter.markAlertHandled === 'function') {
            nativeExporter.markAlertHandled(kind, cleanKey, ts);
        }
    } catch {}
}

export function wasNativeAlertHandled(
    kind: NativeAlertKind,
    key: string,
    timestamp: number = 0
): boolean {
    try {
        const cleanKey = (key || '').trim();
        if (!cleanKey) return false;
        const memKey = `${kind}::${cleanKey}`;
        const cachedTs = nativeHandledMemoryCache.get(memKey) || 0;
        if (cachedTs > 0) {
            if (cleanKey.startsWith('stock_canonical_')) {
                return Date.now() - cachedTs < NATIVE_CANONICAL_STOCK_TTL_MS;
            }
            if (kind === 'broadcast' && timestamp > 0) {
                return timestamp <= cachedTs;
            }
            return true;
        }
        // Check Android SharedPreferences synchronously so alerts already delivered in background never repeat in foreground
        if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
            const nativeExporter = (window as any).AndroidExporter;
            if (nativeExporter && typeof nativeExporter.wasAlertHandled === 'function') {
                const handledNative = Boolean(
                    nativeExporter.wasAlertHandled(kind, cleanKey, Number(timestamp) || 0)
                );
                if (handledNative) {
                    nativeHandledMemoryCache.set(memKey, Number(timestamp) || Date.now());
                    return true;
                }
            }
        }
        return false;
    } catch {
        return false;
    }
}

export function buildCanonicalStockKey(
    type: string,
    productId: string,
    stock: number
): string {
    return `stock_canonical_${type}_${productId}_${Math.floor(Math.max(0, Number(stock) || 0))}`;
}

function inferNativeMetaFromTag(
    dedupeTag?: string
): { kind: NativeAlertKind; key: string; ts: number } | null {
    if (!dedupeTag) return null;
    if (dedupeTag.startsWith('admin_broadcast_')) {
        const ts = Number(dedupeTag.slice('admin_broadcast_'.length)) || 0;
        return { kind: 'broadcast', key: dedupeTag, ts };
    }
    if (dedupeTag.startsWith('security_alert_')) {
        return { kind: 'security', key: dedupeTag, ts: 0 };
    }
    if (dedupeTag.startsWith('offline_conflict_')) {
        return { kind: 'conflict', key: dedupeTag, ts: 0 };
    }
    if (dedupeTag.startsWith('daily_digest_')) {
        return { kind: 'digest', key: dedupeTag, ts: 0 };
    }
    if (dedupeTag.startsWith('daily_stock_reminder_') || dedupeTag.startsWith('unset_buy_cost_') || dedupeTag.startsWith('buy_cost_set_') || dedupeTag.startsWith('expiry_')) {
        return { kind: 'reminder', key: dedupeTag, ts: 0 };
    }
    if (dedupeTag.startsWith('stock_')) {
        return { kind: 'stock', key: dedupeTag, ts: 0 };
    }
    return null;
}

function inferAndMarkNativeTag(dedupeTag?: string): void {
    const meta = inferNativeMetaFromTag(dedupeTag);
    if (!meta) return;
    markNativeAlertHandled(meta.kind, meta.key, meta.ts || Date.now());
}

export const ensureNotificationChannel = async () => {
    if (channelInitialized) return;
    if (!Capacitor.isNativePlatform()) {
        channelInitialized = true;
        return;
    }
    try {
        await LocalNotifications.createChannel({
            id: HIGH_PRIORITY_CHANNEL_ID,
            name: 'Buzz POS Alerts & Stock Warnings',
            description: 'Low stock, out of stock, security warnings, and admin broadcasts',
            importance: 5, // IMPORTANCE_HIGH (heads-up banner + sound + wake screen)
            visibility: 1, // VISIBILITY_PUBLIC (show on lock screen)
            vibration: true,
            lights: true,
            sound: 'default',
        });
        channelInitialized = true;
    } catch (e) {
        console.debug('Notification channel creation skipped:', e);
    }
};

function getUniqueNotificationId(key: string): number {
    notificationSeqCounter = (notificationSeqCounter + 1) % 10000;
    let hash = 0;
    const saltedKey = `${key}::${Date.now()}::${notificationSeqCounter}`;
    for (let i = 0; i < saltedKey.length; i++) {
        hash = (hash * 31 + saltedKey.charCodeAt(i)) | 0;
    }
    return (Math.abs(hash) % 800000000) + 10000 + notificationSeqCounter;
}

export type InAppNotificationTone =
    | 'danger'
    | 'warning'
    | 'expiry'
    | 'success'
    | 'info'
    | 'default';

export interface InAppNotificationDetail {
    id: string;
    title: string;
    body: string;
    dedupeTag?: string;
    slotKey?: string;
    tone: InAppNotificationTone;
    timestamp: number;
}

export function buildNotificationSlotKey(params: {
    kind?: string;
    productId?: string;
    batchId?: string;
    canonicalKey?: string;
    fallbackKey?: string;
}): string {
    const cleanKind = String(params.kind || 'stock').trim().toLowerCase();
    const pid = String(params.productId || '').trim();
    const bid = String(params.batchId || '').trim();
    if (cleanKind === 'stock' && pid) {
        return `slot_stock_${pid}`;
    }
    if (cleanKind === 'expiry_reminder' && pid && bid) {
        return `slot_expiry_${pid}_${bid}`;
    }
    return String(params.canonicalKey || params.fallbackKey || '').trim();
}

export function cancelNativeNotificationsForProduct(
    productId: string,
    scope: 'stock' | 'expiry' | 'all' = 'all'
): void {
    try {
        const cleanPid = String(productId || '').trim();
        if (!cleanPid || typeof window === 'undefined' || !Capacitor.isNativePlatform()) return;
        const nativeExporter = (window as any).AndroidExporter;
        if (nativeExporter && typeof nativeExporter.cancelProductNotifications === 'function') {
            nativeExporter.cancelProductNotifications(cleanPid, scope);
        }
    } catch {}
}

export interface ShowLocalNotificationOptions {
    suppressInAppBanner?: boolean;
    tone?: InAppNotificationTone;
    force?: boolean;
    allowSystemWhenVisible?: boolean;
    slotKey?: string;
}

export function inferInAppNotificationTone(
    title: string,
    body: string,
    dedupeTag?: string
): InAppNotificationTone {
    const tag = String(dedupeTag || '').toLowerCase();
    const combined = `${title || ''} ${body || ''}`.toLowerCase();

    if (
        tag.startsWith('security_alert_') ||
        tag.startsWith('offline_conflict_') ||
        tag.includes('out_of_stock') ||
        combined.includes('out of stock') ||
        combined.includes('security') ||
        combined.includes('expired') ||
        combined.includes('conflict')
    ) {
        return 'danger';
    }
    if (
        tag.startsWith('expiry_') ||
        combined.includes('expir')
    ) {
        return 'expiry';
    }
    if (
        tag.includes('critical_low') ||
        tag.includes('low_stock') ||
        tag.startsWith('daily_stock_reminder_') ||
        tag.startsWith('unset_buy_cost_') ||
        combined.includes('low stock') ||
        combined.includes('buy cost') ||
        combined.includes('buy price')
    ) {
        return 'warning';
    }
    if (
        tag.startsWith('notif_enabled_') ||
        tag.startsWith('buy_cost_set_') ||
        combined.includes('enabled') ||
        combined.includes('updated') ||
        combined.includes('completed')
    ) {
        return 'success';
    }
    if (
        tag.startsWith('daily_digest_') ||
        tag.startsWith('app_update_') ||
        combined.includes('update') ||
        combined.includes('digest')
    ) {
        return 'info';
    }
    return 'default';
}

export function buildInAppNotificationPayload(
    title: string,
    body: string,
    dedupeTag?: string,
    tone?: InAppNotificationTone,
    now: number = Date.now(),
    slotKey?: string
): InAppNotificationDetail {
    const cleanTitle = String(title || 'Buzz POS Alert').trim() || 'Buzz POS Alert';
    const cleanBody = String(body || '').trim();
    const cleanTag = dedupeTag ? String(dedupeTag).trim() : undefined;
    const cleanSlot = slotKey ? String(slotKey).trim() : undefined;
    return {
        id: cleanTag
            ? `inapp_${cleanTag}_${now}`
            : `inapp_${now}_${Math.random().toString(36).slice(2, 7)}`,
        title: cleanTitle,
        body: cleanBody,
        ...(cleanTag ? { dedupeTag: cleanTag } : {}),
        ...(cleanSlot ? { slotKey: cleanSlot } : {}),
        tone: tone || inferInAppNotificationTone(cleanTitle, cleanBody, cleanTag),
        timestamp: now,
    };
}

export function dispatchInAppNotificationBanner(
    detail: InAppNotificationDetail
): boolean {
    if (typeof window === 'undefined') return false;
    try {
        window.dispatchEvent(
            new CustomEvent<InAppNotificationDetail>('buzzInAppNotification', {
                detail,
            })
        );
        return true;
    } catch {
        return false;
    }
}

export const showLocalNotification = async (
    title: string,
    body: string,
    icon?: string,
    dedupeTag?: string,
    options?: ShowLocalNotificationOptions
) => {
    try {
        const user = auth.currentUser;
        const storageKey = user ? `notifications_${user.uid}` : 'notifications';
        const userPref = localStorage.getItem(storageKey);
        const globalPref = localStorage.getItem('notifications');
        const notificationsEnabled =
            userPref !== null ? userPref !== 'false' : globalPref !== 'false';
        if (!notificationsEnabled && !options?.force) {
            return;
        }

        const isPageVisible =
            typeof document === 'undefined' || document.visibilityState === 'visible';
        // On native Capacitor Android, when the app is backgrounded (!isPageVisible) and allowSystemWhenVisible is not set,
        // BuzzNotificationWorker exclusively owns background OS notifications; do NOT mark handled from hidden WebView JS.
        if (!isPageVisible && Capacitor.isNativePlatform() && !options?.allowSystemWhenVisible) {
            return;
        }

        const key = dedupeTag || `${title.trim()}::${body.trim()}`;
        const dedupeWindowMs = dedupeTag ? KEYED_DEDUPE_WINDOW_MS : DEDUPE_WINDOW_MS;
        const now = Date.now();
        if (!options?.force) {
            const memLast = recentNotificationsMemory.get(key) || 0;
            if (now - memLast < dedupeWindowMs) {
                return;
            }

            const storageDedupeKey = `notif_dedupe_${key.slice(0, 140)}`;
            const storedLast = parseInt(localStorage.getItem(storageDedupeKey) || '0', 10);
            if (now - storedLast < dedupeWindowMs) {
                recentNotificationsMemory.set(key, storedLast);
                return;
            }
        }

        const storageDedupeKey = `notif_dedupe_${key.slice(0, 140)}`;
        recentNotificationsMemory.set(key, now);
        try {
            localStorage.setItem(storageDedupeKey, String(now));
            const staleCutoff = now - Math.max(KEYED_DEDUPE_WINDOW_MS, DEDUPE_WINDOW_MS) * 4;
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith('notif_dedupe_') && k !== storageDedupeKey) {
                    const ts = parseInt(localStorage.getItem(k) || '0', 10);
                    if (!Number.isFinite(ts) || ts < staleCutoff) {
                        localStorage.removeItem(k);
                    }
                }
            }
        } catch {}
        inferAndMarkNativeTag(dedupeTag);

        // Always show a foreground in-app notification banner when the app is visible,
        // and never spam the OS/phone notification shade while the user already has the app open.
        if (!options?.suppressInAppBanner && isPageVisible) {
            dispatchInAppNotificationBanner(
                buildInAppNotificationPayload(
                    title,
                    body,
                    dedupeTag,
                    options?.tone,
                    now,
                    options?.slotKey
                )
            );
        }

        // On native Capacitor Android, BuzzNotificationWorker exclusively owns background OS notifications;
        // JS showLocalNotification handles only foreground in-app banners unless explicitly allowed.
        if ((isPageVisible || Capacitor.isNativePlatform()) && !options?.allowSystemWhenVisible) {
            return;
        }

        const shouldRenotifySlot = Boolean(options?.slotKey && options.slotKey !== key);
        const deliverWebNotification = async (uniqueTag: string) => {
            if (typeof window === 'undefined' || !('Notification' in window)) return;
            const postViaWeb = async () => {
                if ('serviceWorker' in navigator) {
                    try {
                        const reg =
                            (await navigator.serviceWorker.getRegistration()) ||
                            (await Promise.race([
                                navigator.serviceWorker.ready,
                                new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
                            ]));
                        if (reg && typeof reg.showNotification === 'function') {
                            await reg.showNotification(title, {
                                body,
                                icon: icon || '/pwa-192x192.png',
                                badge: '/pwa-192x192.png',
                                tag: uniqueTag,
                                renotify: shouldRenotifySlot,
                                requireInteraction: false,
                                vibrate: [180, 80, 180],
                                data: { url: '/', timestamp: Date.now() },
                            } as any);
                            return;
                        }
                    } catch {}
                }
                // Android Chrome installed PWAs forbid `new Notification(...)` and require SW.showNotification;
                // wrap cleanly so it never throws an unhandled TypeError.
                try {
                    new Notification(title, {
                        body,
                        icon: icon || '/pwa-192x192.png',
                        tag: uniqueTag,
                        renotify: shouldRenotifySlot,
                    } as any);
                } catch {}
            };

            if (Notification.permission === 'granted') {
                await postViaWeb();
            } else if (Notification.permission === 'default') {
                try {
                    const permission = await Notification.requestPermission();
                    if (permission === 'granted') {
                        await postViaWeb();
                    }
                } catch {}
            }
        };

        // Enqueue delivery sequentially with a 300ms spacing so Android & Browser never drop or collapse burst notifications
        notificationQueuePromise = notificationQueuePromise
            .then(async () => {
                const effectiveSlotKey = String(options?.slotKey || dedupeTag || '').trim();
                const notifId = effectiveSlotKey
                    ? getDeterministicNotificationId(effectiveSlotKey)
                    : getUniqueNotificationId(key);
                const uniqueTag = effectiveSlotKey || `${key}_${notifId}`;

                if (Capacitor.isNativePlatform()) {
                    try {
                        const nativeExporter = (window as any).AndroidExporter;
                        if (nativeExporter && typeof nativeExporter.postNotification === 'function') {
                            const posted = nativeExporter.postNotification(notifId, title, body);
                            if (posted) {
                                await new Promise((resolve) => setTimeout(resolve, 300));
                                return;
                            }
                        }
                        await ensureNotificationChannel();
                        let { display } = await LocalNotifications.checkPermissions();
                        if (display !== 'granted') {
                            const req = await LocalNotifications.requestPermissions();
                            display = req.display;
                        }
                        if (display === 'granted') {
                            await LocalNotifications.schedule({
                                notifications: [
                                    {
                                        title,
                                        body,
                                        id: notifId,
                                        channelId: HIGH_PRIORITY_CHANNEL_ID,
                                        sound: 'default',
                                        extra: { tag: uniqueTag, timestamp: Date.now() },
                                    },
                                ],
                            });
                        } else {
                            await deliverWebNotification(uniqueTag);
                        }
                    } catch (nativeErr) {
                        console.warn('Native LocalNotifications failed, falling back to web notification:', nativeErr);
                        await deliverWebNotification(uniqueTag);
                    }
                } else {
                    await deliverWebNotification(uniqueTag);
                }

                await new Promise((resolve) => setTimeout(resolve, 300));
            })
            .catch((err) => {
                console.warn('Queued notification error:', err);
            });

        await notificationQueuePromise;
    } catch (e) {
        console.warn('Notification failed to show:', e);
    }
};

/**
 * Performance & Battery Saver Mode ("Remove Animations" in Settings).
 * Default is OFF (false) so smooth app-wide transitions are enabled unless explicitly toggled on by the user.
 */
export function isPerformanceModeEnabled(uid?: string): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const activeUid = uid || auth.currentUser?.uid;
        // On the Login screen (when no user is signed in), animations are ALWAYS enabled by default
        if (!activeUid) {
            return false;
        }
        const resetKey = `performanceMode_reset_v2_${activeUid}`;
        if (localStorage.getItem(resetKey) !== 'true' && localStorage.getItem('performanceMode_reset_v2') !== 'true') {
            localStorage.setItem('performanceMode_reset_v2', 'true');
            localStorage.setItem(`performanceMode_reset_v2_${activeUid}`, 'true');
            localStorage.setItem(`performanceMode_${activeUid}`, 'false');
            localStorage.setItem('performanceMode', 'false');
            if (typeof document !== 'undefined') {
                document.documentElement.classList.remove('performance-mode');
            }
            return false;
        }
        const userVal = localStorage.getItem(`performanceMode_${activeUid}`);
        if (userVal === 'true') return true;
        if (userVal === 'false') return false;
        return false;
    } catch {
        return false;
    }
}

export function applyPerformanceMode(enabled: boolean, uid?: string): void {
    if (typeof document === 'undefined') return;
    try {
        document.documentElement.classList.toggle('performance-mode', enabled);
        localStorage.setItem('performanceMode_reset_v2', 'true');
        localStorage.setItem('performanceMode', enabled ? 'true' : 'false');
        const activeUid = uid || auth.currentUser?.uid;
        if (activeUid) {
            localStorage.setItem(`performanceMode_reset_v2_${activeUid}`, 'true');
            localStorage.setItem(`performanceMode_${activeUid}`, enabled ? 'true' : 'false');
        }
        window.dispatchEvent(
            new CustomEvent('performanceModeChanged', { detail: { enabled } })
        );
    } catch {}
}

// Apply immediately on module load so initial render has zero animation lag
if (typeof document !== 'undefined') {
    try {
        document.documentElement.classList.toggle(
            'performance-mode',
            isPerformanceModeEnabled()
        );
    } catch {}
}

export function useOptimizedTransition(customTransition?: any) {
    if (isPerformanceModeEnabled()) {
        return {
            type: 'tween' as const,
            duration: 0
        };
    }
    return customTransition || { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const };
}

export function useHardwareAcceleration() {
    if (isPerformanceModeEnabled()) {
        return "";
    }
    return "transform-gpu will-change-transform";
}

/**
 * App-wide Business Day Cutoff (12:00 AM Midnight):
 * Shift closes at 12:00 AM midnight. Timestamps before 12:00 AM count as the
 * current day, and timestamps at or after 12:00 AM count as the next day.
 */
export function getAppBusinessDate(input: Date | number | string = new Date()): Date {
    const raw = input instanceof Date ? input : new Date(input);
    const valid = isNaN(raw.getTime()) ? new Date() : raw;
    return new Date(valid.getTime());
}

export function getAppBusinessIsoDate(input: Date | number | string = new Date()): string {
    const d = getAppBusinessDate(input);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Bills Cutoff (12:00 AM Midnight):
 * Billing stops around 11:30 PM, so bills use the standard 12:00 AM midnight
 * calendar boundary (00:00:00.000 to 23:59:59.999).
 */
export function getBillCalendarIsoDate(input: Date | number | string = new Date()): string {
    const raw = input instanceof Date ? input : new Date(input);
    const valid = isNaN(raw.getTime()) ? new Date() : raw;
    return `${valid.getFullYear()}-${String(valid.getMonth() + 1).padStart(2, '0')}-${String(valid.getDate()).padStart(2, '0')}`;
}

export function getDeviceId(): string {
    try {
        const key = 'buzz_pos_device_id_v1';
        let existing = localStorage.getItem(key);
        if (!existing) {
            existing = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
            localStorage.setItem(key, existing);
        }
        return existing;
    } catch {
        return 'dev_fallback';
    }
}

export function markLocalSecurityAlertTriggered(alertId: string): void {
    if (!alertId) return;
    try {
        const key = 'local_triggered_security_alerts_v1';
        const raw = localStorage.getItem(key);
        const list: string[] = raw ? JSON.parse(raw) : [];
        const set = new Set(Array.isArray(list) ? list : []);
        set.add(String(alertId));
        localStorage.setItem(key, JSON.stringify(Array.from(set).slice(-100)));
    } catch {}
}

export function isLocalSecurityAlertTriggered(alertId?: string): boolean {
    if (!alertId) return false;
    try {
        const key = 'local_triggered_security_alerts_v1';
        const raw = localStorage.getItem(key);
        if (!raw) return false;
        const list: string[] = JSON.parse(raw);
        return Array.isArray(list) && list.includes(String(alertId));
    } catch {
        return false;
    }
}


