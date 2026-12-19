import { Capacitor } from "@capacitor/core";
import { CLOUDFLARE_EDGE_AI_URL } from "./gemini/edgeConfig";
import {
  getDeviceId,
  showLocalNotification,
  markNativeAlertHandled,
  wasNativeAlertHandled,
  getSharedNativeEventCursor,
  setSharedNativeEventCursor,
  buildNotificationSlotKey,
  cancelNativeNotificationsForProduct,
  type NativeAlertKind,
} from "./utils";

export type CloudflareEventKind =
  | "stock"
  | "broadcast"
  | "security"
  | "conflict"
  | "account_governance"
  | "digest"
  | "stock_reminder"
  | "buy_cost_reminder"
  | "buy_cost_set"
  | "expiry_reminder";

export interface CloudflareStoreEventInput {
  id?: string;
  kind: CloudflareEventKind;
  severity?: "out_of_stock" | "critical_low" | "low_stock" | "high" | "normal";
  title: string;
  body: string;
  canonicalKey?: string;
  targetAudience?: "all" | "admins" | "users";
  realAdminsOnly?: boolean;
  targetUid?: string;
  excludeOriginator?: boolean;
  sourceUid?: string;
  sourceEmail?: string;
  sourceName?: string;
  sourceDeviceId?: string;
  productId?: string;
  productName?: string;
  batchId?: string;
  stock?: number;
  timestamp?: number;
}

export interface CloudflareStoreEvent extends CloudflareStoreEventInput {
  id: string;
  cursor: number;
  canonicalKey: string;
  targetAudience: "all" | "admins" | "users";
  timestamp: number;
  acknowledgedByUids?: string[];
  acknowledgedByEmails?: string[];
}

export interface CloudflareClientOptions {
  isRealAdmin?: boolean;
  email?: string;
  userCreatedAt?: number;
}

export function normalizeAccountEmail(email?: string | null): string {
  return String(email || "").trim().toLowerCase();
}

export function getCanonicalAccountSlug(uid?: string | null, email?: string | null): string {
  const normEmail = normalizeAccountEmail(email);
  if (normEmail) {
    return normEmail.replace(/[^a-z0-9]/g, "_");
  }
  const cleanUid = String(uid || "").trim();
  if (cleanUid) {
    return cleanUid.replace(/[^a-zA-Z0-9_-]/g, "_");
  }
  return "guest";
}

export function getAccountIdentityTokens(uid?: string | null, email?: string | null): string[] {
  const tokens = new Set<string>();
  const cleanUid = String(uid || "").trim();
  const normEmail = normalizeAccountEmail(email);
  if (cleanUid) tokens.add(cleanUid);
  if (normEmail) {
    tokens.add(normEmail);
    tokens.add(`email:${normEmail}`);
  }
  return Array.from(tokens);
}

export function isAcknowledgedByAccount(
  acknowledgedBy?: unknown,
  acknowledgedEmails?: unknown,
  uid?: string | null,
  email?: string | null,
  acknowledgedAtByAccount?: Record<string, number> | null,
  eventTs?: number
): boolean {
  if (
    acknowledgedBy &&
    typeof acknowledgedBy === "object" &&
    !Array.isArray(acknowledgedBy)
  ) {
    const docObj = acknowledgedBy as Record<string, any>;
    return isAcknowledgedByAccount(
      docObj.acknowledgedBy ?? docObj.acknowledgedByUids,
      docObj.acknowledgedEmails ?? docObj.acknowledgedByEmails,
      typeof acknowledgedEmails === "string" ? acknowledgedEmails : uid,
      typeof uid === "string" ? uid : email,
      docObj.acknowledgedAtByAccount,
      Number(docObj.timestamp || eventTs || 0)
    );
  }
  const cleanUid = String(uid || "").trim();
  const normEmail = normalizeAccountEmail(email);
  if (!cleanUid && !normEmail) return false;

  if (Array.isArray(acknowledgedBy)) {
    for (const item of acknowledgedBy) {
      const val = String(item || "").trim();
      if (!val) continue;
      if (cleanUid && val === cleanUid) return true;
      const lower = val.toLowerCase();
      if (normEmail && (lower === normEmail || lower === `email:${normEmail}`)) {
        return true;
      }
    }
  }

  if (normEmail && Array.isArray(acknowledgedEmails)) {
    for (const item of acknowledgedEmails) {
      const lower = String(item || "").trim().toLowerCase();
      if (lower && (lower === normEmail || lower === `email:${normEmail}`)) {
        return true;
      }
    }
  }

  if (acknowledgedAtByAccount && typeof acknowledgedAtByAccount === "object") {
    const slug = getCanonicalAccountSlug(cleanUid, normEmail);
    const ackTs = Math.max(
      Number((acknowledgedAtByAccount as any)[slug] || 0),
      normEmail ? Number((acknowledgedAtByAccount as any)[normEmail] || 0) : 0,
      cleanUid ? Number((acknowledgedAtByAccount as any)[cleanUid] || 0) : 0
    );
    if (ackTs > 0 && (!eventTs || ackTs >= Number(eventTs))) {
      return true;
    }
  }

  return false;
}

function getAccountAckLocalStorageKey(uid?: string | null, email?: string | null): string {
  return `buzz_account_alert_acks_v1_${getCanonicalAccountSlug(uid, email)}`;
}

interface LocalAccountAckStore {
  keys: Record<string, number>;
  lastTsByKind: Record<string, number>;
}

function loadLocalAccountAckStore(uid?: string | null, email?: string | null): LocalAccountAckStore {
  try {
    if (typeof localStorage === "undefined") {
      return { keys: {}, lastTsByKind: {} };
    }
    const raw = localStorage.getItem(getAccountAckLocalStorageKey(uid, email));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return {
          keys: parsed.keys && typeof parsed.keys === "object" ? parsed.keys : {},
          lastTsByKind:
            parsed.lastTsByKind && typeof parsed.lastTsByKind === "object"
              ? parsed.lastTsByKind
              : {},
        };
      }
    }
  } catch {}
  return { keys: {}, lastTsByKind: {} };
}

function saveLocalAccountAckStore(
  uid: string | null | undefined,
  email: string | null | undefined,
  store: LocalAccountAckStore
): void {
  try {
    if (typeof localStorage === "undefined") return;
    const entries = Object.entries(store.keys)
      .filter(([k, ts]) => Boolean(k) && Number(ts) > 0)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .slice(-300);
    const trimmedKeys: Record<string, number> = {};
    for (const [k, ts] of entries) {
      trimmedKeys[k] = Number(ts);
    }
    localStorage.setItem(
      getAccountAckLocalStorageKey(uid, email),
      JSON.stringify({
        keys: trimmedKeys,
        lastTsByKind: store.lastTsByKind || {},
      })
    );
  } catch {}
}

