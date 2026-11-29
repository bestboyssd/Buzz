import { CLOUDFLARE_EDGE_AI_URL } from "./geminiApi";
import {
  getDeviceId,
  showLocalNotification,
  markNativeAlertHandled,
  wasNativeAlertHandled,
  getSharedNativeEventCursor,
  setSharedNativeEventCursor,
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
  | "buy_cost_reminder";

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
  sourceDeviceId?: string;
  productId?: string;
  productName?: string;
  stock?: number;
  timestamp?: number;
}

export interface CloudflareStoreEvent extends CloudflareStoreEventInput {
  id: string;
  cursor: number;
  canonicalKey: string;
  targetAudience: "all" | "admins" | "users";
  timestamp: number;
}

export interface CloudflareClientOptions {
  isRealAdmin?: boolean;
  email?: string;
}

const PENDING_PUBLISH_KEY = "buzz_cf_pending_events_v1";
const IN_MEMORY_SEEN_KEYS = new Map<string, number>();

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

function savePendingQueue(list: CloudflareStoreEventInput[]): void {
  try {
    if (list.length === 0) {
      localStorage.removeItem(PENDING_PUBLISH_KEY);
    } else {
      localStorage.setItem(PENDING_PUBLISH_KEY, JSON.stringify(list.slice(-40)));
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
  if (k === "stock_reminder" || k === "buy_cost_reminder" || k === "reminder") {
    return "reminder";
  }
  return "stock";
}

function getCursorStorageKey(uid: string): string {
  return `buzz_cf_last_cursor_${uid}`;
}

export function getUnifiedEventCursor(uid: string): { cursor: number; isFirstSeed: boolean } {
  let localVal: number | null = null;
  try {
    const raw = localStorage.getItem(getCursorStorageKey(uid));
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) {
        localVal = parsed;
      }
    }
  } catch {}

  const nativeVal = getSharedNativeEventCursor();
  if (localVal === null && nativeVal <= 0) {
    return { cursor: 0, isFirstSeed: true };
  }
  return {
    cursor: Math.max(localVal ?? 0, nativeVal),
    isFirstSeed: false,
  };
}

function syncCursorToServiceWorker(cursor: number, canonicalKey?: string): void {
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
        });
      })
      .catch(() => {});
  } catch {}
}

export function advanceUnifiedEventCursor(
  uid: string,
  nextCursor: number,
  canonicalKey?: string
): void {
  const safeCursor = Math.floor(Number(nextCursor) || 0);
  if (safeCursor <= 0 || !uid) return;
  try {
    const prev = Math.max(
      Number(localStorage.getItem(getCursorStorageKey(uid)) || 0),
      getSharedNativeEventCursor()
    );
    const merged = Math.max(prev, safeCursor);
    localStorage.setItem(getCursorStorageKey(uid), String(merged));
    setSharedNativeEventCursor(merged);
    syncCursorToServiceWorker(merged, canonicalKey);
  } catch {}
}

/**
 * Publishes one or more store events to the authoritative 24/7 Cloudflare Durable Object Notification Hub
 * so online devices receive them in <30ms over WebSocket and offline devices catch up immediately on reconnect.
 */
