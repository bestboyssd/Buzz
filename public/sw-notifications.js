// Authoritative Server-Side Background Notification Service Worker for Buzz POS
// Pulls exclusively from the 24/7 Cloudflare Notification Hub (/api/events/pull) using
// unified monotonic cursors & canonical keys so Web/PWA background alerts are instant and never doubled.

const SW_STATE_CACHE = "buzz-sw-notif-state-v2";
const SW_STATE_URL = "/__buzz_sw_notif_state_v2__.json";
const CLOUDFLARE_EVENTS_PULL_URL = "https://buzz-ai.dassusuman2009.workers.dev/api/events/pull";

let notifConfig = null;
let lastCursor = 0;
let lastActiveTabWsAt = 0;
const swNotifiedKeys = new Set();

async function saveStateToCache() {
  try {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(SW_STATE_CACHE);
    const payload = {
      notifConfig,
      lastCursor,
      lastActiveTabWsAt,
      notifiedKeys: Array.from(swNotifiedKeys).slice(-400),
      savedAt: Date.now(),
    };
    await cache.put(
      SW_STATE_URL,
      new Response(JSON.stringify(payload), {
        headers: { "Content-Type": "application/json" },
      })
    );
  } catch {
    // Ignore CacheStorage errors
  }
}

async function restoreStateFromCache() {
  if (notifConfig) return notifConfig;
  try {
    if (typeof caches === "undefined") return null;
    const cache = await caches.open(SW_STATE_CACHE);
    const resp = await cache.match(SW_STATE_URL);
    if (!resp) return null;
    const data = await resp.json();
    if (data && data.notifConfig) {
      notifConfig = data.notifConfig;
    }
    if (data && Number(data.lastCursor) > lastCursor) {
      lastCursor = Number(data.lastCursor);
    }
    if (data && Number(data.lastActiveTabWsAt) > 0) {
      lastActiveTabWsAt = Number(data.lastActiveTabWsAt);
    }
    if (data && Array.isArray(data.notifiedKeys)) {
      data.notifiedKeys.forEach((k) => swNotifiedKeys.add(String(k)));
    }
    return notifConfig;
  } catch {
    return null;
  }
}

async function showSwNotification(title, body, canonicalKey, slotKey) {
  const dedupeId = String(canonicalKey || "").trim();
  const tag = String(slotKey || dedupeId).trim();
  if (!dedupeId || swNotifiedKeys.has(dedupeId)) return;
  swNotifiedKeys.add(dedupeId);
  await saveStateToCache();
  try {
    await self.registration.showNotification(title || "Buzz POS Alert", {
      body: body || "",
      icon: "/pwa-192x192.png",
      badge: "/pwa-192x192.png",
      tag,
      renotify: Boolean(slotKey && slotKey !== dedupeId),
      vibrate: [180, 80, 180],
      data: { url: "/", tag: dedupeId, timestamp: Date.now() },
    });
  } catch {
    // Ignore permission errors if revoked
  }
}