export function recordLocalAccountAlertAck(params: {
  uid?: string | null;
  email?: string | null;
  kind: string;
  keys?: string[];
  timestamp?: number;
}): void {
  const { uid, email, kind, keys = [], timestamp } = params;
  if (!uid && !email) return;
  const nativeKind = mapEventKindToNativeKind(kind);
  const ts = Number(timestamp) > 0 ? Number(timestamp) : Date.now();
  const store = loadLocalAccountAckStore(uid, email);

  const prevKindTs = Number(store.lastTsByKind[nativeKind] || 0);
  if (ts > prevKindTs) {
    store.lastTsByKind[nativeKind] = ts;
  }
  const rawKindKey = String(kind || "").trim().toLowerCase();
  if (rawKindKey && ts > Number(store.lastTsByKind[rawKindKey] || 0)) {
    store.lastTsByKind[rawKindKey] = ts;
  }

  for (const rawKey of keys) {
    const k = String(rawKey || "").trim();
    if (!k) continue;
    store.keys[k] = Math.max(Number(store.keys[k] || 0), ts);
    markNativeAlertHandled(nativeKind, k, ts);
  }
  if (keys.length === 0) {
    markNativeAlertHandled(nativeKind, `${nativeKind}_${ts}`, ts);
  }

  saveLocalAccountAckStore(uid, email, store);
}

export function wasAccountAlertAcknowledged(params: {
  uid?: string | null;
  email?: string | null;
  kind?: string;
  id?: string;
  canonicalKey?: string;
  timestamp?: number;
}): boolean {
  const { uid, email, kind, id, canonicalKey, timestamp } = params;
  if (!uid && !email) return false;
  const store = loadLocalAccountAckStore(uid, email);
  const cleanId = String(id || "").trim();
  const cleanCanonical = String(canonicalKey || "").trim();
  const ts = Number(timestamp) || 0;

  if (cleanId && Number(store.keys[cleanId] || 0) > 0) return true;
  if (cleanCanonical && Number(store.keys[cleanCanonical] || 0) > 0) return true;

  const nativeKind = mapEventKindToNativeKind(kind);
  const rawKind = String(kind || "").trim().toLowerCase();
  // For singleton/timestamped account-wide alerts (broadcast, security, buy_cost_reminder), honor kind-level timestamp watermark
  if (
    ts > 0 &&
    (nativeKind === "broadcast" ||
      nativeKind === "security" ||
      rawKind === "buy_cost_reminder")
  ) {
    const kindWatermark = Math.max(
      Number(store.lastTsByKind[nativeKind] || 0),
      rawKind ? Number(store.lastTsByKind[rawKind] || 0) : 0
    );
    if (kindWatermark >= ts) {
      return true;
    }
  }
  return false;
}

/**
 * Publishes an account-level alert acknowledgment to the Cloudflare Durable Object Notification Hub
 * so every other phone/PC logged into the same account (same UID or same normalized email) immediately
 * suppresses and dismisses that alert while keeping other accounts independent.
 */