export async function publishCloudflareEvents(
  events: CloudflareStoreEventInput[]
): Promise<boolean> {
  if (!Array.isArray(events) || events.length === 0) return true;

  const deviceId = getDeviceId();
  const stamped = events.map((ev) => ({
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
  const pending = loadPendingQueue();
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
  items: Array<{ productId: string; productName: string; quantity: number; prevStock?: number }>;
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
 * Mirrors account governance updates (blocks, deletions, photo timestamps) to Cloudflare KV.
 */
export async function syncCloudflareAuthGovernance(payload: {
  blockedUids?: string[];
  blockedEmails?: string[];
  deletedUids?: Record<string, number>;
  deletedEmails?: Record<string, number>;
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

function handleIncomingCloudflareEvent(
  ev: CloudflareStoreEvent,
  uid: string
): void {
  if (!ev || !ev.id) return;
  const canonicalKey = String(ev.canonicalKey || ev.id).trim();
  const cursor = Number(ev.cursor || 0);
  if (cursor > 0) {
    advanceUnifiedEventCursor(uid, cursor, canonicalKey);
  }

  if (!isNotificationsEnabledForUser(uid)) return;

  const nativeKind = mapEventKindToNativeKind(ev.kind);
  const ts = Number(ev.timestamp || cursor || Date.now());
  const now = Date.now();
  const ttlMs = nativeKind === "stock" ? 180000 : 86400000;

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

  showLocalNotification(
    ev.title || "Buzz POS Alert",
    ev.body || "",
    "/pwa-192x192.png",
    canonicalKey
  ).catch(() => {});
}

function buildQueryParams(
  uid: string,
  isAdmin: boolean,
  since: number,
  options?: CloudflareClientOptions
): string {
  const isRealAdmin = Boolean(options?.isRealAdmin);
  const role = isRealAdmin ? "superadmin" : isAdmin ? "admin" : "user";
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
): Promise<void> {
  if (!uid) return;
  flushPendingCloudflareEvents().catch(() => {});

  const { cursor: since, isFirstSeed } = getUnifiedEventCursor(uid);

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
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (!data?.ok) return;

    const latestCursor = Math.max(
      since,
      Number(data.latestCursor || 0),
      isFirstSeed ? Number(data.serverTime || Date.now()) : 0
    );
    if (latestCursor > 0) {
      advanceUnifiedEventCursor(uid, latestCursor);
    }

    if (isFirstSeed) {
      // Seed baseline on first run so fresh installs never spam historical notifications
      return;
    }

    const events: CloudflareStoreEvent[] = Array.isArray(data.events) ? data.events : [];
    for (const ev of events) {
      handleIncomingCloudflareEvent(ev, uid);
    }
  } catch {}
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
  };

  const connectWebSocket = () => {
    if (closed) return;
    if (typeof WebSocket === "undefined") return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    const { cursor: since, isFirstSeed } = getUnifiedEventCursor(uid);
    // Ensure initial baseline seed finishes before opening push stream
    if (isFirstSeed) {
      pullCloudflareEvents(uid, isAdmin, options)
        .then(() => {
          if (!closed) connectWebSocket();
        })
        .catch(() => {
          if (!closed) {
            reconnectTimer = setTimeout(connectWebSocket, 3000);
          }
        });
      return;
    }

    try {
      const wsUrl = `${wsBaseUrl}/api/events/ws${buildQueryParams(uid, isAdmin, since, options)}`;
      const socket = new WebSocket(wsUrl);
      ws = socket;

      socket.onopen = () => {
        if (closed) {
          socket.close();
          return;
        }
        wsConnected = true;
        backoffMs = 2000;
        consecutiveWsFailures = 0;
        flushPendingCloudflareEvents().catch(() => {});

        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            try {
              socket.send("ping");
            } catch {}
          }
        }, 25000);
      };

      socket.onmessage = (msgEvent) => {
        if (closed) return;
        try {
          const data = JSON.parse(String(msgEvent.data || "{}"));
          if (data?.type === "connected") {
            const latest = Number(data.latestCursor || 0);
            if (latest > 0 && Number(data.missedCount || 0) === 0) {
              advanceUnifiedEventCursor(uid, latest);
            }
            return;
          }
          if (data?.type === "event" && data.event) {
            handleIncomingCloudflareEvent(data.event as CloudflareStoreEvent, uid);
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
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (closed) return;

        consecutiveWsFailures += 1;
        // If DO WebSocket isn't deployed yet, retry WS gently every 60s while fast pull handles delivery
        const delay = consecutiveWsFailures >= 3 ? 60000 : backoffMs;
        backoffMs = Math.min(30000, backoffMs * 2);
        reconnectTimer = setTimeout(connectWebSocket, delay);
      };
    } catch {
      wsConnected = false;
      reconnectTimer = setTimeout(connectWebSocket, 15000);
    }
  };

  // Immediate catch-up + open real-time WebSocket
  pullCloudflareEvents(uid, isAdmin, options)
    .catch(() => {})
    .finally(() => {
      if (!closed) connectWebSocket();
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
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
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

  return () => {
    closed = true;
    wsConnected = false;
    clearTimers();
    clearInterval(fallbackPollId);
    window.removeEventListener("online", handleWakeReconnect);
    window.removeEventListener("appResumed", handleWakeReconnect);
    if (ws) {
      try {
        ws.close();
      } catch {}
      ws = null;
    }
  };
}