async function checkBackgroundNotifications() {
  const cfg = notifConfig || (await restoreStateFromCache());
  if (!cfg || !cfg.userUid || cfg.notificationsEnabled === false) return;

  // When any visible window OR an open tab's live WebSocket (within 35s) is active, let the open client own delivery
  try {
    const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const hasVisibleClient = clientList.some((c) => c.visibilityState === "visible");
    if (hasVisibleClient) return;
    if (clientList.length > 0 && lastActiveTabWsAt > 0 && Date.now() - lastActiveTabWsAt < 35000) {
      return;
    }
  } catch {}

  const uid = String(cfg.userUid || "").trim();
  const email = String(cfg.userEmail || "").trim().toLowerCase();
  const deviceId = String(cfg.deviceId || "").trim();
  const isRealAdmin = Boolean(cfg.isRealAdmin);
  const role = isRealAdmin ? "superadmin" : "user";
  const shouldSeedOnly = lastCursor <= 0;

  try {
    const url =
      `${CLOUDFLARE_EVENTS_PULL_URL}` +
      `?since=${encodeURIComponent(String(Math.max(0, lastCursor)))}` +
      `&uid=${encodeURIComponent(uid)}` +
      `&email=${encodeURIComponent(email)}` +
      `&role=${encodeURIComponent(role)}` +
      `&isRealAdmin=${isRealAdmin ? "true" : "false"}` +
      `&deviceId=${encodeURIComponent(deviceId)}`;

    const res = await fetch(url, { method: "GET", cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) return;

    const latestCursor = Number(data.latestCursor || 0);
    const serverTime = Number(data.serverTime || Date.now());

    if (shouldSeedOnly) {
      lastCursor = latestCursor > 0 ? latestCursor : serverTime;
      await saveStateToCache();
      return;
    }

    const now = Date.now();
    const rawEvents = Array.isArray(data.events) ? data.events : [];
    const latestStockIdxByPid = new Map();
    const latestExpiryIdxByBatch = new Map();
    const oosPids = new Set();

    for (let i = 0; i < rawEvents.length; i++) {
      const e = rawEvents[i];
      if (!e) continue;
      const k = String(e.kind || "stock").trim().toLowerCase();
      const pid = String(e.productId || e.productName || "").trim().toLowerCase();
      if (k === "stock" && pid) {
        latestStockIdxByPid.set(pid, i);
        const sev = String(e.severity || "").trim().toLowerCase();
        if (sev === "out_of_stock" || (e.stock !== undefined && Number(e.stock) <= 0)) {
          oosPids.add(pid);
        } else {
          oosPids.delete(pid);
        }
      } else if (k === "expiry_reminder" && pid) {
        const bk = `${pid}::${String(e.batchId || "").trim().toLowerCase()}`;
        latestExpiryIdxByBatch.set(bk, i);
      }
    }

    let maxSeen = Math.max(lastCursor, latestCursor);
    for (let i = 0; i < rawEvents.length; i++) {
      const ev = rawEvents[i];
      if (!ev || !ev.id) continue;
      const evCursor = Number(ev.cursor || 0);
      if (evCursor > maxSeen) maxSeen = evCursor;

      const evTs = Number(ev.timestamp || evCursor || 0);
      // Strictly ignore events older than 24 hours (1 day)
      if (!evTs || now - evTs >= 24 * 60 * 60 * 1000) continue;

      // Client-side defense-in-depth: strictly enforce role/audience boundaries
      const kind = String(ev.kind || "stock").trim().toLowerCase();
      const pidKey = String(ev.productId || ev.productName || "").trim().toLowerCase();
      if (kind === "stock" && pidKey && latestStockIdxByPid.get(pidKey) !== i) {
        swNotifiedKeys.add(String(ev.id));
        continue;
      }
      if (kind === "expiry_reminder" && pidKey) {
        if (oosPids.has(pidKey)) {
          swNotifiedKeys.add(String(ev.id));
          continue;
        }
        const bk = `${pidKey}::${String(ev.batchId || "").trim().toLowerCase()}`;
        if (latestExpiryIdxByBatch.get(bk) !== i) {
          swNotifiedKeys.add(String(ev.id));
          continue;
        }
      }
      const evId = String(ev.id || "").trim().toLowerCase();
      const canonical = String(ev.canonicalKey || "").trim().toLowerCase();
      const targetAudience = String(ev.targetAudience || "all").trim().toLowerCase();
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
        canonical.startsWith("digest_") ||
        canonical.startsWith("daily_digest_") ||
        canonical.startsWith("security_") ||
        canonical.startsWith("unset_buy_cost_") ||
        canonical.startsWith("buy_cost_set_") ||
        canonical.startsWith("expiry_") ||
        canonical.startsWith("backup_") ||
        canonical.startsWith("offline_conflict_") ||
        canonical.startsWith("conflict_") ||
        canonical.startsWith("account_governance_");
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
      if (realAdminsOnly && !isRealAdmin) continue;
      if (!isRealAdmin) {
        const isAllowedStockAlert =
          (kind === "stock" || kind === "stock_reminder") && targetAudience !== "admins";
        const isAllowedBroadcast =
          kind === "broadcast" && (targetAudience === "all" || targetAudience === "users");
        if (!isAllowedStockAlert && !isAllowedBroadcast) continue;
      }
      if (targetAudience === "admins" && !isRealAdmin) continue;
      if (targetAudience === "users" && isRealAdmin) continue;
      if (kind === "security") {
        if (uid && ev.sourceUid && ev.sourceUid === uid) continue;
        if (email && ev.sourceEmail && String(ev.sourceEmail).toLowerCase() === email) continue;
        if (deviceId && ev.sourceDeviceId && ev.sourceDeviceId === deviceId) continue;
      }

      if (kind === "broadcast" || ev.excludeOriginator === true) {
        if (deviceId && ev.sourceDeviceId) {
          if (ev.sourceDeviceId === deviceId) continue;
        } else if (uid && ev.sourceUid && ev.sourceUid === uid) {
          continue;
        }
      }

      const canonicalKey = String(ev.canonicalKey || ev.id).trim();
      if (!canonicalKey || swNotifiedKeys.has(canonicalKey) || swNotifiedKeys.has(String(ev.id))) {
        continue;
      }
      swNotifiedKeys.add(String(ev.id));
      const rawPid = String(ev.productId || "").trim();
      const rawBid = String(ev.batchId || "").trim();
      const slotKey =
        kind === "stock" && rawPid
          ? `slot_stock_${rawPid}`
          : kind === "expiry_reminder" && rawPid && rawBid
          ? `slot_expiry_${rawPid}_${rawBid}`
          : canonicalKey;
      await showSwNotification(ev.title || "Buzz POS Alert", ev.body || "", canonicalKey, slotKey);
    }

    if (maxSeen > lastCursor) {
      lastCursor = maxSeen;
      await saveStateToCache();
    }
  } catch {
    // Offline or network transient error — next wakeup catches up cleanly from lastCursor
  }
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "SET_NOTIFICATION_CONTEXT") {
    const prevUid = notifConfig?.userUid || "";
    notifConfig = data.payload || null;
    if (notifConfig) {
      const incomingCursor = Number(notifConfig.lastCursor || 0);
      if (notifConfig.userUid && notifConfig.userUid !== prevUid) {
        lastCursor = incomingCursor > 0 ? incomingCursor : Date.now();
        swNotifiedKeys.clear();
      } else if (incomingCursor > lastCursor) {
        lastCursor = incomingCursor;
      }
    }
    event.waitUntil(saveStateToCache());
  } else if (data.type === "SYNC_EVENT_CURSOR") {
    const incomingCursor = Number(data.cursor || 0);
    if (incomingCursor > lastCursor) {
      lastCursor = incomingCursor;
    }
    if (data.canonicalKey) {
      swNotifiedKeys.add(String(data.canonicalKey));
    }
    if (Array.isArray(data.handledKeys)) {
      for (const hk of data.handledKeys) {
        if (hk) swNotifiedKeys.add(String(hk));
      }
    }
    if (typeof data.wsActiveAt === "number") {
      lastActiveTabWsAt = data.wsActiveAt;
    }
    event.waitUntil(saveStateToCache());
  } else if (data.type === "WS_ACTIVE_HEARTBEAT") {
    lastActiveTabWsAt = Number(data.ts || 0);
    event.waitUntil(saveStateToCache());
  } else if (data.type === "CLEAR_NOTIFICATION_CONTEXT") {
    notifConfig = null;
    lastCursor = 0;
    lastActiveTabWsAt = 0;
    swNotifiedKeys.clear();
    event.waitUntil(saveStateToCache());
  } else if (data.type === "CHECK_NOTIFICATIONS_NOW") {
    event.waitUntil(checkBackgroundNotifications());
  }
});

self.addEventListener("periodicsync", (event) => {
  if (event.tag === "buzz-pos-bg-notifications") {
    event.waitUntil(checkBackgroundNotifications());
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === "buzz-pos-bg-notifications") {
    event.waitUntil(checkBackgroundNotifications());
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow("/");
      }
    })
  );
});