export async function acknowledgeCloudflareEvent(payload: {
  uid?: string | null;
  email?: string | null;
  kind: string;
  eventId?: string;
  eventIds?: string[];
  canonicalKey?: string;
  canonicalKeys?: string[];
  seenCursor?: number;
  timestamp?: number;
}): Promise<boolean> {
  const uid = String(payload.uid || "").trim();
  const email = normalizeAccountEmail(payload.email);
  if (!uid && !email) return false;

  const seenCursor = Math.floor(Math.max(0, Number(payload.seenCursor || 0) || 0));

  const eventIds = Array.from(
    new Set(
      [
        ...(payload.eventId ? [payload.eventId] : []),
        ...(Array.isArray(payload.eventIds) ? payload.eventIds : []),
      ]
        .map((x) => String(x || "").trim())
        .filter(Boolean)
    )
  );
  const canonicalKeys = Array.from(
    new Set(
      [
        ...(payload.canonicalKey ? [payload.canonicalKey] : []),
        ...(Array.isArray(payload.canonicalKeys) ? payload.canonicalKeys : []),
      ]
        .map((x) => String(x || "").trim())
        .filter(Boolean)
    )
  );
  const ts = Number(payload.timestamp) > 0 ? Number(payload.timestamp) : Date.now();

  if (String(payload.kind || "").trim().toLowerCase() !== "seen_cursor" || eventIds.length > 0 || canonicalKeys.length > 0) {
    recordLocalAccountAlertAck({
      uid,
      email,
      kind: payload.kind,
      keys: [...eventIds, ...canonicalKeys],
      timestamp: ts,
    });
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/events/ack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uid,
        email,
        kind: String(payload.kind || "stock").trim().toLowerCase(),
        eventIds,
        canonicalKeys,
        ...(seenCursor > 0 ? { seenCursor } : {}),
        timestamp: ts,
        deviceId: getDeviceId(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Fetches cross-platform Buzz AI chat history for an account (keyed by normalized email or UID) from Cloudflare Edge.
 */
export async function fetchEdgeAiChatHistory(params: {
  email?: string | null;
  uid?: string | null;
}): Promise<{ messages: any[]; clearedAt: number; updatedAt: number } | null> {
  const email = normalizeAccountEmail(params.email);
  const uid = String(params.uid || "").trim();
  if (!email && !uid) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const qs = `?email=${encodeURIComponent(email)}&uid=${encodeURIComponent(uid)}`;
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/chat/history${qs}`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data?.ok && data?.found) {
      return {
        messages: Array.isArray(data.messages) ? data.messages : [],
        clearedAt: Number(data.clearedAt || 0),
        updatedAt: Number(data.updatedAt || 0),
      };
    }
  } catch {}
  return null;
}

/**
 * Saves cross-platform Buzz AI chat history for an account (keyed by normalized email or UID) to Cloudflare Edge.
 */
export async function pushEdgeAiChatHistory(params: {
  email?: string | null;
  uid?: string | null;
  messages: any[];
  clearedAt?: number;
  updatedAt?: number;
}): Promise<boolean> {
  const email = normalizeAccountEmail(params.email);
  const uid = String(params.uid || "").trim();
  if (!email && !uid) return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/chat/history`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        uid,
        messages: Array.isArray(params.messages) ? params.messages : [],
        clearedAt: Number(params.clearedAt || 0),
        updatedAt: Number(params.updatedAt || Date.now()),
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export const EVENT_EXPIRY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (1 day auto-expiry)
const PENDING_PUBLISH_KEY = "buzz_cf_pending_events_v1";
const IN_MEMORY_SEEN_KEYS = new Map<string, number>();
const IN_FLIGHT_PULLS = new Map<string, Promise<boolean>>();

function loadPendingQueue(): CloudflareStoreEventInput[] {
  try {
    const raw = localStorage.getItem(PENDING_PUBLISH_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const LAST_REPORTED_SEEN_CURSOR = new Map<string, number>();

function syncForegroundSeenCursorToEdge(
  uid: string,
  email: string | undefined,
  cursor: number
): void {
  const safeCursor = Math.floor(Number(cursor) || 0);
  if (!uid || safeCursor <= 0) return;
  if (typeof document === "undefined" || document.visibilityState !== "visible") return;
  const prev = LAST_REPORTED_SEEN_CURSOR.get(uid) || 0;
  if (safeCursor <= prev) return;
  LAST_REPORTED_SEEN_CURSOR.set(uid, safeCursor);
  acknowledgeCloudflareEvent({
    uid,
    email,
    kind: "seen_cursor",
    seenCursor: safeCursor,
    timestamp: Date.now(),
  }).catch(() => {});
}

export function evolveEventBatch<T extends CloudflareStoreEventInput>(events: T[]): T[] {
  if (!Array.isArray(events) || events.length === 0) return [];
  const latestStockIdxByProduct = new Map<string, number>();
  const latestExpiryIdxByBatch = new Map<string, number>();
  const outOfStockProductKeys = new Set<string>();
  let latestBroadcastIdx = -1;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev) continue;
    const kind = String(ev.kind || "stock").trim().toLowerCase();
    const pid = String(ev.productId || ev.productName || "").trim().toLowerCase();

    if (kind === "stock" && pid) {
      const prevIdx = latestStockIdxByProduct.get(pid);
      if (prevIdx === undefined) {
        latestStockIdxByProduct.set(pid, i);
      } else {
        const prevEv = events[prevIdx];
        const prevTs = Number((prevEv as any).cursor || prevEv.timestamp || 0);
        const curTs = Number((ev as any).cursor || ev.timestamp || 0);
        if (curTs >= prevTs) {
          latestStockIdxByProduct.set(pid, i);
        }
      }
      const winEv = events[latestStockIdxByProduct.get(pid)!];
      const isOos =
        String(winEv.severity || "").toLowerCase() === "out_of_stock" ||
        (winEv.stock !== undefined && Number(winEv.stock) <= 0);
      if (isOos) {
        outOfStockProductKeys.add(pid);
      } else {
        outOfStockProductKeys.delete(pid);
      }
    } else if (kind === "expiry_reminder" && pid) {
      const bKey = `${pid}::${String(ev.batchId || "").trim().toLowerCase()}`;
      const prevIdx = latestExpiryIdxByBatch.get(bKey);
      if (prevIdx === undefined) {
        latestExpiryIdxByBatch.set(bKey, i);
      } else {
        const prevEv = events[prevIdx];
        const prevTs = Number((prevEv as any).cursor || prevEv.timestamp || 0);
        const curTs = Number((ev as any).cursor || ev.timestamp || 0);
        if (curTs >= prevTs) {
          latestExpiryIdxByBatch.set(bKey, i);
        }
      }
    } else if (kind === "broadcast") {
      if (latestBroadcastIdx === -1) {
        latestBroadcastIdx = i;
      } else {
        const prevB = events[latestBroadcastIdx];
        const prevTs = Number((prevB as any).cursor || prevB.timestamp || 0);
        const curTs = Number((ev as any).cursor || ev.timestamp || 0);
        if (curTs >= prevTs) {
          latestBroadcastIdx = i;
        }
      }
    }
  }

  return events.filter((ev, idx) => {
    if (!ev) return false;
    const kind = String(ev.kind || "stock").trim().toLowerCase();
    const pid = String(ev.productId || ev.productName || "").trim().toLowerCase();
    if (kind === "stock" && pid) {
      return latestStockIdxByProduct.get(pid) === idx;
    }
    if (kind === "expiry_reminder" && pid) {
      if (outOfStockProductKeys.has(pid)) return false;
      const bKey = `${pid}::${String(ev.batchId || "").trim().toLowerCase()}`;
      return latestExpiryIdxByBatch.get(bKey) === idx;
    }
    if (kind === "broadcast") {
      return latestBroadcastIdx === idx;
    }
    return true;
  });
}

function savePendingQueue(list: CloudflareStoreEventInput[]): void {
  try {
    const evolved = evolveEventBatch(list);
    if (evolved.length === 0) {
      localStorage.removeItem(PENDING_PUBLISH_KEY);
    } else {
      localStorage.setItem(PENDING_PUBLISH_KEY, JSON.stringify(evolved.slice(-40)));
    }
  } catch {}
}

function isNotificationsEnabledForUser(uid: string): boolean {
  try {
    const userPref = localStorage.getItem(`notifications_${uid}`);
    if (userPref !== null) return userPref !== "false";
    if (localStorage.getItem("notifications") === "false") return false;
  } catch {}
  return true;
}

export function mapEventKindToNativeKind(kind?: string): NativeAlertKind {
  const k = String(kind || "stock").trim().toLowerCase();
  if (k === "broadcast") return "broadcast";
  if (k === "security") return "security";
  if (k === "conflict") return "conflict";
  if (k === "digest") return "digest";
  if (
    k === "stock_reminder" ||
    k === "buy_cost_reminder" ||
    k === "buy_cost_set" ||
    k === "expiry_reminder" ||
    k === "reminder"
  ) {
    return "reminder";
  }
  return "stock";
}

function getCursorStorageKey(uid: string): string {
  return `buzz_cf_last_cursor_${uid}`;
}

function getBaselineStorageKey(uid: string): string {
  return `buzz_cf_baseline_ts_${uid}`;
}

export function getOrSeedUserInstallBaselineTs(uid: string, userCreatedAt?: number): number {
  const createdTs = Number(userCreatedAt) > 0 ? Number(userCreatedAt) : 0;
  if (!uid) return Math.max(Date.now(), createdTs);
  try {
    const key = getBaselineStorageKey(uid);
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.max(parsed, createdTs);
      }
    }
    const seeded = Math.max(Date.now(), createdTs);
    localStorage.setItem(key, String(seeded));
    return seeded;
  } catch {
    return Math.max(Date.now(), createdTs);
  }
}

export function getUnifiedEventCursor(uid: string): { cursor: number; isFirstSeed: boolean } {
  let localVal: number | null = null;
  try {
    const raw = localStorage.getItem(getCursorStorageKey(uid));
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        localVal = parsed;
      }
    }
  } catch {}

  // Never let a leftover native cursor from another account turn isFirstSeed to false when this UID has no local cursor
  if (localVal === null) {
    return { cursor: 0, isFirstSeed: true };
  }
  const nativeVal = getSharedNativeEventCursor();
  return {
    cursor: Math.max(localVal, nativeVal),
    isFirstSeed: false,
  };
}

function syncCursorToServiceWorker(
  cursor: number,
  canonicalKey?: string,
  handledKeys?: string[],
  wsActiveAt?: number
): void {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        const sw = reg?.active || reg?.waiting || navigator.serviceWorker.controller;
        sw?.postMessage({
          type: "SYNC_EVENT_CURSOR",
          cursor,
          canonicalKey: canonicalKey || "",
          ...(Array.isArray(handledKeys) && handledKeys.length > 0 ? { handledKeys } : {}),
          ...(typeof wsActiveAt === "number" ? { wsActiveAt } : {}),
        });
      })
      .catch(() => {});
  } catch {}
}

function syncWebSocketHeartbeatToServiceWorker(activeAt: number): void {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        const sw = reg?.active || reg?.waiting || navigator.serviceWorker.controller;
        sw?.postMessage({
          type: "WS_ACTIVE_HEARTBEAT",
          ts: activeAt,
        });
      })
      .catch(() => {});
  } catch {}
}

export function advanceUnifiedEventCursor(
  uid: string,
  nextCursor: number,
  canonicalKey?: string,
  handledKeys?: string[]
): void {
  const safeCursor = Math.floor(Number(nextCursor) || 0);
  if (safeCursor <= 0 || !uid) return;
  try {
    const prevLocal = Number(localStorage.getItem(getCursorStorageKey(uid)) || 0);
    const merged = Math.max(prevLocal, safeCursor);
    localStorage.setItem(getCursorStorageKey(uid), String(merged));
    setSharedNativeEventCursor(merged);
    syncCursorToServiceWorker(merged, canonicalKey, handledKeys);
  } catch {}
}

/**
 * Publishes one or more store events to the authoritative 24/7 Cloudflare Durable Object Notification Hub
 * so online devices receive them in <30ms over WebSocket and offline devices catch up immediately on reconnect.
 */
export async function publishCloudflareEvents(
  events: CloudflareStoreEventInput[]
): Promise<boolean> {
  const evolvedInputs = evolveEventBatch(Array.isArray(events) ? events : []);
  if (evolvedInputs.length === 0) return true;

  const deviceId = getDeviceId();
  const stamped = evolvedInputs.map((ev) => ({
    ...ev,
    sourceDeviceId: ev.sourceDeviceId || deviceId,
    timestamp: ev.timestamp || Date.now(),
  }));

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/events/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events: stamped }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return true;
  } catch {
    // Queue locally so events flush as soon as internet reconnects
    const existing = loadPendingQueue();
    savePendingQueue([...existing, ...stamped]);
    return false;
  }
}

export async function publishCloudflareEvent(
  event: CloudflareStoreEventInput
): Promise<boolean> {
  return publishCloudflareEvents([event]);
}

export async function flushPendingCloudflareEvents(): Promise<void> {
  const pending = evolveEventBatch(loadPendingQueue());
  if (pending.length === 0) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/events/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events: pending }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      savePendingQueue([]);
    }
  } catch {}
}

/**
 * Sends checkout stock deductions to Cloudflare server-authoritative stock tracker
 * so multi-phone stock threshold crossings automatically publish Out-of-Stock / Low-Stock alerts on the server.
 * Returns true if accepted by Cloudflare, false if offline/unreachable (caller may fall back to queued publish).
 */
export async function publishAtomicCheckoutToEdge(payload: {
  billId: string;
  items: Array<{ productId: string; productName: string; quantity: number; prevStock?: number; nextStock?: number; category?: string }>;
  sourceUid?: string;
}): Promise<boolean> {
  if (!payload?.items?.length) return true;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/pos/atomic-checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        sourceDeviceId: getDeviceId(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Publishes lightweight store inventory/bills snapshots (no heavy base64 images) to Cloudflare KV
 * so scheduled server crons (9 AM stock/buy-cost reminders, 10-day frozen / custom expiry alerts, and 1 AM backup/digest)
 * work accurately even when Firestore unauthenticated REST rules return 403.
 */
let lastStoreSyncSignature = "";
let storeSyncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingStoreSyncPayload: { products?: any[]; bills?: any[]; otherCosts?: any[] } = {};

export function scheduleStoreSnapshotSyncToEdge(payload: {
  products?: any[];
  bills?: any[];
  otherCosts?: any[];
}): void {
  if (typeof window === "undefined") return;
  if (Array.isArray(payload.products)) pendingStoreSyncPayload.products = payload.products;
  if (Array.isArray(payload.bills)) pendingStoreSyncPayload.bills = payload.bills;
  if (Array.isArray(payload.otherCosts)) pendingStoreSyncPayload.otherCosts = payload.otherCosts;

  if (storeSyncDebounceTimer) {
    clearTimeout(storeSyncDebounceTimer);
  }
  storeSyncDebounceTimer = setTimeout(async () => {
    storeSyncDebounceTimer = null;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const next = pendingStoreSyncPayload;
    pendingStoreSyncPayload = {};
    try {
      const compactProducts = Array.isArray(next.products)
        ? next.products
            .filter((p) => p && p.id && p.name)
            .map((p) => ({
              id: p.id,
              name: p.name,
              price: Number(p.price) || 0,
              stock: Number(p.stock) || 0,
              category: p.category || "fresh",
              ...(p.costPrice !== undefined ? { costPrice: p.costPrice } : {}),
              ...(Array.isArray(p.costBatches) && p.costBatches.length > 0 ? { costBatches: p.costBatches } : {}),
              ...(p.unitMode ? { unitMode: p.unitMode } : {}),
              ...(p.packSize ? { packSize: p.packSize } : {}),
              ...(p.trackBatches ? { trackBatches: true } : {}),
              ...(Array.isArray(p.stockBatches) && p.stockBatches.length > 0 ? { stockBatches: p.stockBatches } : {}),
              createdAt: Number(p.createdAt) || 0,
              updatedAt: Number(p.updatedAt) || 0,
            }))
        : undefined;
      const compactBills = Array.isArray(next.bills)
        ? next.bills
            .filter((b) => b && b.id)
            .slice(0, 1500)
            .map((b) => ({
              id: b.id,
              total: Number(b.total) || 0,
              date: Number(b.date) || 0,
              status: b.status || "completed",
              isUdhar: Boolean(b.isUdhar),
            }))
        : undefined;

      const sig = JSON.stringify({
        p: compactProducts?.map(
          (x) =>
            `${x.id}:${x.stock}:${x.costPrice || 0}:${
              Array.isArray(x.stockBatches)
                ? x.stockBatches.map((b: any) => `${b.id}:${b.remainingQty}:${b.expiresAt || 0}`).join(",")
                : ""
            }:${x.updatedAt}`
        ),
        b: compactBills ? `${compactBills.length}:${compactBills[0]?.id || ""}:${compactBills[0]?.total || 0}` : undefined,
      });
      if (sig === lastStoreSyncSignature) return;
      lastStoreSyncSignature = sig;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/store/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(compactProducts ? { products: compactProducts } : {}),
          ...(compactBills ? { bills: compactBills } : {}),
          ...(Array.isArray(next.otherCosts) ? { otherCosts: next.otherCosts } : {}),
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch {}
  }, 1500);
}

/**
 * Mirrors account governance updates (blocks, deletions, photo timestamps) to Cloudflare KV.
 */
export async function syncCloudflareAuthGovernance(payload: {
  blockedUids?: string[];
  blockedEmails?: string[];
  deletedUids?: Record<string, number>;
  deletedEmails?: Record<string, number>;
  adminUids?: string[];
  adminEmails?: string[];
  forcedLogoutAt?: number;
  photoVersion?: { key: string; ts: number };
}): Promise<void> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/auth/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
  } catch {}
}

/**
 * Fetches the canonical cross-platform profile photo for an email from Cloudflare Edge KV (<30ms).
 * Keeps Web (Google AI Studio) and Native Android UIDs 100% synced to the latest uploaded photo.
 */
export async function fetchEdgeProfilePhoto(
  email: string
): Promise<{ photoUrl: string; displayName: string; photoUpdatedAt: number } | null> {
  const normEmail = String(email || "").trim().toLowerCase();
  if (!normEmail) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(
      `${CLOUDFLARE_EDGE_AI_URL}/api/profile/photo?email=${encodeURIComponent(normEmail)}`,
      { method: "GET", cache: "no-store", signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data?.ok && data?.found && data?.photoUrl) {
      return {
        photoUrl: String(data.photoUrl || "").trim(),
        displayName: String(data.displayName || "").trim(),
        photoUpdatedAt: Number(data.photoUpdatedAt || 0),
      };
    }
  } catch {}
  return null;
}

/**
 * Publishes the latest profile photo for an email to Cloudflare Edge KV (monotonic timestamp guard).
 */
export async function pushEdgeProfilePhoto(payload: {
  email: string;
  photoUrl: string;
  displayName?: string;
  photoUpdatedAt: number;
}): Promise<void> {
  const normEmail = String(payload?.email || "").trim().toLowerCase();
  if (!normEmail) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/profile/photo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: normEmail,
        photoUrl: String(payload.photoUrl || "").trim(),
        displayName: String(payload.displayName || "").trim(),
        photoUpdatedAt: Number(payload.photoUpdatedAt || Date.now()),
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
  } catch {}
}

export function doesCloudflareEventMatchClient(
  ev: Partial<CloudflareStoreEvent>,
  client: {
    uid?: string;
    email?: string;
    isAdmin?: boolean;
    isRealAdmin?: boolean;
    deviceId?: string;
  }
): boolean {
  if (!ev) return false;
  const uid = String(client?.uid || "").trim();
  const email = String(client?.email || "").trim().toLowerCase();
  const deviceId = String(client?.deviceId || "").trim();
  const isRealAdmin = Boolean(client?.isRealAdmin);

  const kind = String(ev.kind || "stock").trim().toLowerCase();
  const evId = String(ev.id || "").trim().toLowerCase();
  const canonicalKey = String(ev.canonicalKey || "").trim().toLowerCase();
  const audienceRaw = String(ev.targetAudience || "").trim().toLowerCase();
  const hasAdminOnlyPrefix =
    evId.startsWith("digest_") ||
    evId.startsWith("daily_digest_") ||
    evId.startsWith("security_") ||
    evId.startsWith("unset_buy_cost_") ||
    evId.startsWith("buy_cost_set_") ||
    evId.startsWith("expiry_") ||
    evId.startsWith("backup_") ||
    evId.startsWith("offline_conflict_") ||
    evId.startsWith("conflict_") ||
    evId.startsWith("account_governance_") ||
    canonicalKey.startsWith("digest_") ||
    canonicalKey.startsWith("daily_digest_") ||
    canonicalKey.startsWith("security_") ||
    canonicalKey.startsWith("unset_buy_cost_") ||
    canonicalKey.startsWith("buy_cost_set_") ||
    canonicalKey.startsWith("expiry_") ||
    canonicalKey.startsWith("backup_") ||
    canonicalKey.startsWith("offline_conflict_") ||
    canonicalKey.startsWith("conflict_") ||
    canonicalKey.startsWith("account_governance_");

  const realAdminsOnly =
    ev.realAdminsOnly === true ||
    hasAdminOnlyPrefix ||
    kind === "digest" ||
    kind === "backup" ||
    kind === "security" ||
    kind === "buy_cost_reminder" ||
    kind === "buy_cost_set" ||
    kind === "expiry_reminder" ||
    kind === "conflict" ||
    kind === "account_governance";

  const effectiveAudience =
    realAdminsOnly
      ? "admins"
      : audienceRaw === "admins" || audienceRaw === "users" || audienceRaw === "all"
        ? audienceRaw
        : "all";

  if (realAdminsOnly && !isRealAdmin) return false;

  // Fail-closed allowlist for non-admins: ONLY low/out-of-stock notifications ("stock", "stock_reminder")
  // and broadcasts sent for all/users ("broadcast" with targetAudience "all" or "users").
  if (!isRealAdmin) {
    const isAllowedStockAlert =
      (kind === "stock" || kind === "stock_reminder") && effectiveAudience !== "admins";
    const isAllowedBroadcast =
      kind === "broadcast" && (effectiveAudience === "all" || effectiveAudience === "users");
    if (!isAllowedStockAlert && !isAllowedBroadcast) return false;
  }

  if (effectiveAudience === "users" && isRealAdmin) return false;

  if (kind === "security") {
    if (uid && ev.sourceUid && ev.sourceUid === uid) return false;
    if (email && ev.sourceEmail && String(ev.sourceEmail).toLowerCase() === email) return false;
    if (deviceId && ev.sourceDeviceId && ev.sourceDeviceId === deviceId) return false;
    return isRealAdmin;
  }

  if (kind === "broadcast" || ev.excludeOriginator === true) {
    if (deviceId && ev.sourceDeviceId) {
      if (ev.sourceDeviceId === deviceId) return false;
    } else if (uid && ev.sourceUid && ev.sourceUid === uid) {
      return false;
    }
  }

  if (kind === "conflict") {
    return isRealAdmin;
  }

  if (effectiveAudience === "admins" && !isRealAdmin) return false;
  return true;
}

export function shouldDisplayInAppBroadcast(
  data: {
    id?: string;
    canonicalKey?: string;
    timestamp?: number | unknown;
    targetAudience?: string | unknown;
    senderUid?: string;
    senderEmail?: string;
    senderDeviceId?: string;
    acknowledgedBy?: unknown;
    acknowledgedEmails?: unknown;
    acknowledgedAtByAccount?: Record<string, number> | null;
    acknowledgedDevices?: unknown;
  } | null | undefined,
  client: {
    uid?: string;
    email?: string;
    deviceId?: string;
    isAdmin?: boolean;
    isRealAdmin?: boolean;
    dismissedTs?: number;
    userCreatedAt?: number;
    installBaselineTs?: number;
    now?: number;
  }
): boolean {
  if (!data) return false;
  const ts = Number(data.timestamp) || 0;
  const now = client.now ?? Date.now();
  // Broadcasts automatically expire and disappear after 1 day (24 hours)
  if (!ts || now - ts >= EVENT_EXPIRY_TTL_MS) return false;

  // Never show broadcasts sent before a new user's account was created
  if (client.userCreatedAt && Number(client.userCreatedAt) > ts + 10000) {
    return false;
  }
  // Never show older broadcasts from before a fresh app install/reinstall baseline
  if (client.installBaselineTs && Number(client.installBaselineTs) > ts + 10000) {
    return false;
  }

  const senderDeviceId = String(data.senderDeviceId || "").trim();
  const senderUid = String(data.senderUid || "").trim();
  const clientDeviceId = String(client.deviceId || "").trim();
  const clientUid = String(client.uid || "").trim();
  const clientEmail = normalizeAccountEmail(client.email);

  if (senderDeviceId && clientDeviceId) {
    if (senderDeviceId === clientDeviceId) return false;
  } else if (clientUid && senderUid === clientUid) {
    return false;
  }

  const target = String(data.targetAudience || "all").trim().toLowerCase();
  const userIsAdmin = Boolean(client.isRealAdmin);
  if (target === "admins" && !userIsAdmin) return false;
  if (target === "users" && userIsAdmin) return false;

  if (
    clientDeviceId &&
    Array.isArray(data.acknowledgedDevices) &&
    data.acknowledgedDevices.includes(clientDeviceId)
  ) {
    return false;
  }
  // Always honor account-level acknowledgment (UID or normalized email) so confirming on 1 device dismisses for all devices of that same account
  if (
    isAcknowledgedByAccount(
      data.acknowledgedBy,
      data.acknowledgedEmails,
      clientUid,
      clientEmail,
      data.acknowledgedAtByAccount,
      ts
    )
  ) {
    return false;
  }
  if (
    wasAccountAlertAcknowledged({
      uid: clientUid,
      email: clientEmail,
      kind: "broadcast",
      id: data.id || `broadcast_${ts}`,
      canonicalKey: data.canonicalKey || `admin_broadcast_${ts}`,
      timestamp: ts,
    })
  ) {
    return false;
  }
  if (ts <= (Number(client.dismissedTs) || 0)) {
    return false;
  }
  return true;
}

/**
 * Checks whether an incoming event is expired (>24h) or is a stock alert for a product
 * that has already been restocked in the live catalog.
 */
export function isStaleOrRestockedStockEvent(
  ev: Partial<CloudflareStoreEvent> | null | undefined,
  explicitProducts?: Array<{ id?: string; name?: string; stock?: number; category?: string; stockBatches?: any[] }>,
  now: number = Date.now()
): boolean {
  if (!ev) return true;
  const evTs = Number(ev.timestamp || ev.cursor || 0);
  if (!evTs || now - evTs >= EVENT_EXPIRY_TTL_MS) {
    return true;
  }

  const kind = String(ev.kind || "stock").trim().toLowerCase();
  if (kind === "stock" || kind === "expiry_reminder") {
    let productsList = explicitProducts;
    if (!Array.isArray(productsList)) {
      try {
        const raw = typeof localStorage !== "undefined" ? localStorage.getItem("local_products_fallback") : null;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) productsList = parsed;
        }
      } catch {}
    }

    if (Array.isArray(productsList) && productsList.length > 0) {
      const targetId = String(ev.productId || "").trim();
      const targetName = String(ev.productName || "").trim().toLowerCase();
      const matched = productsList.find((p) => {
        if (!p) return false;
        if (targetId && String(p.id || "").trim() === targetId) return true;
        if (targetName && String(p.name || "").trim().toLowerCase() === targetName) return true;
        return false;
      });
      if (matched) {
        const liveStock = Math.max(0, Number(matched.stock ?? 0) || 0);
        if (kind === "expiry_reminder") {
          if (liveStock <= 0) return true;
          if (ev.batchId && Array.isArray(matched.stockBatches)) {
            const targetBatch = String(ev.batchId).trim();
            const batch = matched.stockBatches.find((b: any) => b && String(b.id || "").trim() === targetBatch);
            if (!batch || Math.max(0, Number(batch.remainingQty ?? batch.quantity ?? 0) || 0) <= 0) {
              return true;
            }
          }
          return false;
        }

        const isFrozen = String(matched.category || "").trim().toLowerCase() === "frozen";
        const lowThreshold = isFrozen ? 50 : 10;
        const sev = String(ev.severity || "").trim().toLowerCase();
        const bodyLower = String(ev.body || "").toLowerCase();
        if ((sev === "out_of_stock" || bodyLower.includes("out of stock")) && liveStock > 0) {
          return true;
        }
        // Lower-severity stock alerts evolve out once live stock moves either UP above threshold OR DOWN to critical/zero
        if (sev === "critical_low" && (liveStock > 3 || liveStock <= 0)) {
          return true;
        }
        if (sev === "low_stock" && (liveStock > lowThreshold || liveStock <= 3)) {
          return true;
        }
        if (!sev && (liveStock > lowThreshold || liveStock <= 3)) {
          return true;
        }
      }
    }
  }
  return false;
}

function isNativeBackgrounded(): boolean {
  return (
    Capacitor.isNativePlatform() &&
    typeof document !== "undefined" &&
    document.visibilityState !== "visible"
  );
}

function isModalBackedEventKind(rawKind?: string): boolean {
  const k = String(rawKind || "").trim().toLowerCase();
  return (
    k === "broadcast" ||
    k === "security" ||
    k === "conflict" ||
    k === "buy_cost_reminder"
  );
}

function handleIncomingCloudflareEvent(
  ev: CloudflareStoreEvent,
  uid: string,
  clientRole?: { isAdmin?: boolean; isRealAdmin?: boolean; email?: string; userCreatedAt?: number }
): void {
  if (!ev || !ev.id) return;
  // On native Android, when the app is minimized/backgrounded, BuzzNotificationWorker exclusively
  // owns background OS tray delivery; never advance the cursor or mark handled from hidden WebView JS.
  if (isNativeBackgrounded()) return;

  const canonicalKey = String(ev.canonicalKey || ev.id).trim();
  const cursor = Number(ev.cursor || 0);
  if (cursor > 0) {
    advanceUnifiedEventCursor(uid, cursor, canonicalKey, [ev.id, canonicalKey]);
  }

  const now = Date.now();
  const ts = Number(ev.timestamp || cursor || now);
  if (isStaleOrRestockedStockEvent(ev, undefined, now)) {
    return;
  }

  const baselineTs = getOrSeedUserInstallBaselineTs(uid, clientRole?.userCreatedAt);
  if (ts > 0 && ts < baselineTs - 5000) {
    return;
  }

  if (
    clientRole &&
    !doesCloudflareEventMatchClient(ev, {
      uid,
      email: clientRole.email,
      isAdmin: clientRole.isAdmin,
      isRealAdmin: clientRole.isRealAdmin,
      deviceId: getDeviceId(),
    })
  ) {
    return;
  }

  if (!isNotificationsEnabledForUser(uid)) return;

  const nativeKind = mapEventKindToNativeKind(ev.kind);
  const ttlMs = nativeKind === "stock" ? 180000 : EVENT_EXPIRY_TTL_MS;

  // Check if this account (by UID or email across PC & phones) has already acknowledged this alert
  const clientEmail = normalizeAccountEmail(clientRole?.email);
  if (
    isAcknowledgedByAccount(
      ev.acknowledgedByUids || (ev as any).acknowledgedBy,
      ev.acknowledgedByEmails || (ev as any).acknowledgedEmails,
      uid,
      clientEmail,
      null,
      ts
    ) ||
    wasAccountAlertAcknowledged({
      uid,
      email: clientEmail,
      kind: ev.kind,
      id: ev.id,
      canonicalKey,
      timestamp: ts,
    })
  ) {
    IN_MEMORY_SEEN_KEYS.set(canonicalKey, now);
    markNativeAlertHandled(nativeKind, ev.id, ts);
    markNativeAlertHandled(nativeKind, canonicalKey, ts);
    return;
  }

  // Fast in-memory guard prevents simultaneous WebSocket + pull delivery in the same tick
  const seenPrev = IN_MEMORY_SEEN_KEYS.get(canonicalKey) || 0;
  if (seenPrev > 0 && now - seenPrev < ttlMs) {
    return;
  }

  const alreadyHandled =
    wasNativeAlertHandled(nativeKind, ev.id, ts) ||
    wasNativeAlertHandled(nativeKind, canonicalKey, ts);
  if (alreadyHandled) {
    IN_MEMORY_SEEN_KEYS.set(canonicalKey, now);
    return;
  }

  // Mark synchronously BEFORE dispatching OS notification so native/SW/pull can NEVER duplicate
  IN_MEMORY_SEEN_KEYS.set(canonicalKey, now);
  if (IN_MEMORY_SEEN_KEYS.size > 400) {
    const oldest = IN_MEMORY_SEEN_KEYS.keys().next().value;
    if (oldest) IN_MEMORY_SEEN_KEYS.delete(oldest);
  }
  markNativeAlertHandled(nativeKind, ev.id, ts);
  markNativeAlertHandled(nativeKind, canonicalKey, ts);

  if (nativeKind === "broadcast" && typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent("buzzBroadcastEvent", { detail: ev }));
    } catch {}
  } else if (nativeKind === "security" && typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent("buzzSecurityEvent", { detail: ev }));
    } catch {}
  }

  if (nativeKind === "stock" && ev.productId && (ev.severity === "out_of_stock" || (ev.stock !== undefined && Number(ev.stock) <= 0))) {
    cancelNativeNotificationsForProduct(ev.productId, "expiry");
  }

  const slotKey = buildNotificationSlotKey({
    kind: ev.kind,
    productId: ev.productId,
    batchId: ev.batchId,
    canonicalKey,
    fallbackKey: ev.id,
  });

  if (cursor > 0 && !isModalBackedEventKind(ev.kind)) {
    syncForegroundSeenCursorToEdge(uid, clientRole?.email, cursor);
  }

  const hasDedicatedModal = nativeKind === "broadcast" || nativeKind === "security";
  showLocalNotification(
    ev.title || "Buzz POS Alert",
    ev.body || "",
    "/pwa-192x192.png",
    canonicalKey,
    { suppressInAppBanner: hasDedicatedModal, slotKey }
  ).catch(() => {});
}

function buildQueryParams(
  uid: string,
  _isAdmin: boolean,
  since: number,
  options?: CloudflareClientOptions
): string {
  const isRealAdmin = Boolean(options?.isRealAdmin);
  const role = isRealAdmin ? "superadmin" : "user";
  const email = String(options?.email || "").trim().toLowerCase();
  const deviceId = getDeviceId();
  return (
    `?since=${encodeURIComponent(String(Math.max(0, since)))}` +
    `&uid=${encodeURIComponent(uid)}` +
    `&email=${encodeURIComponent(email)}` +
    `&role=${encodeURIComponent(role)}` +
    `&isRealAdmin=${isRealAdmin ? "true" : "false"}` +
    `&deviceId=${encodeURIComponent(deviceId)}`
  );
}

/**
 * Pulls all missed notifications from the authoritative Cloudflare Notification Hub since the unified cursor.
 * On first login/install for this user, seeds the cursor cleanly without firing historical alerts.
 */
export async function pullCloudflareEvents(
  uid: string,
  isAdmin: boolean,
  options?: CloudflareClientOptions
): Promise<boolean> {
  if (!uid) return false;
  const { cursor: since, isFirstSeed } = getUnifiedEventCursor(uid);
  if (!isFirstSeed && isNativeBackgrounded()) {
    return false;
  }

  const existingInFlight = IN_FLIGHT_PULLS.get(uid);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runPull = (async (): Promise<boolean> => {
    flushPendingCloudflareEvents().catch(() => {});

    const seedNow = Date.now();
    if (isFirstSeed) {
      // Synchronously record baseline & cursor before network await so concurrent pulls never race
      getOrSeedUserInstallBaselineTs(uid, options?.userCreatedAt);
      advanceUnifiedEventCursor(uid, seedNow);
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const url = `${CLOUDFLARE_EDGE_AI_URL}/api/events/pull${buildQueryParams(
        uid,
        isAdmin,
        isFirstSeed ? 0 : since,
        options
      )}`;

      const res = await fetch(url, { method: "GET", cache: "no-store", signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      if (!data?.ok) return false;

      if (!isFirstSeed && isNativeBackgrounded()) {
        return false;
      }

      const serverLatest = Number(data.latestCursor || 0);
      const seedFallback = isFirstSeed ? Number(data.serverTime || seedNow) : 0;
      const latestCursor = Math.max(since, serverLatest > 0 ? serverLatest : seedFallback);
      if (latestCursor > 0) {
        advanceUnifiedEventCursor(uid, latestCursor);
      }

      if (isFirstSeed) {
        // Seed baseline on first run so fresh installs never spam historical notifications
        return true;
      }

      const rawEvents: CloudflareStoreEvent[] = Array.isArray(data.events) ? data.events : [];
      const dedupedEvents: CloudflareStoreEvent[] = evolveEventBatch(
        rawEvents.filter((ev) => Boolean(ev && ev.id))
      ).sort((a, b) => Number(a.cursor || a.timestamp || 0) - Number(b.cursor || b.timestamp || 0));

      const highestPassiveCursor = dedupedEvents.reduce((maxCur, ev) => {
        if (isModalBackedEventKind(ev.kind)) return maxCur;
        const c = Number(ev.cursor || ev.timestamp || 0);
        return c > maxCur ? c : maxCur;
      }, 0);
      if (highestPassiveCursor > 0) {
        syncForegroundSeenCursorToEdge(uid, options?.email, highestPassiveCursor);
      }

      const clientRole = {
        isAdmin: Boolean(isAdmin || options?.isRealAdmin),
        isRealAdmin: Boolean(options?.isRealAdmin),
        email: options?.email || "",
        userCreatedAt: options?.userCreatedAt,
      };
      for (const ev of dedupedEvents) {
        handleIncomingCloudflareEvent(ev, uid, clientRole);
      }
      return true;
    } catch {
      return false;
    }
  })();

  IN_FLIGHT_PULLS.set(uid, runPull);
  try {
    return await runPull;
  } finally {
    if (IN_FLIGHT_PULLS.get(uid) === runPull) {
      IN_FLIGHT_PULLS.delete(uid);
    }
  }
}

/**
 * Maintains an instant real-time WebSocket connection to Cloudflare Durable Object `BuzzNotificationHub`
 * for <30ms server-pushed notifications with automatic exponential backoff reconnect AND seamless
 * fallback to fast foreground pull if the WebSocket upgrade is unavailable (e.g. pre-DO deploy or proxy).
 */
export function startCloudflareEventStream(
  uid: string,
  isAdmin: boolean,
  options?: CloudflareClientOptions
): () => void {
  if (!uid || typeof window === "undefined") {
    return () => {};
  }

  let closed = false;
  let ws: WebSocket | null = null;
  let wsConnected = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffMs = 2000;
  let consecutiveWsFailures = 0;

  const wsBaseUrl = CLOUDFLARE_EDGE_AI_URL.replace(/^http:\/\//i, "ws://").replace(
    /^https:\/\//i,
    "wss://"
  );

  const clearTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (pongTimeoutTimer) {
      clearTimeout(pongTimeoutTimer);
      pongTimeoutTimer = null;
    }
  };

  const connectWebSocket = () => {
    if (closed) return;
    if (typeof WebSocket === "undefined") return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (isNativeBackgrounded()) return;

    const { cursor: since, isFirstSeed } = getUnifiedEventCursor(uid);
    // Ensure initial baseline seed finishes before opening push stream, without ever tight-looping if offline
    if (isFirstSeed) {
      pullCloudflareEvents(uid, isAdmin, options)
        .then((seededOk) => {
          if (closed) return;
          const after = getUnifiedEventCursor(uid);
          if (seededOk && !after.isFirstSeed) {
            connectWebSocket();
          } else {
            // Seed local baseline so real-time WebSocket can open immediately instead of deadlocking on first install
            advanceUnifiedEventCursor(uid, Date.now());
            reconnectTimer = setTimeout(connectWebSocket, 1500);
          }
        })
        .catch(() => {
          if (!closed) {
            reconnectTimer = setTimeout(connectWebSocket, 4000);
          }
        });
      return;
    }

    try {
      const wsUrl = `${wsBaseUrl}/api/events/ws${buildQueryParams(uid, isAdmin, since, options)}`;
      const socket = new WebSocket(wsUrl);
      ws = socket;

      socket.onopen = () => {
        if (closed || isNativeBackgrounded()) {
          socket.close();
          return;
        }
        wsConnected = true;
        backoffMs = 2000;
        consecutiveWsFailures = 0;
        syncWebSocketHeartbeatToServiceWorker(Date.now());
        flushPendingCloudflareEvents().catch(() => {});

        if (pingTimer) clearInterval(pingTimer);
        if (pongTimeoutTimer) {
          clearTimeout(pongTimeoutTimer);
          pongTimeoutTimer = null;
        }
        pingTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            try {
              syncWebSocketHeartbeatToServiceWorker(Date.now());
              if (pongTimeoutTimer) clearTimeout(pongTimeoutTimer);
              pongTimeoutTimer = setTimeout(() => {
                // Half-open dead socket detected (no pong within 6s): close & pull immediately
                wsConnected = false;
                try {
                  socket.close();
                } catch {}
                pullCloudflareEvents(uid, isAdmin, options).catch(() => {});
              }, 6000);
              socket.send("ping");
            } catch {
              wsConnected = false;
            }
          }
        }, 25000);
      };

      socket.onmessage = (msgEvent) => {
        if (closed || isNativeBackgrounded()) return;
        if (pongTimeoutTimer) {
          clearTimeout(pongTimeoutTimer);
          pongTimeoutTimer = null;
        }
        try {
          const data = JSON.parse(String(msgEvent.data || "{}"));
          if (data?.type === "pong") {
            syncWebSocketHeartbeatToServiceWorker(Date.now());
            return;
          }
          if (data?.type === "connected") {
            const latest = Number(data.latestCursor || 0);
            if (latest > 0 && Number(data.missedCount || 0) === 0) {
              advanceUnifiedEventCursor(uid, latest);
            }
            return;
          }
          if (data?.type === "ack" && data.ack) {
            const ack = data.ack;
            const ackUid = String(ack.uid || "").trim();
            const ackEmail = normalizeAccountEmail(ack.email);
            const currentEmail = normalizeAccountEmail(options?.email);
            const isSameAccount =
              (ackUid && ackUid === uid) || (ackEmail && currentEmail && ackEmail === currentEmail);
            if (isSameAccount) {
              const seenCursor = Number(ack.seenCursor || 0);
              if (seenCursor > 0) {
                advanceUnifiedEventCursor(uid, seenCursor);
              }
              const keys = [
                ...(Array.isArray(ack.eventIds) ? ack.eventIds : []),
                ...(Array.isArray(ack.canonicalKeys) ? ack.canonicalKeys : []),
              ];
              if (String(ack.kind || "").trim().toLowerCase() !== "seen_cursor" || keys.length > 0) {
                recordLocalAccountAlertAck({
                  uid,
                  email: currentEmail,
                  kind: String(ack.kind || "stock"),
                  keys,
                  timestamp: Number(ack.timestamp) || Date.now(),
                });
              }
              if (typeof window !== "undefined") {
                window.dispatchEvent(
                  new CustomEvent("buzzAccountAlertAcknowledged", { detail: ack })
                );
              }
            }
            return;
          }
          if (data?.type === "event" && data.event) {
            handleIncomingCloudflareEvent(data.event as CloudflareStoreEvent, uid, {
              isAdmin: Boolean(isAdmin || options?.isRealAdmin),
              isRealAdmin: Boolean(options?.isRealAdmin),
              email: options?.email || "",
              userCreatedAt: options?.userCreatedAt,
            });
            return;
          }
        } catch {}
      };

      socket.onerror = () => {
        // Handled cleanly in onclose
      };

      socket.onclose = () => {
        if (ws === socket) {
          ws = null;
        }
        wsConnected = false;
        syncWebSocketHeartbeatToServiceWorker(0);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (pongTimeoutTimer) {
          clearTimeout(pongTimeoutTimer);
          pongTimeoutTimer = null;
        }
        if (closed || isNativeBackgrounded()) return;

        consecutiveWsFailures += 1;
        // If DO WebSocket isn't deployed yet, retry WS gently every 60s while fast pull handles delivery
        const delay = consecutiveWsFailures >= 3 ? 60000 : backoffMs;
        backoffMs = Math.min(30000, backoffMs * 2);
        reconnectTimer = setTimeout(connectWebSocket, delay);
      };
    } catch {
      wsConnected = false;
      if (!isNativeBackgrounded()) {
        reconnectTimer = setTimeout(connectWebSocket, 15000);
      }
    }
  };

  // Immediate catch-up + open real-time WebSocket
  pullCloudflareEvents(uid, isAdmin, options)
    .catch(() => {})
    .finally(() => {
      if (!closed && !isNativeBackgrounded()) connectWebSocket();
    });

  // Fallback pull loop runs ONLY while WebSocket is disconnected (zero extra traffic when WS is live)
  const fallbackPollId = setInterval(() => {
    if (closed || wsConnected) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    pullCloudflareEvents(uid, isAdmin, options).catch(() => {});
  }, 5000);

  const handleWakeReconnect = () => {
    if (closed) return;
    if (isNativeBackgrounded()) {
      clearTimers();
      if (ws) {
        try {
          ws.close();
        } catch {}
        ws = null;
      }
      wsConnected = false;
      return;
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    pullCloudflareEvents(uid, isAdmin, options).catch(() => {});
    if (!wsConnected && (!ws || ws.readyState === WebSocket.CLOSED)) {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      backoffMs = 2000;
      connectWebSocket();
    }
  };

  window.addEventListener("online", handleWakeReconnect);
  window.addEventListener("appResumed", handleWakeReconnect);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleWakeReconnect);
  }

  return () => {
    closed = true;
    wsConnected = false;
    clearTimers();
    clearInterval(fallbackPollId);
    window.removeEventListener("online", handleWakeReconnect);
    window.removeEventListener("appResumed", handleWakeReconnect);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleWakeReconnect);
    }
    if (ws) {
      try {
        ws.close();
      } catch {}
      ws = null;
    }
  };
}
