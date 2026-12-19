/**
 * Buzz AI & 24/7 Edge Operations Server — Cloudflare Worker
 * Live URL: https://buzz-ai.dassusuman2009.workers.dev
 *
 * Bindings / Secrets:
 *   env.GEMINI_API_KEY         — Google Gemini API key secret (REQUIRED; ONLY uses gemini-3.5-flash-lite)
 *   env.BUZZ_EVENTS_KV         — Cloudflare KV (Auth governance, atomic stock state, nightly backups, event fallback)
 *   env.BUZZ_NOTIFICATION_HUB  — Cloudflare Durable Object (Authoritative real-time Notification Hub + WebSocket push)
 *
 * Cron Triggers:
 *   "30 18 * * *"              — 12:00 AM IST daily shift close: automated Firestore snapshot backup + Daily Store Digest
 *   "30 3 * * *"               — 9:00 AM IST daily morning reminders: Out-of-Stock / Low-Stock & Missing Buy-Cost alerts
 *
 * Endpoints:
 *   GET  /api/health
 *   POST /api/gemini/chat
 *   POST /api/gemini/chat-stream
 *   POST /api/gemini/transcribe
 *   POST /api/gemini/analyze-media
 *   POST /api/gemini/clear-chat
 *   GET  /api/avatar-proxy
 *   GET  /api/events/ws                 (Real-time WebSocket push from Durable Object BuzzNotificationHub)
 *   POST /api/events/publish            (Authoritative Server Notification Hub publish + canonical dedupe)
 *   GET  /api/events/pull               (Instant offline-to-online catch-up queue by monotonic cursor)
 *   GET  /api/events/stream             (Live SSE push stream for online devices)
 *   POST /api/events/run-daily-reminders (Trigger server-side daily stock & missing buy-cost reminders)
 *   POST /api/pos/atomic-checkout       (Server-authoritative stock deduction & automatic threshold alert publish)
 *   GET  /api/releases/latest           (Edge-cached GitHub release check, 60s TTL)
 *   GET  /api/github/apk-download       (Resumable HTTP Range APK proxy on Cloudflare CDN)
 *   GET  /api/auth/status               (Edge account governance & lockout mirror)
 *   POST /api/auth/status               (Update edge governance mirror)
 *   GET  /api/backups/list              (List last 30 automated nightly cloud backups)
 *   GET  /api/backups/download          (Download a nightly backup JSON snapshot by ?date=YYYY-MM-DD)
 *   POST /api/backups/run-now           (Trigger an immediate cloud backup + optional digest)
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Range, x-user-uid, x-user-email",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Disposition, Content-Type",
  "Access-Control-Max-Age": "86400",
  "X-Content-Type-Options": "nosniff",
};

// MANDATORY SINGLE-MODEL POLICY (v1.3.8):
// Cloudflare Worker MUST use ONLY Gemini 3.5 Flash-Lite for ALL text/chat/stream/transcribe/vision endpoints.
const CLOUDFLARE_GEMINI_MODEL = "gemini-3.5-flash-lite";
// Dedicated neural voice output model used exclusively for POST /api/gemini/tts ("Listen" button)
const CLOUDFLARE_TTS_MODEL = "gemini-3.8-flash-lite-tts";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

// Only English (Latin), Bengali (\u0980-\u09FF), and Hindi Devanagari (\u0900-\u097F)
// scripts are allowed for voice transcription. Explicitly block Punjabi (Gurmukhi
// \u0A00-\u0A7F and Shahmukhi/Urdu \u0600-\u06FF) and all other disallowed scripts.
const DISALLOWED_TRANSCRIPT_SCRIPT_RE =
  /[\u0A00-\u0A7F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0D80-\u0EFF\u0E00-\u0FFF\u1000-\u10FF\u1780-\u17FF\u0370-\u05FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

function hasDisallowedTranscriptScript(text) {
  return DISALLOWED_TRANSCRIPT_SCRIPT_RE.test(String(text || ""));
}

function getGeminiApiKey(env) {
  return String(env?.GEMINI_API_KEY || "").trim();
}

const VALID_ACTION_TYPES = new Set([
  "ADD_EXPENSE",
  "DELETE_EXPENSE",
  "ADD_PRODUCT",
  "UPDATE_STOCK",
  "UPDATE_PRICE",
  "DELETE_PRODUCT",
  "UPDATE_BILL",
  "DELETE_BILL",
  "UPDATE_PRODUCT_IMAGE",
  "PURGE_STORE_DATA",
  "ADD_TRANSACTION",
  "UPDATE_ROLE",
]);

const EVENTS_KV_KEY = "events:ring_v2";
const DO_STATE_KEY = "hub_state_v2";
const STOCK_STATE_KV_KEY = "pos:stock_state_v1";
const STORE_PRODUCTS_KV_KEY = "store:products_snapshot_v1";
const STORE_BILLS_KV_KEY = "store:bills_snapshot_v1";
const STORE_COSTS_KV_KEY = "store:costs_snapshot_v1";
const GOVERNANCE_KV_KEY = "auth:governance_v1";
const BACKUP_INDEX_KV_KEY = "backups:index_v1";
const MAX_EVENTS_BUFFER = 300;
const EVENT_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours (1 day auto-expiry)
const STOCK_DEDUPE_WINDOW_MS = 3 * 60 * 1000; // 3 minutes for stock transitions
const LONG_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours for broadcasts, security, conflicts, digests, reminders

const FIRESTORE_PROJECT_ID = "tidy-byte-g5xj8";
const FIRESTORE_DB_ID = "ai-studio-remixbuzzv111-8ceddc6a-4499-4e60-a805-dedb47b5266b";
const FIRESTORE_API_KEY = "AIzaSyBhbO3om_V-n5RJ471DtuPNAvoUkElIjz4";
const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/${FIRESTORE_DB_ID}/documents`;

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

// ============================================================================
// 1. AUTHORITATIVE SERVER-SIDE NOTIFICATION HUB (DURABLE OBJECT + KV FALLBACK)
// ============================================================================

export function getDedupeWindowMs(kind) {
  const k = String(kind || "stock").trim().toLowerCase();
  return k === "stock" ? STOCK_DEDUPE_WINDOW_MS : LONG_DEDUPE_WINDOW_MS;
}

export function buildCanonicalKey(kind, item = {}, fallbackId = "") {
  const k = String(kind || "stock").trim().toLowerCase();
  const explicit = String(item.canonicalKey || "").trim();
  const ts = Number(item.timestamp) > 0 ? Number(item.timestamp) : Date.now();

  if (k === "stock") {
    const productId = String(item.productId || "").trim();
    if (productId) {
      const severity = String(item.severity || "low_stock").trim().toLowerCase();
      const stockVal = Math.floor(Math.max(0, Number(item.stock ?? 0) || 0));
      return `stock_canonical_${severity}_${productId}_${stockVal}`;
    }
    return explicit || fallbackId;
  }

  if (k === "broadcast") {
    if (explicit.startsWith("admin_broadcast_")) return explicit;
    if (explicit.startsWith("broadcast_")) {
      return `admin_${explicit}`;
    }
    return `admin_broadcast_${ts}`;
  }

  if (k === "security") {
    if (explicit.startsWith("security_alert_")) return explicit;
    const rawId = explicit || String(item.id || "").trim() || fallbackId;
    return rawId.startsWith("security_alert_") ? rawId : `security_alert_${rawId}`;
  }

  if (k === "conflict") {
    if (explicit.startsWith("offline_conflict_")) return explicit;
    const rawId = explicit || String(item.id || "").trim() || fallbackId;
    return rawId.startsWith("offline_conflict_") ? rawId : `offline_conflict_${rawId}`;
  }

  if (k === "digest") {
    if (explicit.startsWith("daily_digest_")) return explicit;
    return explicit || `daily_digest_${getIstDateIso(ts)}`;
  }

  if (k === "stock_reminder") {
    if (explicit.startsWith("daily_stock_reminder_")) return explicit;
    return explicit || `daily_stock_reminder_${getIstDateIso(ts)}`;
  }

  if (k === "buy_cost_reminder") {
    if (explicit.startsWith("unset_buy_cost_")) return explicit;
    return explicit || `unset_buy_cost_${getIstDateIso(ts)}`;
  }

  if (k === "buy_cost_set") {
    if (explicit.startsWith("buy_cost_set_")) return explicit;
    const pid = String(item.productId || item.id || ts).trim();
    return explicit || `buy_cost_set_${pid}_${ts}`;
  }

  if (k === "expiry_reminder") {
    if (explicit.startsWith("expiry_")) return explicit;
    const pid = String(item.productId || item.id || "batch").trim();
    return explicit || `expiry_${pid}_${getIstDateIso(ts)}`;
  }

  return explicit || fallbackId;
}

export function normalizeServerEvent(item, now = Date.now()) {
  if (!item || typeof item !== "object") return null;
  const title = String(item.title || "").trim();
  const body = String(item.body || "").trim();
  if (!title && !body) return null;

  const rawKind = String(item.kind || "stock").trim().toLowerCase();
  const kind = rawKind || "stock";
  const severity = String(item.severity || "normal").trim().toLowerCase();
  const ts = Number(item.timestamp) > 0 ? Number(item.timestamp) : now;
  const fallbackId = `${kind}_${ts}_${Math.random().toString(36).slice(2, 10)}`;
  const id = String(item.id || fallbackId).trim() || fallbackId;
  const canonicalKey = buildCanonicalKey(kind, { ...item, timestamp: ts }, id);

  const audienceRaw = String(item.targetAudience || "").trim().toLowerCase();
  let targetAudience = "all";
  if (audienceRaw === "admins" || audienceRaw === "users" || audienceRaw === "all") {
    targetAudience = audienceRaw;
  }

  const realAdminsOnly =
    item.realAdminsOnly === true ||
    kind === "digest" ||
    kind === "backup" ||
    kind === "security" ||
    kind === "buy_cost_reminder" ||
    kind === "buy_cost_set" ||
    kind === "expiry_reminder" ||
    kind === "conflict" ||
    kind === "account_governance";
  if (realAdminsOnly) {
    targetAudience = "admins";
  }

  const excludeOriginator =
    typeof item.excludeOriginator === "boolean"
      ? item.excludeOriginator
      : kind === "security" || kind === "broadcast" || kind === "buy_cost_set";

  const formattedTitle =
    kind === "broadcast" && title && !title.startsWith("🔔")
      ? `🔔 ${title}`
      : title || "Buzz POS Alert";

  return {
    id,
    kind,
    severity,
    title: formattedTitle,
    body,
    canonicalKey,
    targetAudience,
    realAdminsOnly,
    targetUid: String(item.targetUid || "").trim(),
    excludeOriginator,
    sourceUid: String(item.sourceUid || "").trim(),
    sourceEmail: String(item.sourceEmail || "").trim().toLowerCase(),
    ...(item.sourceName ? { sourceName: String(item.sourceName).trim() } : {}),
    sourceDeviceId: String(item.sourceDeviceId || "").trim(),
    productId: item.productId ? String(item.productId).trim() : undefined,
    productName: item.productName ? String(item.productName).trim() : undefined,
    stock: item.stock !== undefined ? Math.max(0, Number(item.stock) || 0) : undefined,
    timestamp: ts,
    acknowledgedByUids: Array.isArray(item.acknowledgedByUids)
      ? Array.from(new Set(item.acknowledgedByUids.map((x) => String(x || "").trim()).filter(Boolean)))
      : [],
    acknowledgedByEmails: Array.isArray(item.acknowledgedByEmails)
      ? Array.from(
          new Set(item.acknowledgedByEmails.map((x) => String(x || "").trim().toLowerCase()).filter(Boolean))
        )
      : [],
  };
}

function getStockSeverityRank(ev) {
  const sev = String(ev?.severity || "").trim().toLowerCase();
  if (sev === "out_of_stock") return 3;
  if (sev === "critical_low") return 2;
  if (sev === "low_stock") return 1;
  if (ev?.stock !== undefined && ev?.stock !== null) {
    const s = Math.max(0, Number(ev.stock) || 0);
    if (s <= 0) return 3;
    if (s <= 3) return 2;
  }
  return 1;
}

export function appendEventsToState(store, rawInputs, now = Date.now()) {
  const inputs = Array.isArray(rawInputs) ? rawInputs : [rawInputs];
  const currentEvents = Array.isArray(store?.events) ? [...store.events] : [];
  const currentAccountAcks =
    store?.accountAcks && typeof store.accountAcks === "object" ? { ...store.accountAcks } : {};
  let cursor = Math.max(Number(store?.lastCursor || 0), now - 1);
  const added = [];
  const duplicatesSkipped = [];

  for (const rawItem of inputs) {
    const normalized = normalizeServerEvent(rawItem, now);
    if (!normalized) continue;
    if (normalized.productId) {
      normalized.batchId = rawItem?.batchId ? String(rawItem.batchId).trim() : normalized.batchId;
    } else if (rawItem?.batchId) {
      normalized.batchId = String(rawItem.batchId).trim();
    }

    const dedupeWindowMs = getDedupeWindowMs(normalized.kind);
    const isDuplicate = currentEvents.some((existing) => {
      if (!existing) return false;
      if (existing.id === normalized.id) return true;
      if (
        normalized.canonicalKey &&
        existing.canonicalKey &&
        existing.canonicalKey === normalized.canonicalKey &&
        Math.abs(now - Number(existing.timestamp || existing.cursor || 0)) < dedupeWindowMs
      ) {
        return true;
      }
      return false;
    });

    if (isDuplicate) {
      duplicatesSkipped.push(normalized.canonicalKey);
      continue;
    }

    // Evolving stock notifications: keep only the latest/highest evolved state per product,
    // reject out-of-order stale lower-severity drops, and clear superseded expiry alerts on Out-of-Stock.
    if (normalized.kind === "stock" && normalized.productId) {
      const targetPid = String(normalized.productId).trim();
      const incomingRank = getStockSeverityRank(normalized);
      const staleLowerOrder = currentEvents.some((existing) => {
        if (!existing || String(existing.kind || "stock") !== "stock") return false;
        if (String(existing.productId || "").trim() !== targetPid) return false;
        const exTs = Number(existing.timestamp || 0);
        if (exTs > normalized.timestamp) return true;
        if (Math.abs(exTs - normalized.timestamp) <= 15000 && getStockSeverityRank(existing) > incomingRank) {
          return true;
        }
        return false;
      });
      if (staleLowerOrder) {
        duplicatesSkipped.push(normalized.canonicalKey);
        continue;
      }

      const isNowOutOfStock =
        normalized.severity === "out_of_stock" ||
        (normalized.stock !== undefined && Number(normalized.stock) <= 0);

      for (let i = currentEvents.length - 1; i >= 0; i--) {
        const existing = currentEvents[i];
        if (!existing || String(existing.productId || "").trim() !== targetPid) continue;
        const exKind = String(existing.kind || "stock").trim().toLowerCase();
        if (exKind === "stock" || (isNowOutOfStock && exKind === "expiry_reminder")) {
          currentEvents.splice(i, 1);
        }
      }
      for (let i = added.length - 1; i >= 0; i--) {
        const existingAdded = added[i];
        if (!existingAdded || String(existingAdded.productId || "").trim() !== targetPid) continue;
        const exKind = String(existingAdded.kind || "stock").trim().toLowerCase();
        if (exKind === "stock" || (isNowOutOfStock && exKind === "expiry_reminder")) {
          added.splice(i, 1);
        }
      }
    }

    // Expiry alerts cannot stay/emit for products that already evolved to Out-of-Stock,
    // and each (productId, batchId) evolves cleanly to its latest stage.
    if (normalized.kind === "expiry_reminder" && normalized.productId) {
      const targetPid = String(normalized.productId).trim();
      const targetBatch = String(normalized.batchId || "").trim();
      const alreadyOos = currentEvents.some(
        (existing) =>
          existing &&
          String(existing.kind || "stock").trim().toLowerCase() === "stock" &&
          String(existing.productId || "").trim() === targetPid &&
          (existing.severity === "out_of_stock" || (existing.stock !== undefined && Number(existing.stock) <= 0)) &&
          now - Number(existing.timestamp || existing.cursor || 0) < EVENT_RETENTION_MS
      );
      if (alreadyOos) {
        duplicatesSkipped.push(normalized.canonicalKey);
        continue;
      }
      for (let i = currentEvents.length - 1; i >= 0; i--) {
        const existing = currentEvents[i];
        if (!existing || String(existing.kind || "").trim().toLowerCase() !== "expiry_reminder") continue;
        if (String(existing.productId || "").trim() !== targetPid) continue;
        if (!targetBatch || !existing.batchId || String(existing.batchId).trim() === targetBatch) {
          currentEvents.splice(i, 1);
        }
      }
      for (let i = added.length - 1; i >= 0; i--) {
        const existingAdded = added[i];
        if (!existingAdded || String(existingAdded.kind || "").trim().toLowerCase() !== "expiry_reminder") continue;
        if (String(existingAdded.productId || "").trim() !== targetPid) continue;
        if (!targetBatch || !existingAdded.batchId || String(existingAdded.batchId).trim() === targetBatch) {
          added.splice(i, 1);
        }
      }
    }

    cursor = Math.max(cursor + 1, now);
    const ev = { ...normalized, cursor };
    currentEvents.push(ev);
    added.push(ev);
  }

  const cutoff = now - EVENT_RETENTION_MS;
  const trimmed = currentEvents
    .filter((e) => e && Number(e.timestamp || e.cursor || 0) > cutoff)
    .slice(-MAX_EVENTS_BUFFER);

  const latestCursor = Math.max(
    Number(store?.lastCursor || 0),
    cursor,
    trimmed.reduce((m, e) => Math.max(m, Number(e?.cursor || 0)), 0)
  );

  return {
    nextStore: {
      lastCursor: latestCursor,
      events: trimmed,
      accountAcks: currentAccountAcks,
    },
    added,
    duplicatesSkipped,
    latestCursor,
    totalBuffered: trimmed.length,
  };
}

/**
 * Records a per-account alert acknowledgment (by UID and/or normalized email) so that once an account
 * confirms/acknowledges an alert on 1 device (PC or Phone 1), all other devices of that SAME account
 * (PC + Phone 1 + Phone 2) will not receive or re-display it, while other accounts remain unaffected.
 */
export function acknowledgeEventsInState(store, ackPayload = {}, now = Date.now()) {
  const uid = String(ackPayload.uid || "").trim();
  const email = String(ackPayload.email || "").trim().toLowerCase();
  if (!uid && !email) {
    return {
      nextStore: store || { lastCursor: 0, events: [], accountAcks: {} },
      acknowledgedCount: 0,
      ackRecord: null,
    };
  }

  const kind = String(ackPayload.kind || "").trim().toLowerCase();
  const ts = Number(ackPayload.timestamp) > 0 ? Number(ackPayload.timestamp) : now;
  const seenCursor = Math.floor(Math.max(0, Number(ackPayload.seenCursor || 0) || 0));
  const eventIds = Array.from(
    new Set(
      [
        ...(ackPayload.eventId ? [ackPayload.eventId] : []),
        ...(Array.isArray(ackPayload.eventIds) ? ackPayload.eventIds : []),
      ]
        .map((x) => String(x || "").trim())
        .filter(Boolean)
    )
  );
  const canonicalKeys = Array.from(
    new Set(
      [
        ...(ackPayload.canonicalKey ? [ackPayload.canonicalKey] : []),
        ...(Array.isArray(ackPayload.canonicalKeys) ? ackPayload.canonicalKeys : []),
      ]
        .map((x) => String(x || "").trim())
        .filter(Boolean)
    )
  );
  const idSet = new Set(eventIds.map((x) => x.toLowerCase()));
  const keySet = new Set(canonicalKeys.map((x) => x.toLowerCase()));

  let acknowledgedCount = 0;
  const currentEvents = Array.isArray(store?.events) ? store.events : [];
  const nextEvents = currentEvents.map((ev) => {
    if (!ev) return ev;
    const evId = String(ev.id || "").trim().toLowerCase();
    const evKey = String(ev.canonicalKey || "").trim().toLowerCase();
    const evKind = String(ev.kind || "stock").trim().toLowerCase();
    const evTs = Number(ev.timestamp || ev.cursor || 0);

    const matchesIdOrKey =
      (evId && (idSet.has(evId) || keySet.has(evId))) ||
      (evKey && (keySet.has(evKey) || idSet.has(evKey)));
    const matchesKindWatermark =
      Boolean(kind) &&
      evKind === kind &&
      (kind === "broadcast" || kind === "security" || kind === "buy_cost_reminder") &&
      evTs > 0 &&
      evTs <= ts;

    if (!matchesIdOrKey && !matchesKindWatermark) {
      return ev;
    }

    acknowledgedCount++;
    const nextUids = Array.from(
      new Set([...(Array.isArray(ev.acknowledgedByUids) ? ev.acknowledgedByUids : []), ...(uid ? [uid] : [])])
    );
    const nextEmails = Array.from(
      new Set([
        ...(Array.isArray(ev.acknowledgedByEmails) ? ev.acknowledgedByEmails : []),
        ...(email ? [email] : []),
      ])
    );
    return {
      ...ev,
      acknowledgedByUids: nextUids,
      acknowledgedByEmails: nextEmails,
    };
  });

  const nextAccountAcks =
    store?.accountAcks && typeof store.accountAcks === "object" ? { ...store.accountAcks } : {};
  const accountIdentities = [
    ...(email ? [`email:${email}`] : []),
    ...(uid ? [`uid:${uid}`] : []),
  ];

  for (const acctId of accountIdentities) {
    const prevEntry =
      nextAccountAcks[acctId] && typeof nextAccountAcks[acctId] === "object"
        ? nextAccountAcks[acctId]
        : { keys: {}, lastTsByKind: {} };
    const nextKeys = { ...(prevEntry.keys || {}) };
    const nextLastTs = { ...(prevEntry.lastTsByKind || {}) };

    for (const k of [...eventIds, ...canonicalKeys]) {
      nextKeys[k.toLowerCase()] = Math.max(Number(nextKeys[k.toLowerCase()] || 0), ts);
    }
    if (kind && kind !== "seen_cursor") {
      nextLastTs[kind] = Math.max(Number(nextLastTs[kind] || 0), ts);
    }
    const nextSeenCursor = Math.max(Number(prevEntry.seenCursor || 0), seenCursor);

    // Trim keys to latest 250 entries within retention window
    const cutoff = now - EVENT_RETENTION_MS;
    const trimmedEntries = Object.entries(nextKeys)
      .filter(([, valTs]) => Number(valTs) > cutoff)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .slice(-250);
    const cleanKeys = {};
    for (const [k, v] of trimmedEntries) cleanKeys[k] = Number(v);

    nextAccountAcks[acctId] = {
      keys: cleanKeys,
      lastTsByKind: nextLastTs,
      ...(nextSeenCursor > 0 ? { seenCursor: nextSeenCursor } : {}),
      updatedAt: now,
    };
  }

  const ackRecord = {
    uid,
    email,
    kind: kind || "stock",
    eventIds,
    canonicalKeys,
    ...(seenCursor > 0 ? { seenCursor } : {}),
    timestamp: ts,
    deviceId: String(ackPayload.deviceId || "").trim(),
  };

  return {
    nextStore: {
      lastCursor: Number(store?.lastCursor || 0),
      events: nextEvents,
      accountAcks: nextAccountAcks,
    },
    acknowledgedCount,
    ackRecord,
  };
}

export function isEventAcknowledgedForClient(ev, client = {}, accountAcks = null) {
  if (!ev) return false;
  const uid = String(client.uid || "").trim();
  const email = String(client.email || "").trim().toLowerCase();
  if (!uid && !email) return false;

  if (uid && Array.isArray(ev.acknowledgedByUids) && ev.acknowledgedByUids.includes(uid)) {
    return true;
  }
  if (
    email &&
    Array.isArray(ev.acknowledgedByEmails) &&
    ev.acknowledgedByEmails.some((e) => String(e || "").trim().toLowerCase() === email)
  ) {
    return true;
  }

  if (accountAcks && typeof accountAcks === "object") {
    const evId = String(ev.id || "").trim().toLowerCase();
    const evKey = String(ev.canonicalKey || "").trim().toLowerCase();
    const evKind = String(ev.kind || "stock").trim().toLowerCase();
    const evTs = Number(ev.timestamp || ev.cursor || 0);
    const acctBuckets = [
      email ? accountAcks[`email:${email}`] : null,
      uid ? accountAcks[`uid:${uid}`] : null,
    ].filter(Boolean);

    const requiresExplicitModalAck =
      evKind === "broadcast" ||
      evKind === "security" ||
      evKind === "conflict" ||
      evKind === "buy_cost_reminder";

    for (const bucket of acctBuckets) {
      const evCursor = Number(ev.cursor || 0);
      if (
        !requiresExplicitModalAck &&
        evCursor > 0 &&
        Number(bucket.seenCursor || 0) >= evCursor
      ) {
        return true;
      }
      const keys = bucket.keys || {};
      if (evId && Number(keys[evId] || 0) > 0) return true;
      if (evKey && Number(keys[evKey] || 0) > 0) return true;
      const lastTsByKind = bucket.lastTsByKind || {};
      if (
        evTs > 0 &&
        (evKind === "broadcast" || evKind === "security" || evKind === "buy_cost_reminder") &&
        Number(lastTsByKind[evKind] || 0) >= evTs
      ) {
        return true;
      }
    }
  }

  return false;
}

export function pruneRestockedStockEvents(events, productsList = [], now = Date.now()) {
  const cutoff = now - EVENT_RETENTION_MS;
  const stockById = new Map();
  const stockByName = new Map();
  const categoryById = new Map();
  const categoryByName = new Map();
  const productById = new Map();
  const productByName = new Map();

  for (const p of Array.isArray(productsList) ? productsList : []) {
    if (!p) continue;
    const stockVal = Math.max(0, Number(p.stock ?? 0) || 0);
    const catVal = String(p.category || "").trim().toLowerCase();
    if (p.id) {
      const cleanId = String(p.id).trim();
      stockById.set(cleanId, stockVal);
      categoryById.set(cleanId, catVal);
      productById.set(cleanId, p);
    }
    if (p.name) {
      const cleanName = String(p.name).trim().toLowerCase();
      stockByName.set(cleanName, stockVal);
      categoryByName.set(cleanName, catVal);
      productByName.set(cleanName, p);
    }
  }

  const hasOutOfStockAttention = Array.from(stockById.values()).some((s) => s <= 0);
  const hasAnyLowAttention = Array.from(productById.values()).some((p) => {
    const s = Math.max(0, Number(p?.stock ?? 0) || 0);
    const isFrz = String(p?.category || "").trim().toLowerCase() === "frozen";
    return s <= (isFrz ? 50 : 10);
  });

  return (Array.isArray(events) ? events : []).filter((ev) => {
    if (!ev) return false;
    const evTs = Number(ev.timestamp || ev.cursor || 0);
    if (!evTs || evTs <= cutoff) return false;

    const kind = String(ev.kind || "stock").trim().toLowerCase();
    const pid = String(ev.productId || "").trim();
    const pname = String(ev.productName || "").trim().toLowerCase();
    let liveStock = pid && stockById.has(pid) ? stockById.get(pid) : undefined;
    if (liveStock === undefined && pname && stockByName.has(pname)) {
      liveStock = stockByName.get(pname);
    }
    let prodCat = pid && categoryById.has(pid) ? categoryById.get(pid) : undefined;
    if (prodCat === undefined && pname && categoryByName.has(pname)) {
      prodCat = categoryByName.get(pname);
    }
    const matchedProd = (pid && productById.get(pid)) || (pname && productByName.get(pname)) || null;
    const isFrozen = prodCat === "frozen";
    const lowThreshold = isFrozen ? 50 : 10;

    if (kind === "stock") {
      if (liveStock !== undefined) {
        if (matchedProd?.deleted) return false;
        const sev = String(ev.severity || "").trim().toLowerCase();
        // Evolve strictly: keep ONLY events matching the product's CURRENT live severity bracket
        if (sev === "out_of_stock" && liveStock > 0) return false;
        if (sev === "critical_low" && (liveStock > 3 || liveStock <= 0)) return false;
        if (sev === "low_stock" && (liveStock > lowThreshold || liveStock <= 3)) return false;
        if (!sev && (liveStock > lowThreshold || liveStock <= 3)) return false;
      }
    } else if (kind === "expiry_reminder") {
      if (matchedProd && matchedProd.deleted) return false;
      if (liveStock !== undefined && liveStock <= 0) {
        return false;
      }
      if (matchedProd && ev.batchId && Array.isArray(matchedProd.stockBatches)) {
        const targetBatchId = String(ev.batchId).trim();
        const batchEntry = matchedProd.stockBatches.find(
          (b) => b && String(b.id || "").trim() === targetBatchId
        );
        if (!batchEntry || Math.max(0, Number(batchEntry.remainingQty ?? batchEntry.quantity ?? 0) || 0) <= 0) {
          return false;
        }
      }
    } else if (kind === "stock_reminder" && productById.size > 0) {
      if (!hasAnyLowAttention) return false;
      if (String(ev.severity || "").toLowerCase() === "high" && !hasOutOfStockAttention) {
        return false;
      }
    }
    return true;
  });
}

export function filterEventsForClient(events, client = {}, now = undefined, accountAcks = null) {
  const since = Math.max(0, Number(client.since || 0));
  const hasExplicitNow = typeof now === "number" && now > 0;
  const allowZeroSince = client.allowZeroSince === true || !hasExplicitNow;
  if (since <= 0 && !allowZeroSince) {
    return [];
  }
  const effectiveNow = hasExplicitNow
    ? now
    : (Array.isArray(events) ? events : []).reduce(
        (m, e) => Math.max(m, Number(e?.timestamp || e?.cursor || 0)),
        0
      ) || Date.now();
  const cutoff = effectiveNow - EVENT_RETENTION_MS;
  const uid = String(client.uid || "").trim();
  const email = String(client.email || "").trim().toLowerCase();
  const role = String(client.role || "user").trim().toLowerCase();
  const isOwnerEmail = email === "suman.das.199972@gmail.com";
  const explicitRealAdminFlag =
    client.isRealAdmin === true ||
    String(client.isRealAdmin || "").trim().toLowerCase() === "true";
  const explicitRealAdminFalse =
    client.isRealAdmin === false ||
    String(client.isRealAdmin || "").trim().toLowerCase() === "false";
  const isRealAdmin =
    isOwnerEmail ||
    (role !== "user" &&
      !explicitRealAdminFalse &&
      (explicitRealAdminFlag || role === "superadmin"));
  const deviceId = String(client.deviceId || "").trim();

  return (Array.isArray(events) ? events : []).filter((ev) => {
    if (!ev) return false;
    const evTs = Number(ev.timestamp || ev.cursor || 0);
    if (!evTs || evTs <= cutoff) return false;
    if (Number(ev.cursor || 0) <= since) return false;

    // Skip events already acknowledged by this account (matching either UID or normalized email across PC & phones)
    if (isEventAcknowledgedForClient(ev, { uid, email }, accountAcks)) {
      return false;
    }

    const kind = String(ev.kind || "stock").trim().toLowerCase();
    const evId = String(ev.id || "").trim().toLowerCase();
    const canonicalKey = String(ev.canonicalKey || "").trim().toLowerCase();
    const evAudience = String(ev.targetAudience || "all").trim().toLowerCase();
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

    // Strict security & real-admin enforcement: Z-Report (digest), backups, security alerts,
    // buy-cost alerts, expiry alerts, conflict alerts, and governance events NEVER go to normal users.
    if (
      ev.realAdminsOnly === true ||
      hasAdminOnlyPrefix ||
      kind === "digest" ||
      kind === "backup" ||
      kind === "security" ||
      kind === "buy_cost_reminder" ||
      kind === "buy_cost_set" ||
      kind === "expiry_reminder" ||
      kind === "conflict" ||
      kind === "account_governance"
    ) {
      if (!isRealAdmin) return false;
    }

    // Strict fail-closed allowlist for non-admins: ONLY low/out-of-stock alerts ("stock", "stock_reminder")
    // and broadcasts explicitly sent for all/users ("broadcast" with targetAudience "all" or "users").
    if (!isRealAdmin) {
      const isAllowedStockAlert =
        (kind === "stock" || kind === "stock_reminder") && evAudience !== "admins";
      const isAllowedBroadcast =
        kind === "broadcast" && (evAudience === "all" || evAudience === "users");
      if (!isAllowedStockAlert && !isAllowedBroadcast) {
        return false;
      }
    }

    // Normal-user-only alerts never reach real admins
    if (evAudience === "users" && isRealAdmin) return false;

    // Security events NEVER deliver to the intruder's account or originating device
    if (kind === "security") {
      if (uid && ev.sourceUid && ev.sourceUid === uid) return false;
      if (email && ev.sourceEmail && ev.sourceEmail === email) return false;
      if (deviceId && ev.sourceDeviceId && ev.sourceDeviceId === deviceId) return false;
      return isRealAdmin;
    }

    // Broadcast & originator-excluded events exclude ONLY the sending physical device so multi-device
    // installs signed into the same account still receive notifications (falls back to uid only if no deviceId).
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

    // Audience checks for all other event kinds
    if (evAudience === "admins" && !isRealAdmin) return false;
    if (evAudience === "users" && isRealAdmin) return false;
    return true;
  });
}

function parseClientParams(url) {
  return {
    since: Math.max(0, Number(url.searchParams.get("since") || 0)),
    uid: String(url.searchParams.get("uid") || "").trim(),
    email: String(url.searchParams.get("email") || "").trim().toLowerCase(),
    role: String(url.searchParams.get("role") || "user").trim().toLowerCase(),
    isRealAdmin: String(url.searchParams.get("isRealAdmin") || "").trim().toLowerCase() === "true",
    deviceId: String(url.searchParams.get("deviceId") || "").trim(),
  };
}

/**
 * Strongly-consistent Cloudflare Durable Object: BuzzNotificationHub
 * Single authoritative writer, strict canonical deduplication, and instant (<20ms) WebSocket/SSE push.
 */
export class BuzzNotificationHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.stateLoaded = false;
    this.store = { lastCursor: 0, events: [], accountAcks: {} };
    this.sseClients = new Set();
  }

  async ensureLoaded() {
    if (this.stateLoaded) return;
    try {
      const saved = await this.ctx.storage.get(DO_STATE_KEY);
      if (saved && typeof saved === "object" && Array.isArray(saved.events)) {
        const cutoff = Date.now() - EVENT_RETENTION_MS;
        this.store = {
          lastCursor: Number(saved.lastCursor || 0),
          events: saved.events.filter((e) => e && Number(e.timestamp || e.cursor || 0) > cutoff),
          accountAcks:
            saved.accountAcks && typeof saved.accountAcks === "object" ? saved.accountAcks : {},
        };
      }
    } catch {}
    this.stateLoaded = true;
  }

  async persistState() {
    try {
      await this.ctx.storage.put(DO_STATE_KEY, this.store);
    } catch {}
  }

  broadcastEventsToLiveClients(addedEvents) {
    if (!Array.isArray(addedEvents) || addedEvents.length === 0) return 0;
    let pushedCount = 0;

    // 1. Instant push to all hibernatable/active WebSockets
    try {
      const sockets = this.ctx.getWebSockets();
      for (const ws of sockets) {
        try {
          const meta = ws.deserializeAttachment() || {};
          const matched = filterEventsForClient(
            addedEvents,
            { ...meta, since: 0, allowZeroSince: true },
            undefined,
            this.store.accountAcks
          );
          for (const ev of matched) {
            ws.send(
              JSON.stringify({
                type: "event",
                event: ev,
                latestCursor: this.store.lastCursor,
              })
            );
            pushedCount++;
          }
        } catch {
          try {
            ws.close(1011, "Push failed");
          } catch {}
        }
      }
    } catch {}

    // 2. Instant push to any active SSE clients
    if (this.sseClients.size > 0) {
      const encoder = new TextEncoder();
      for (const client of Array.from(this.sseClients)) {
        try {
          const matched = filterEventsForClient(
            addedEvents,
            { ...client.meta, since: 0, allowZeroSince: true },
            undefined,
            this.store.accountAcks
          );
          for (const ev of matched) {
            const chunk = `id: ${ev.cursor}\ndata: ${JSON.stringify({
              type: "event",
              event: ev,
              latestCursor: this.store.lastCursor,
            })}\n\n`;
            client.controller.enqueue(encoder.encode(chunk));
            pushedCount++;
          }
        } catch {
          this.sseClients.delete(client);
        }
      }
    }

    return pushedCount;
  }

  broadcastAckToAccountClients(ackRecord) {
    if (!ackRecord) return 0;
    const targetUid = String(ackRecord.uid || "").trim();
    const targetEmail = String(ackRecord.email || "").trim().toLowerCase();
    if (!targetUid && !targetEmail) return 0;
    let notified = 0;

    try {
      const sockets = this.ctx.getWebSockets();
      for (const ws of sockets) {
        try {
          const meta = ws.deserializeAttachment() || {};
          const wsUid = String(meta.uid || "").trim();
          const wsEmail = String(meta.email || "").trim().toLowerCase();
          const isSameAccount =
            (targetUid && wsUid === targetUid) ||
            (targetEmail && wsEmail && wsEmail === targetEmail);
          if (isSameAccount) {
            ws.send(JSON.stringify({ type: "ack", ack: ackRecord }));
            notified++;
          }
        } catch {}
      }
    } catch {}

    if (this.sseClients.size > 0) {
      const encoder = new TextEncoder();
      for (const client of Array.from(this.sseClients)) {
        try {
          const sseUid = String(client.meta?.uid || "").trim();
          const sseEmail = String(client.meta?.email || "").trim().toLowerCase();
          const isSameAccount =
            (targetUid && sseUid === targetUid) ||
            (targetEmail && sseEmail && sseEmail === targetEmail);
          if (isSameAccount) {
            const chunk = `data: ${JSON.stringify({ type: "ack", ack: ackRecord })}\n\n`;
            client.controller.enqueue(encoder.encode(chunk));
            notified++;
          }
        } catch {
          this.sseClients.delete(client);
        }
      }
    }

    return notified;
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // WebSocket upgrade for instant <20ms foreground push
    if (path === "/ws" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const client = parseClientParams(url);
      const pair = new WebSocketPair();
      const [clientSocket, serverSocket] = Object.values(pair);

      this.ctx.acceptWebSocket(serverSocket);
      serverSocket.serializeAttachment({
        uid: client.uid,
        email: client.email,
        role: client.role,
        isRealAdmin: client.isRealAdmin,
        deviceId: client.deviceId,
      });

      const missed =
        client.since > 0
          ? filterEventsForClient(this.store.events, client, undefined, this.store.accountAcks)
          : [];
      try {
        serverSocket.send(
          JSON.stringify({
            type: "connected",
            serverTime: Date.now(),
            latestCursor: this.store.lastCursor,
            missedCount: missed.length,
          })
        );
        for (const ev of missed) {
          serverSocket.send(
            JSON.stringify({
              type: "event",
              event: ev,
              latestCursor: this.store.lastCursor,
            })
          );
        }
      } catch {}

      return new Response(null, { status: 101, webSocket: clientSocket });
    }

    if (path === "/publish" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return jsonResponse({ error: "Invalid JSON body" }, 400);
      const rawList = Array.isArray(body.events) ? body.events : [body];
      const res = appendEventsToState(this.store, rawList, Date.now());
      this.store = res.nextStore;
      if (res.added.length > 0) {
        await this.persistState();
      }
      const livePushDelivered = this.broadcastEventsToLiveClients(res.added);

      return jsonResponse({
        ok: true,
        hub: "durable-object",
        publishedCount: res.added.length,
        duplicatesSkipped: res.duplicatesSkipped.length,
        livePushDelivered,
        latestCursor: res.latestCursor,
        totalBuffered: res.totalBuffered,
        events: res.added,
      });
    }

    if (path === "/ack" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body) return jsonResponse({ error: "Invalid JSON body" }, 400);
      const res = acknowledgeEventsInState(this.store, body, Date.now());
      this.store = res.nextStore;
      await this.persistState();
      const pushedClients = this.broadcastAckToAccountClients(res.ackRecord);
      return jsonResponse({
        ok: true,
        hub: "durable-object",
        acknowledgedCount: res.acknowledgedCount,
        pushedClients,
        ack: res.ackRecord,
      });
    }

    if (path === "/prune-stock" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      const productsList = Array.isArray(body?.products) ? body.products : [];
      const prevLen = this.store.events.length;
      this.store.events = pruneRestockedStockEvents(this.store.events, productsList, Date.now());
      const prunedCount = Math.max(0, prevLen - this.store.events.length);
      if (prunedCount > 0) {
        await this.persistState();
      }
      return jsonResponse({
        ok: true,
        prunedCount,
        totalBuffered: this.store.events.length,
      });
    }

    if (path === "/pull" && request.method === "GET") {
      const now = Date.now();
      const cutoff = now - EVENT_RETENTION_MS;
      const prevLen = this.store.events.length;
      if (prevLen > 0) {
        this.store.events = this.store.events.filter(
          (e) => e && Number(e.timestamp || e.cursor || 0) > cutoff
        );
        if (this.store.events.length !== prevLen) {
          this.persistState().catch(() => {});
        }
      }
      const client = parseClientParams(url);
      const matched =
        client.since > 0
          ? filterEventsForClient(this.store.events, client, now, this.store.accountAcks)
          : [];
      return jsonResponse({
        ok: true,
        hub: "durable-object",
        serverTime: now,
        latestCursor: this.store.lastCursor,
        events: matched,
      });
    }

    if (path === "/stream" && request.method === "GET") {
      const lastEventId = Number(request.headers.get("Last-Event-ID") || 0);
      const client = parseClientParams(url);
      client.since = Math.max(lastEventId, client.since);
      const encoder = new TextEncoder();
      const hub = this;
      let sseEntry = null;
      let pingTimer = null;

      const stream = new ReadableStream({
        start(controller) {
          sseEntry = { meta: client, controller };
          hub.sseClients.add(sseEntry);
          const send = (payload, eventId) => {
            const idLine = eventId ? `id: ${eventId}\n` : "";
            controller.enqueue(encoder.encode(`${idLine}data: ${JSON.stringify(payload)}\n\n`));
          };
          send({
            type: "connected",
            hub: "durable-object",
            serverTime: Date.now(),
            latestCursor: hub.store.lastCursor,
          });
          if (client.since > 0) {
            const missed = filterEventsForClient(
              hub.store.events,
              client,
              undefined,
              hub.store.accountAcks
            );
            for (const ev of missed) {
              send({ type: "event", event: ev, latestCursor: hub.store.lastCursor }, ev.cursor);
            }
          }
          pingTimer = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
            } catch {
              clearInterval(pingTimer);
              hub.sseClients.delete(sseEntry);
            }
          }, 15000);
        },
        cancel() {
          if (pingTimer) clearInterval(pingTimer);
          if (sseEntry) hub.sseClients.delete(sseEntry);
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
        },
      });
    }

    if (path === "/stats" && request.method === "GET") {
      let connectedSockets = 0;
      try {
        connectedSockets = this.ctx.getWebSockets().length;
      } catch {}
      return jsonResponse({
        ok: true,
        hub: "durable-object",
        connectedSockets,
        sseClients: this.sseClients.size,
        totalBuffered: this.store.events.length,
        latestCursor: this.store.lastCursor,
      });
    }

    if (path === "/kv" && request.method === "GET") {
      const k = String(url.searchParams.get("key") || "").trim();
      if (!k) return jsonResponse({ ok: false, error: "key required" }, 400);
      let val = null;
      try {
        val = await this.ctx.storage.get(`kv:${k}`);
      } catch {}
      return jsonResponse({
        ok: true,
        found: val !== undefined && val !== null,
        value: val ?? null,
      });
    }

    if (path === "/kv" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      const k = String(body?.key || "").trim();
      if (!k) return jsonResponse({ ok: false, error: "key required" }, 400);
      try {
        await this.ctx.storage.put(`kv:${k}`, body.value);
      } catch (e) {
        return jsonResponse({ ok: false, error: e?.message || "DO storage put failed" }, 500);
      }
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: "Not found in hub" }, 404);
  }

  webSocketMessage(ws, message) {
    try {
      const text = typeof message === "string" ? message : new TextDecoder().decode(message);
      if (text === "ping") {
        ws.send(JSON.stringify({ type: "pong", serverTime: Date.now() }));
        return;
      }
      const parsed = JSON.parse(text);
      if (parsed?.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", serverTime: Date.now() }));
      } else if (parsed?.type === "update_context") {
        const prev = ws.deserializeAttachment() || {};
        const nextUid = String(parsed.uid ?? prev.uid ?? "").trim();
        const nextRole = nextUid
          ? String(parsed.role ?? prev.role ?? "user").trim().toLowerCase()
          : "user";
        const nextRealAdmin =
          nextUid && nextRole !== "user"
            ? typeof parsed.isRealAdmin === "boolean"
              ? parsed.isRealAdmin
              : nextRole === "superadmin"
                ? true
                : Boolean(prev.isRealAdmin)
            : false;
        ws.serializeAttachment({
          uid: nextUid,
          email: nextUid ? String(parsed.email ?? prev.email ?? "").trim().toLowerCase() : "",
          role: nextRole,
          isRealAdmin: nextRealAdmin,
          deviceId: String(parsed.deviceId ?? prev.deviceId ?? "").trim(),
        });
      }
    } catch {}
  }

  webSocketClose(ws) {
    try {
      ws.close();
    } catch {}
  }

  webSocketError(ws) {
    try {
      ws.close();
    } catch {}
  }
}

function getNotificationHubStub(env) {
  if (!env?.BUZZ_NOTIFICATION_HUB) return null;
  try {
    const id = env.BUZZ_NOTIFICATION_HUB.idFromName("buzz-store-global-v1");
    return env.BUZZ_NOTIFICATION_HUB.get(id);
  } catch {
    return null;
  }
}

async function loadEventStoreKv(env) {
  if (!env?.BUZZ_EVENTS_KV) {
    return { lastCursor: 0, events: [], accountAcks: {} };
  }
  try {
    const raw = await env.BUZZ_EVENTS_KV.get(EVENTS_KV_KEY, "json");
    if (raw && Array.isArray(raw.events)) {
      const cutoff = Date.now() - EVENT_RETENTION_MS;
      const fresh = raw.events.filter((e) => e && Number(e.timestamp || e.cursor || 0) > cutoff);
      return {
        lastCursor: Number(raw.lastCursor || 0),
        events: fresh,
        accountAcks:
          raw.accountAcks && typeof raw.accountAcks === "object" ? raw.accountAcks : {},
      };
    }
  } catch {}
  return { lastCursor: 0, events: [], accountAcks: {} };
}

async function appendEventsToHub(env, rawInputs) {
  const inputs = Array.isArray(rawInputs) ? rawInputs : [rawInputs];
  const stub = getNotificationHubStub(env);
  if (stub) {
    const res = await stub.fetch("https://hub.internal/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events: inputs }),
    });
    const data = await res.json().catch(() => null);
    if (data && data.ok) {
      return {
        added: Array.isArray(data.events) ? data.events : [],
        duplicatesSkipped: data.duplicatesSkipped || 0,
        livePushDelivered: data.livePushDelivered || 0,
        latestCursor: Number(data.latestCursor || 0),
        totalBuffered: Number(data.totalBuffered || 0),
      };
    }
  }

  // Fallback to KV if Durable Object binding is not yet deployed
  const store = await loadEventStoreKv(env);
  const res = appendEventsToState(store, inputs, Date.now());
  if (res.added.length > 0 && env?.BUZZ_EVENTS_KV) {
    await env.BUZZ_EVENTS_KV.put(EVENTS_KV_KEY, JSON.stringify(res.nextStore));
  }
  return {
    added: res.added,
    duplicatesSkipped: res.duplicatesSkipped.length,
    livePushDelivered: 0,
    latestCursor: res.latestCursor,
    totalBuffered: res.totalBuffered,
  };
}

async function handleEventsWebSocket(request, url, env) {
  const stub = getNotificationHubStub(env);
  if (!stub) {
    return jsonResponse(
      {
        ok: false,
        error: "WebSocket Durable Object binding BUZZ_NOTIFICATION_HUB is not yet deployed; use /api/events/pull",
        fallback: "pull",
      },
      503
    );
  }
  const hubUrl = new URL("https://hub.internal/ws");
  hubUrl.search = url.search;
  return stub.fetch(new Request(hubUrl.toString(), request));
}

async function handleEventsPublish(request, env) {
  const body = await request.json().catch(() => null);
  if (!body) return jsonResponse({ error: "Invalid JSON body" }, 400);
  const rawList = Array.isArray(body.events) ? body.events : [body];
  const res = await appendEventsToHub(env, rawList);
  return jsonResponse({
    ok: true,
    hub: env?.BUZZ_NOTIFICATION_HUB ? "durable-object" : "kv-fallback",
    publishedCount: res.added.length,
    duplicatesSkipped: res.duplicatesSkipped || 0,
    livePushDelivered: res.livePushDelivered || 0,
    latestCursor: res.latestCursor,
    totalBuffered: res.totalBuffered,
    events: res.added,
  });
}

async function handleEventsAck(request, env) {
  const body = await request.json().catch(() => null);
  if (!body) return jsonResponse({ error: "Invalid JSON body" }, 400);
  const stub = getNotificationHubStub(env);
  if (stub) {
    const res = await stub.fetch("https://hub.internal/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (data && data.ok) {
      return jsonResponse(data);
    }
  }

  const store = await loadEventStoreKv(env);
  const res = acknowledgeEventsInState(store, body, Date.now());
  if (env?.BUZZ_EVENTS_KV) {
    await env.BUZZ_EVENTS_KV.put(EVENTS_KV_KEY, JSON.stringify(res.nextStore));
  }
  return jsonResponse({
    ok: true,
    hub: "kv-fallback",
    acknowledgedCount: res.acknowledgedCount,
    pushedClients: 0,
    ack: res.ackRecord,
  });
}

async function handleEventsPull(url, env) {
  const stub = getNotificationHubStub(env);
  if (stub) {
    const hubUrl = new URL("https://hub.internal/pull");
    hubUrl.search = url.search;
    return stub.fetch(hubUrl.toString());
  }

  const client = parseClientParams(url);
  const store = await loadEventStoreKv(env);
  const matched = filterEventsForClient(store.events, client, undefined, store.accountAcks);
  const latestCursor = store.events.reduce(
    (max, e) => Math.max(max, Number(e?.cursor || 0)),
    store.lastCursor || 0
  );

  return jsonResponse({
    ok: true,
    hub: "kv-fallback",
    serverTime: Date.now(),
    latestCursor,
    events: matched,
  });
}

async function handleEventsStream(request, url, env) {
  const stub = getNotificationHubStub(env);
  if (stub) {
    const hubUrl = new URL("https://hub.internal/stream");
    hubUrl.search = url.search;
    return stub.fetch(new Request(hubUrl.toString(), request));
  }

  const lastEventId = Number(request.headers.get("Last-Event-ID") || 0);
  const client = parseClientParams(url);
  client.since = Math.max(lastEventId, client.since);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload, eventId) => {
        const idLine = eventId ? `id: ${eventId}\n` : "";
        controller.enqueue(encoder.encode(`${idLine}data: ${JSON.stringify(payload)}\n\n`));
      };

      try {
        const deadline = Date.now() + 20000;
        let firstTick = true;
        while (Date.now() < deadline) {
          const store = await loadEventStoreKv(env);
          const matched = filterEventsForClient(store.events, client, undefined, store.accountAcks);
          if (matched.length > 0) {
            for (const ev of matched) {
              if (ev.cursor > client.since) client.since = ev.cursor;
              send({ type: "event", event: ev, latestCursor: store.lastCursor }, ev.cursor);
            }
          } else if (firstTick) {
            send({ type: "connected", hub: "kv-fallback", serverTime: Date.now(), latestCursor: store.lastCursor });
          }
          firstTick = false;
          if (Date.now() + 2500 >= deadline) break;
          await new Promise((r) => setTimeout(r, 2500));
        }
      } catch {
      } finally {
        try {
          controller.close();
        } catch {}
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

// ============================================================================
// 2. SERVER-AUTHORITATIVE STOCK DEDUCTION & THRESHOLD DETECTOR
// ============================================================================

export function classifyStockDrop(prevStock, nextStock, category = "") {
  const prev = Math.max(0, Number(prevStock) || 0);
  const next = Math.max(0, Number(nextStock) || 0);
  if (next >= prev) return null;
  if (next === 0 && prev > 0) return "out_of_stock";
  if (next > 0 && next <= 3 && prev > 3) return "critical_low";
  const isFrozen = String(category || "").trim().toLowerCase() === "frozen";
  const lowThreshold = isFrozen ? 50 : 10;
  if (next > 3 && next <= lowThreshold && prev > lowThreshold) return "low_stock";
  return null;
}

const PROCESSED_BILLS_KV_KEY = "pos:processed_bills_v1";

async function handleAtomicCheckout(request, env) {
  const body = await request.json().catch(() => null);
  const items = Array.isArray(body?.items) ? body.items : [];
  if (items.length === 0) return jsonResponse({ error: "No items provided" }, 400);

  const sourceUid = String(body?.sourceUid || "").trim();
  const sourceDeviceId = String(body?.sourceDeviceId || "").trim();
  const rawBillId = String(body?.billId || "").trim();
  const billId = rawBillId || `bill_${Date.now()}`;
  const now = Date.now();

  let processedBills = {};
  if (rawBillId && env?.BUZZ_EVENTS_KV) {
    try {
      const savedBills = await env.BUZZ_EVENTS_KV.get(PROCESSED_BILLS_KV_KEY, "json");
      if (savedBills && typeof savedBills === "object") {
        processedBills = savedBills;
        const prevEntry = processedBills[rawBillId];
        if (prevEntry && now - Number(prevEntry.ts || 0) < 15 * 60 * 1000) {
          return jsonResponse({
            ok: true,
            billId,
            deduplicated: true,
            deductions: Array.isArray(prevEntry.deductions) ? prevEntry.deductions : [],
            alertsPublished: 0,
            latestCursor: Number(prevEntry.latestCursor || 0),
          });
        }
      }
    } catch {}
  }

  let stockMap = {};
  if (env?.BUZZ_EVENTS_KV) {
    try {
      const saved = await env.BUZZ_EVENTS_KV.get(STOCK_STATE_KV_KEY, "json");
      if (saved && typeof saved === "object") stockMap = saved;
    } catch {}
  }

  const results = [];
  const alertEvents = [];

  for (const item of items) {
    const productId = String(item?.productId || "").trim();
    const productName = String(item?.productName || item?.name || "Product").trim();
    const category = String(item?.category || "").trim();
    const qty = Math.max(0, Number(item?.quantity) || 0);
    if (!productId || qty <= 0) continue;

    const reportedPrev = item?.prevStock !== undefined ? Number(item.prevStock) : undefined;
    const reportedNext = item?.nextStock !== undefined ? Number(item.nextStock) : undefined;
    const cachedEntry = stockMap[productId];
    // If another phone billed this same product within the last 15 seconds, use the lower authoritative count
    const useCached =
      cachedEntry &&
      now - Number(cachedEntry.updatedAt || 0) < 15000 &&
      (reportedPrev === undefined || Number(cachedEntry.stock) < reportedPrev);

    const prevStock = useCached
      ? Math.max(0, Number(cachedEntry.stock) || 0)
      : Math.max(0, Number(reportedPrev ?? cachedEntry?.stock ?? qty));
    // When no concurrent checkout ran and client provided the committed post-transaction nextStock, align with Firestore!
    const nextStock =
      !useCached && reportedNext !== undefined && Number.isFinite(reportedNext)
        ? Math.max(0, Math.floor(reportedNext))
        : Math.max(0, prevStock - qty);

    stockMap[productId] = { stock: nextStock, name: productName, category: category || cachedEntry?.category || "", updatedAt: now };
    results.push({ productId, productName, prevStock, nextStock, deducted: qty });

    const severity = classifyStockDrop(prevStock, nextStock, category || cachedEntry?.category || "");
    if (severity) {
      const title =
        severity === "out_of_stock"
          ? "🚫 Out of Stock Alert"
          : severity === "critical_low"
          ? "⚠️ Critical Low Stock"
          : "📉 Low Stock Alert";
      const alertBody =
        severity === "out_of_stock"
          ? `"${productName}" just ran out of stock (0 left)!`
          : severity === "critical_low"
          ? `"${productName}" has only ${nextStock} unit${nextStock === 1 ? "" : "s"} left!`
          : `"${productName}" is running low (${nextStock} left).`;

      alertEvents.push({
        id: `stock_${severity}_${productId}_${nextStock}_${now}`,
        kind: "stock",
        severity,
        title,
        body: alertBody,
        canonicalKey: `stock_canonical_${severity}_${productId}_${nextStock}`,
        targetAudience: "all",
        sourceUid,
        sourceDeviceId,
        productId,
        productName,
        stock: nextStock,
        timestamp: now,
      });
    }
  }

  if (env?.BUZZ_EVENTS_KV) {
    await env.BUZZ_EVENTS_KV.put(STOCK_STATE_KV_KEY, JSON.stringify(stockMap));
  }

  // Always evolve/prune stale lower-severity stock or expiry alerts for items whose stock dropped in checkout
  if (results.length > 0) {
    try {
      const evolvedProducts = results.map((r) => ({
        id: r.productId,
        name: r.productName,
        stock: r.nextStock,
        category: stockMap[r.productId]?.category || "",
      }));
      const stub = getNotificationHubStub(env);
      if (stub) {
        await stub.fetch("https://hub.internal/prune-stock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ products: evolvedProducts }),
        });
      }
    } catch {}
  }

  let published = { added: [], latestCursor: 0 };
  if (alertEvents.length > 0) {
    published = await appendEventsToHub(env, alertEvents);
  }

  if (rawBillId && env?.BUZZ_EVENTS_KV) {
    try {
      const billEntries = Object.entries(processedBills)
        .filter(([, v]) => v && now - Number(v.ts || 0) < 15 * 60 * 1000)
        .slice(-199);
      const nextBillsMap = Object.fromEntries(billEntries);
      nextBillsMap[rawBillId] = { ts: now, deductions: results, latestCursor: published.latestCursor };
      await env.BUZZ_EVENTS_KV.put(PROCESSED_BILLS_KV_KEY, JSON.stringify(nextBillsMap));
    } catch {}
  }

  return jsonResponse({
    ok: true,
    billId,
    deductions: results,
    alertsPublished: published.added.length,
    latestCursor: published.latestCursor,
  });
}

// ============================================================================
// 3. EDGE-CACHED GITHUB RELEASE CHECK & RESUMABLE APK ACCELERATOR
// ============================================================================

export function extractGithubReleaseNotesFromHtml(html) {
  if (!html || typeof html !== "string") return "";
  const startMatch = html.match(
    /<div\b[^>]*\bclass="[^"]*\bmarkdown-body\b[^"]*"[^>]*>/i
  );
  if (!startMatch || startMatch.index === undefined) return "";

  const contentStart = startMatch.index + startMatch[0].length;
  let depth = 1;
  let pos = contentStart;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = contentStart;
  let m;
  let contentEnd = html.length;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) {
        contentEnd = m.index;
        break;
      }
    } else if (!m[0].endsWith("/>")) {
      depth += 1;
    }
    pos = tagRe.lastIndex;
  }

  let inner = html.slice(contentStart, Math.max(contentStart, contentEnd));
  if (!inner.trim()) return "";

  const decodeEntities = (s) =>
    s
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;/gi, "'")
      .replace(/&nbsp;/gi, " ");

  inner = inner
    .replace(/\r\n?/g, "\n")
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**")
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*")
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, "\n#### $1\n")
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_all, item) => {
      const cleaned = item.replace(/\s*\n\s*/g, " ").trim();
      return `\n- ${cleaned}`;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<p\b[^>]*>/gi, "")
    .replace(/<\/?(?:ul|ol|div|span|a)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, "");

  return decodeEntities(inner)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function handleLatestRelease(request, env) {
  const cache = caches.default;
  const cacheKey = new Request("https://buzz-ai.dassusuman2009.workers.dev/__cache/releases-latest-v2");
  const cached = await cache.match(cacheKey);
  if (cached) {
    const body = await cached.text();
    return new Response(body, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
        "X-Edge-Cache": "HIT",
      },
    });
  }

  // Check KV edge cache (60s freshness across POPs)
  if (env?.BUZZ_EVENTS_KV) {
    try {
      const kvCached = await env.BUZZ_EVENTS_KV.get("releases:latest_v2", "json");
      if (kvCached && Date.now() - Number(kvCached.cachedAt || 0) < 60000) {
        return jsonResponse(kvCached, 200, { "X-Edge-Cache": "KV-HIT" });
      }
    } catch {}
  }

  const ghHeaders = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Buzz-POS-Cloudflare-Edge/1.4.7",
  };

  let payload = null;
  try {
    const res = await fetch("https://api.github.com/repos/bestboyssd/Buzz/releases/latest", {
      headers: ghHeaders,
    });
    if (res.ok) {
      const release = await res.json();
      const apkAsset = Array.isArray(release.assets)
        ? release.assets.find((a) => String(a?.name || "").toLowerCase().endsWith(".apk"))
        : null;
      payload = {
        ok: true,
        tag_name: release.tag_name,
        name: release.name,
        body: release.body || "",
        html_url: release.html_url,
        published_at: release.published_at,
        assets: apkAsset ? [apkAsset] : release.assets || [],
        downloadUrl: apkAsset?.browser_download_url || "",
        sizeBytes: apkAsset?.size || 0,
        cachedAt: Date.now(),
      };
    }
  } catch {}

  // Fallback: github.com/bestboyssd/Buzz/releases/latest HTML redirect + release page NEVER hits API rate limits!
  if (!payload) {
    try {
      const redir = await fetch("https://github.com/bestboyssd/Buzz/releases/latest", {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": "Buzz-POS-Cloudflare-Edge/1.4.7" },
      });
      const loc = redir.headers.get("location") || "";
      const tagMatch = loc.match(/\/releases\/tag\/([^/?#]+)/i);
      if (tagMatch && tagMatch[1]) {
        const tag = decodeURIComponent(tagMatch[1]);
        const cleanVer = tag.replace(/^v/i, "");
        const apkName = `Buzz-v${cleanVer}.apk`;
        const dlUrl = `https://github.com/bestboyssd/Buzz/releases/download/${tag}/${apkName}`;
        const htmlUrl = `https://github.com/bestboyssd/Buzz/releases/tag/${tag}`;
        let htmlNotes = "";
        try {
          const releasePageRes = await fetch(htmlUrl, {
            headers: {
              Accept: "text/html",
              "User-Agent": "Buzz-POS-Cloudflare-Edge/1.4.7",
            },
          });
          if (releasePageRes.ok) {
            const pageHtml = await releasePageRes.text();
            htmlNotes = extractGithubReleaseNotesFromHtml(pageHtml);
          }
        } catch {}
        payload = {
          ok: true,
          tag_name: tag,
          name: `Buzz ${tag}`,
          body: htmlNotes,
          html_url: htmlUrl,
          published_at: new Date().toISOString(),
          assets: [{ name: apkName, browser_download_url: dlUrl }],
          downloadUrl: dlUrl,
          sizeBytes: 0,
          cachedAt: Date.now(),
        };
      }
    } catch {}
  }

  if (!payload) {
    return jsonResponse({ error: "Could not fetch GitHub release metadata" }, 502);
  }

  const cacheResp = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    },
  });
  await cache.put(cacheKey, cacheResp.clone());
  if (env?.BUZZ_EVENTS_KV) {
    await env.BUZZ_EVENTS_KV.put("releases:latest_v2", JSON.stringify(payload));
  }

  return jsonResponse(payload, 200, { "X-Edge-Cache": "MISS" });
}

async function handleApkDownloadProxy(request, url, env) {
  let targetUrl = String(url.searchParams.get("url") || "").trim();
  if (!targetUrl) {
    // Auto-resolve latest APK URL from cached release metadata
    const relResp = await handleLatestRelease(request, env);
    if (relResp.ok) {
      const relData = await relResp.json().catch(() => null);
      targetUrl = String(relData?.downloadUrl || "");
    }
  }

  if (
    !targetUrl ||
    !/^https:\/\/(github\.com\/bestboyssd\/Buzz\/|api\.github\.com\/repos\/bestboyssd\/Buzz\/|objects\.githubusercontent\.com\/|release-assets\.githubusercontent\.com\/)/i.test(
      targetUrl
    )
  ) {
    return jsonResponse({ error: "Unsupported APK download URL" }, 400);
  }

  const upstreamHeaders = new Headers({
    "User-Agent": "Buzz-POS-Cloudflare-Edge/1.4.7",
    Accept: "application/octet-stream, application/vnd.android.package-archive, */*",
  });
  const rangeHeader = request.headers.get("Range");
  if (rangeHeader) {
    upstreamHeaders.set("Range", rangeHeader);
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: "GET",
      headers: upstreamHeaders,
      redirect: "follow",
    });

    const outHeaders = new Headers(CORS_HEADERS);
    outHeaders.set(
      "Content-Type",
      upstream.headers.get("content-type") || "application/vnd.android.package-archive"
    );
    outHeaders.set("Accept-Ranges", "bytes");
    const cl = upstream.headers.get("content-length");
    if (cl) outHeaders.set("Content-Length", cl);
    const cr = upstream.headers.get("content-range");
    if (cr) outHeaders.set("Content-Range", cr);
    const cd = upstream.headers.get("content-disposition");
    if (cd) outHeaders.set("Content-Disposition", cd);

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch (err) {
    return jsonResponse({ error: err?.message || "APK proxy failed" }, 502);
  }
}

// ============================================================================
// 4. EDGE ACCOUNT GOVERNANCE & SECURITY LOCKOUT MIRROR
// ============================================================================

async function handleAuthStatusGet(url, env) {
  const uid = String(url.searchParams.get("uid") || "").trim();
  const email = String(url.searchParams.get("email") || "").trim().toLowerCase();

  let state = {
    blockedUids: [],
    blockedEmails: [],
    deletedUids: {},
    deletedEmails: {},
    forcedLogoutAt: 0,
    photoVersions: {},
    updatedAt: 0,
  };
  if (env?.BUZZ_EVENTS_KV) {
    try {
      const saved = await env.BUZZ_EVENTS_KV.get(GOVERNANCE_KV_KEY, "json");
      if (saved && typeof saved === "object") state = { ...state, ...saved };
    } catch {}
  }

  const isOwner = email === "suman.das.199972@gmail.com";
  const isBlocked =
    !isOwner &&
    ((uid && Array.isArray(state.blockedUids) && state.blockedUids.includes(uid)) ||
      (email && Array.isArray(state.blockedEmails) && state.blockedEmails.includes(email)));
  const deletedAt = !isOwner
    ? Math.max(
        Number(state.deletedUids?.[uid] || 0),
        email ? Number(state.deletedEmails?.[email] || 0) : 0
      )
    : 0;
  const uidLower = uid ? uid.toLowerCase() : "";
  const photoUpdatedAt = Math.max(
    Number(state.photoVersions?.[uid] || 0),
    uidLower ? Number(state.photoVersions?.[uidLower] || 0) : 0,
    email ? Number(state.photoVersions?.[email] || 0) : 0
  );

  return jsonResponse({
    ok: true,
    isBlocked,
    deletedAt,
    forcedLogoutAt: Number(state.forcedLogoutAt || 0),
    photoUpdatedAt,
    updatedAt: Number(state.updatedAt || 0),
  });
}

async function handleAuthStatusPost(request, env) {
  if (!env?.BUZZ_EVENTS_KV) return jsonResponse({ error: "KV not configured" }, 503);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ error: "Invalid JSON" }, 400);

  let state = {
    blockedUids: [],
    blockedEmails: [],
    deletedUids: {},
    deletedEmails: {},
    forcedLogoutAt: 0,
    photoVersions: {},
    updatedAt: 0,
  };
  try {
    const saved = await env.BUZZ_EVENTS_KV.get(GOVERNANCE_KV_KEY, "json");
    if (saved && typeof saved === "object") state = { ...state, ...saved };
  } catch {}

  if (Array.isArray(body.blockedUids)) state.blockedUids = body.blockedUids;
  if (Array.isArray(body.blockedEmails)) {
    state.blockedEmails = body.blockedEmails.map((e) => String(e).trim().toLowerCase());
  }
  if (body.deletedUids && typeof body.deletedUids === "object") state.deletedUids = body.deletedUids;
  if (body.deletedEmails && typeof body.deletedEmails === "object") state.deletedEmails = body.deletedEmails;
  if (typeof body.forcedLogoutAt === "number") state.forcedLogoutAt = body.forcedLogoutAt;
  if (body.photoVersion && body.photoVersion.key && body.photoVersion.ts) {
    state.photoVersions = state.photoVersions || {};
    state.photoVersions[String(body.photoVersion.key).trim().toLowerCase()] = Number(body.photoVersion.ts);
  }
  state.updatedAt = Date.now();

  await env.BUZZ_EVENTS_KV.put(GOVERNANCE_KV_KEY, JSON.stringify(state));
  return jsonResponse({ ok: true, updatedAt: state.updatedAt });
}

// ============================================================================
// 5. AUTOMATED NIGHTLY CLOUD BACKUPS & DAILY SHIFT-CLOSE Z-REPORT DIGEST
// ============================================================================

function decodeFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("nullValue" in val) return null;
  if ("timestampValue" in val) return val.timestampValue;
  if ("arrayValue" in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(decodeFirestoreValue)
      : [];
  }
  if ("mapValue" in val) {
    const out = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function decodeFirestoreDoc(docObj) {
  const name = String(docObj?.name || "");
  const id = name.split("/").pop() || "";
  const out = { id };
  const fields = docObj?.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

async function fetchFirestoreCollection(collectionName) {
  const allDocs = [];
  let pageToken = "";
  for (let page = 0; page < 25; page++) {
    const queryStr = pageToken
      ? `?pageSize=300&pageToken=${encodeURIComponent(pageToken)}&key=${encodeURIComponent(FIRESTORE_API_KEY)}`
      : `?pageSize=300&key=${encodeURIComponent(FIRESTORE_API_KEY)}`;
    const res = await fetch(`${FIRESTORE_REST_BASE}/${collectionName}${queryStr}`);
    if (!res.ok) break;
    const data = await res.json().catch(() => ({}));
    const docs = Array.isArray(data?.documents) ? data.documents : [];
    for (const d of docs) {
      allDocs.push(decodeFirestoreDoc(d));
    }
    if (!data?.nextPageToken) break;
    pageToken = String(data.nextPageToken);
  }
  return allDocs;
}

async function fetchFirestoreBuyPricesMap() {
  try {
    const res = await fetch(
      `${FIRESTORE_REST_BASE}/settings/product_buy_prices?key=${encodeURIComponent(FIRESTORE_API_KEY)}`
    );
    if (!res.ok) return {};
    const docObj = await res.json().catch(() => null);
    const decoded = docObj ? decodeFirestoreDoc(docObj) : null;
    return decoded?.items && typeof decoded.items === "object" ? decoded.items : {};
  } catch {
    return {};
  }
}

async function fetchStoreCollectionWithFallback(env, collectionName, kvKey) {
  const firestoreDocs = await fetchFirestoreCollection(collectionName);
  if (firestoreDocs.length > 0) {
    return firestoreDocs;
  }
  if (env?.BUZZ_EVENTS_KV && kvKey) {
    try {
      const saved = await env.BUZZ_EVENTS_KV.get(kvKey, "json");
      if (saved && Array.isArray(saved.items)) {
        return saved.items;
      }
    } catch {}
  }
  return [];
}

function getIstDayStartMs(ms = Date.now()) {
  const istStr = getIstDateIso(ms);
  return Date.parse(`${istStr}T00:00:00.000+05:30`);
}

function formatIstDateShort(ms) {
  const istMs = Number(ms) + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
}

const EXPIRY_WARNING_DAYS = 4; // 10-day frozen shelf life -> alert after 6 days (4 days remaining)

export function collectBatchExpiryEvents(products, now = Date.now(), businessDate = getIstDateIso(now)) {
  const events = [];
  const todayIstStart = getIstDayStartMs(now);
  for (const prod of products) {
    if (!prod || !prod.id || prod.deleted) continue;
    const hasExplicitStock = prod.stock !== undefined && prod.stock !== null;
    const liveStock = hasExplicitStock ? Math.max(0, Math.floor(Number(prod.stock) || 0)) : Infinity;
    if (hasExplicitStock && liveStock <= 0) continue;
    const batches = Array.isArray(prod.stockBatches) ? prod.stockBatches : [];
    if (batches.length === 0) continue;
    const prodName = String(prod.name || "Product").trim() || "Product";

    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      if (!b || typeof b !== "object") continue;
      const rawRem = Math.max(0, Math.floor(Number(b.remainingQty ?? b.quantity ?? 0) || 0));
      const rem = hasExplicitStock ? Math.min(rawRem, liveStock) : rawRem;
      const exp = Number(b.expiresAt || 0);
      if (rem <= 0 || exp <= 0) continue;
      const expIstStart = getIstDayStartMs(exp);
      const daysLeft = Math.round((expIstStart - todayIstStart) / 86400000);
      if (daysLeft > EXPIRY_WARNING_DAYS) continue;

      const batchIdRaw = String(b.id || `b_${b.addedAt || 0}_${exp}_${i}`).trim();
      const batchKeySafe = batchIdRaw.replace(/[^a-zA-Z0-9_-]/g, "_");
      const pcsLabel = `${rem} ${rem === 1 ? "pc" : "pcs"}`;
      const unitDesc = pcsLabel;

      const addedAtMs = Number(b.addedAt || 0);
      const addedClause = addedAtMs > 0 ? ` (added ${formatIstDateShort(addedAtMs)})` : "";
      const expShort = formatIstDateShort(exp);

      let title = `⏰ Expiring in ${daysLeft}d: ${prodName} (${pcsLabel})`;
      let body = `${unitDesc} of "${prodName}"${addedClause} will expire in ${daysLeft} days (${expShort}).`;
      let severity = "normal";
      if (daysLeft < 0) {
        const ago = Math.abs(daysLeft);
        title = `🚨 Expired: ${prodName} (${pcsLabel})`;
        body = `${unitDesc} of "${prodName}"${addedClause} expired ${ago === 1 ? "yesterday" : `${ago} days ago`}! Remove from sale.`;
        severity = "high";
      } else if (daysLeft === 0) {
        title = `⏰ Expires Today: ${prodName} (${pcsLabel})`;
        body = `${unitDesc} of "${prodName}"${addedClause} expires today (${expShort})!`;
        severity = "high";
      } else if (daysLeft === 1) {
        title = `⚠️ Expires Tomorrow: ${prodName} (${pcsLabel})`;
        body = `${unitDesc} of "${prodName}"${addedClause} expires tomorrow (${expShort}).`;
        severity = "high";
      }

      const stage = daysLeft < 0 ? "expired" : daysLeft === 0 ? "today" : `d${daysLeft}`;
      const canonicalKey = `expiry_${prod.id}_${batchKeySafe}_${stage}_${businessDate}`;
      events.push({
        id: `${canonicalKey}_${now}`,
        kind: "expiry_reminder",
        severity,
        title,
        body,
        canonicalKey,
        productId: String(prod.id),
        productName: prodName,
        batchId: batchIdRaw,
        expiringQty: rem,
        stock: rem,
        targetAudience: "admins",
        realAdminsOnly: true,
        excludeOriginator: false,
        sourceUid: "cloudflare_cron",
        sourceDeviceId: "cloudflare_cron",
        timestamp: now,
      });
    }
  }
  return events;
}

async function handleStoreSync(request, env) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const now = Date.now();
  const businessDate = getIstDateIso(now);
  let syncedProducts = [];
  let expiryPublished = 0;

  if (env?.BUZZ_EVENTS_KV) {
    if (Array.isArray(body.products)) {
      const compactProducts = body.products
        .filter((p) => p && p.id && p.name)
        .slice(0, 1500)
        .map((p) => {
          const { image: _omitImg, ...rest } = p;
          return rest;
        });
      syncedProducts = compactProducts;
      await env.BUZZ_EVENTS_KV.put(
        STORE_PRODUCTS_KV_KEY,
        JSON.stringify({ updatedAt: now, items: compactProducts })
      );

      // Keep server-side STOCK_STATE_KV_KEY synchronized with live catalog restocks/edits
      try {
        const stockState = {};
        for (const p of compactProducts) {
          stockState[String(p.id)] = {
            stock: Math.max(0, Number(p.stock ?? 0) || 0),
            name: String(p.name || ""),
            category: String(p.category || ""),
            updatedAt: now,
          };
        }
        await env.BUZZ_EVENTS_KV.put(STOCK_STATE_KV_KEY, JSON.stringify(stockState));
      } catch {}
    }
    if (Array.isArray(body.bills)) {
      const compactBills = body.bills
        .filter((b) => b && b.id)
        .slice(0, 2000)
        .map((b) => ({
          id: b.id,
          total: Number(b.total) || 0,
          date: Number(b.date) || 0,
          status: b.status || "completed",
          isUdhar: Boolean(b.isUdhar),
          ...(b.udharPaidAmount !== undefined ? { udharPaidAmount: Number(b.udharPaidAmount) || 0 } : {}),
          ...(b.udharAmount !== undefined ? { udharAmount: Number(b.udharAmount) || 0 } : {}),
        }));
      await env.BUZZ_EVENTS_KV.put(
        STORE_BILLS_KV_KEY,
        JSON.stringify({ updatedAt: now, items: compactBills })
      );
    }
    if (Array.isArray(body.otherCosts)) {
      const compactCosts = body.otherCosts
        .filter((c) => c && c.id)
        .slice(0, 1500);
      await env.BUZZ_EVENTS_KV.put(
        STORE_COSTS_KV_KEY,
        JSON.stringify({ updatedAt: now, items: compactCosts })
      );
    }
  }

  if (syncedProducts.length > 0) {
    // Prune any buffered out-of-stock / low-stock / superseded expiry events for products that restocked or ran out
    try {
      const stub = getNotificationHubStub(env);
      if (stub) {
        await stub.fetch("https://hub.internal/prune-stock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ products: syncedProducts }),
        });
      } else if (env?.BUZZ_EVENTS_KV) {
        const store = await loadEventStoreKv(env);
        const pruned = pruneRestockedStockEvents(store.events, syncedProducts, now);
        if (pruned.length !== store.events.length) {
          await env.BUZZ_EVENTS_KV.put(
            EVENTS_KV_KEY,
            JSON.stringify({ lastCursor: store.lastCursor, events: pruned })
          );
        }
      }
    } catch {}
  }

  // Note: Expiry and daily reminders are emitted strictly by the scheduled server cron (`30 3 * * *`)
  // and never emitted just because someone opened the app and synced snapshots.
  return jsonResponse({
    ok: true,
    productsSynced: syncedProducts.length,
    expiryAlertsPublished: 0,
    updatedAt: now,
  });
}

function getIstDateIso(ms = Date.now()) {
  const istMs = ms + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

async function runNightlyBackupAndDigest(env, publishDigest = true) {
  const now = Date.now();
  // Shift closes at 12:00 AM IST midnight ("30 18 * * *"). When triggered during the 12:00 AM IST midnight hour,
  // summarize the business day that just closed at 12:00 AM; when triggered manually during the day, summarize today.
  const istHour = new Date(now + 5.5 * 60 * 60 * 1000).getUTCHours();
  const businessDate = istHour === 0 ? getIstDateIso(now - 60 * 60 * 1000) : getIstDateIso(now);
  const [products, bills, otherCosts] = await Promise.all([
    fetchStoreCollectionWithFallback(env, "products", STORE_PRODUCTS_KV_KEY),
    fetchStoreCollectionWithFallback(env, "bills", STORE_BILLS_KV_KEY),
    fetchStoreCollectionWithFallback(env, "other_costs", STORE_COSTS_KV_KEY),
  ]);

  // Strip heavy base64 images from nightly KV snapshot to stay well under KV value limits while preserving all data
  const compactProducts = products.map((p) => {
    const copy = { ...p };
    if (typeof copy.image === "string" && copy.image.length > 2000) {
      copy.image = "[omitted-in-auto-backup]";
    }
    return copy;
  });

  const getBillCollectedAmountWorker = (b) => {
    if (!b || b.status === "on_hold" || b.status === "cancelled") {
      if (!b?.isUdhar && b?.status !== "on_udhar") return 0;
    }
    const tot = Math.max(0, Math.min(10000, Number(b.total) || 0));
    if (b.isUdhar || b.status === "on_udhar") {
      const paid = Number(b.udharPaidAmount);
      if (Number.isFinite(paid) && paid > 0 && paid < tot) {
        return Math.round(paid * 100) / 100;
      }
      return 0;
    }
    return tot;
  };

  const dayBills = bills.filter((b) => {
    const ts = Number(b.date || 0);
    if (!ts) return false;
    if (getBillCollectedAmountWorker(b) <= 0) return false;
    return getIstDateIso(ts) === businessDate;
  });
  const dayExpenses = otherCosts.filter((c) => {
    const ts = Number(c.date || 0);
    if (!ts) return false;
    if (c.linkedBillId || String(c.id || "").startsWith("udhaar_bill_")) {
      return false;
    }
    return getIstDateIso(ts) === businessDate;
  });

  const totalRevenue = dayBills.reduce((s, b) => {
    return s + getBillCollectedAmountWorker(b);
  }, 0);
  const totalExpenses = dayExpenses.reduce((s, c) => {
    const n = Number(c.amount);
    return s + (Number.isFinite(n) && n >= 0 ? n : 0);
  }, 0);
  const netProfit = totalRevenue - totalExpenses;
  const outOfStock = products.filter((p) => Number(p.stock) <= 0);
  const criticalLow = products.filter((p) => Number(p.stock) > 0 && Number(p.stock) <= 3);

  const snapshot = {
    backupDate: businessDate,
    createdAt: now,
    source: "cloudflare-nightly-cron",
    summary: {
      productsCount: products.length,
      billsTotalCount: bills.length,
      dayBillsCount: dayBills.length,
      dayRevenue: totalRevenue,
      dayExpenses: totalExpenses,
      dayNetProfit: netProfit,
      outOfStockCount: outOfStock.length,
      criticalLowCount: criticalLow.length,
    },
    products: compactProducts,
    bills,
    other_costs: otherCosts,
  };

  if (env?.BUZZ_EVENTS_KV) {
    const backupKey = `backup:${businessDate}`;
    await env.BUZZ_EVENTS_KV.put(backupKey, JSON.stringify(snapshot), {
      expirationTtl: 31 * 24 * 60 * 60, // 31 days
    });

    let index = [];
    try {
      const savedIdx = await env.BUZZ_EVENTS_KV.get(BACKUP_INDEX_KV_KEY, "json");
      if (Array.isArray(savedIdx)) index = savedIdx;
    } catch {}
    index = [
      { date: businessDate, createdAt: now, summary: snapshot.summary },
      ...index.filter((entry) => entry && entry.date !== businessDate),
    ].slice(0, 30);
    await env.BUZZ_EVENTS_KV.put(BACKUP_INDEX_KV_KEY, JSON.stringify(index));
  }

  if (publishDigest) {
    const oosNames = outOfStock
      .slice(0, 4)
      .map((p) => p.name)
      .filter(Boolean)
      .join(", ");
    const restockNote =
      outOfStock.length > 0
        ? ` | Out of Stock (${outOfStock.length}): ${oosNames}${outOfStock.length > 4 ? "…" : ""}`
        : criticalLow.length > 0
        ? ` | Critical Low: ${criticalLow.length} item(s)`
        : " | Stock healthy";

    await appendEventsToHub(env, {
      id: `digest_${businessDate}_${now}`,
      kind: "digest",
      severity: "normal",
      title: `📊 Daily Store Digest (${businessDate})`,
      body: `Sales: ₹${totalRevenue.toLocaleString("en-IN")} (${dayBills.length} bills) · Expenses: ₹${totalExpenses.toLocaleString("en-IN")} · Net: ₹${netProfit.toLocaleString("en-IN")}${restockNote}`,
      canonicalKey: `daily_digest_${businessDate}`,
      targetAudience: "admins",
      realAdminsOnly: true,
      sourceUid: "cloudflare_cron",
      sourceDeviceId: "cloudflare_cron",
      timestamp: now,
    });
  }

  return snapshot.summary;
}

async function runDailyMorningReminders(env) {
  const now = Date.now();
  const businessDate = getIstDateIso(now);
  const [products, buyPricesItems] = await Promise.all([
    fetchStoreCollectionWithFallback(env, "products", STORE_PRODUCTS_KV_KEY),
    fetchFirestoreBuyPricesMap(),
  ]);
  const validProducts = products.filter((p) => p && p.id && !p.deleted);
  const publishedEvents = [];

  // 1. Daily Morning Stock Reminder (All Users, once per business day)
  const outOfStock = validProducts.filter((p) => (Number(p.stock) || 0) <= 0);
  const lowStock = validProducts.filter((p) => {
    const s = Number(p.stock) || 0;
    const isFrozen = String(p.category || "").trim().toLowerCase() === "frozen";
    return s > 0 && s <= (isFrozen ? 50 : 10);
  });
  const allAttention = [...outOfStock, ...lowStock];
  if (allAttention.length > 0) {
    const sampleNames = allAttention
      .slice(0, 3)
      .map((p) => `"${p.name || "Item"}" (${Math.max(0, Number(p.stock) || 0)})`)
      .join(", ");
    const moreCount = allAttention.length - 3;
    let title = "📉 Daily Stock Reminder";
    let body = "";
    if (outOfStock.length > 0 && lowStock.length > 0) {
      title = `🚫 ${outOfStock.length} Out of Stock · ${lowStock.length} Low Stock`;
      body = `${sampleNames}${moreCount > 0 ? ` +${moreCount} more` : ""} need restocking today.`;
    } else if (outOfStock.length > 0) {
      title =
        outOfStock.length === 1
          ? "🚫 Out of Stock Reminder"
          : `🚫 ${outOfStock.length} Products Out of Stock`;
      body =
        outOfStock.length === 1
          ? `"${outOfStock[0].name}" is out of stock. Tap to restock in Inventory.`
          : `${sampleNames}${moreCount > 0 ? ` +${moreCount} more` : ""} are out of stock today.`;
    } else {
      title =
        lowStock.length === 1
          ? "📉 Low Stock Reminder"
          : `📉 ${lowStock.length} Products Running Low`;
      body =
        lowStock.length === 1
          ? `"${lowStock[0].name}" has only ${Number(lowStock[0].stock) || 0} left in stock.`
          : `${sampleNames}${moreCount > 0 ? ` +${moreCount} more` : ""} are running low on stock today.`;
    }
    publishedEvents.push({
      id: `daily_stock_reminder_${businessDate}`,
      kind: "stock_reminder",
      severity: outOfStock.length > 0 ? "high" : "normal",
      title,
      body,
      canonicalKey: `daily_stock_reminder_${businessDate}`,
      targetAudience: "all",
      excludeOriginator: false,
      sourceUid: "cloudflare_cron",
      sourceDeviceId: "cloudflare_cron",
      timestamp: now,
    });
  }

  // 2. Daily Missing Buy-Cost Reminder (Real Admins Only, for items missing buy cost > 24h)
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const buyPriceByName = {};
  for (const entry of Object.values(buyPricesItems || {})) {
    if (entry && entry.name && Number(entry.costPrice) > 0) {
      buyPriceByName[String(entry.name).toLowerCase().trim()] = Number(entry.costPrice);
    }
  }
  const overdueBuyCost = validProducts.filter((p) => {
    const mapEntry = buyPricesItems?.[String(p.id)] || {};
    const buyPrice = Number(
      p.buyPrice ||
        p.costPrice ||
        p.purchasePrice ||
        mapEntry.costPrice ||
        buyPriceByName[String(p.name || "").toLowerCase().trim()] ||
        0
    );
    const hasBatchCost =
      (Array.isArray(p.costBatches) &&
        p.costBatches.some((b) => Number(b?.costPrice || b?.unitCost || b?.cost || 0) > 0)) ||
      (Array.isArray(mapEntry.costBatches) &&
        mapEntry.costBatches.some((b) => Number(b?.costPrice || b?.unitCost || b?.cost || 0) > 0));
    if (buyPrice > 0 || hasBatchCost) return false;
    const batchAddedAt =
      Array.isArray(p.stockBatches) && p.stockBatches.length > 0
        ? Number(p.stockBatches[0]?.addedAt || 0)
        : 0;
    const createdAt = Number(p.createdAt || batchAddedAt || 0);
    // Legacy catalog items without createdAt are pre-existing (>24h old)
    return createdAt <= 0 || now - createdAt >= ONE_DAY_MS;
  });
  if (overdueBuyCost.length > 0) {
    const sampleNames = overdueBuyCost
      .slice(0, 3)
      .map((p) => p.name || "Item")
      .join(", ");
    const moreCount = overdueBuyCost.length - 3;
    const title =
      overdueBuyCost.length === 1
        ? "💰 Buy Cost Pending (Over 1 Day)"
        : `💰 ${overdueBuyCost.length} Products Missing Buy Cost`;
    const body =
      overdueBuyCost.length === 1
        ? `"${overdueBuyCost[0].name}" has no buy cost set for over 24 hours. Set its buy price in Admin so profit calculates accurately.`
        : `${sampleNames}${moreCount > 0 ? ` +${moreCount} more` : ""} still need a buy cost set. Tap to update in Admin → Buy Prices.`;

    publishedEvents.push({
      id: `unset_buy_cost_${businessDate}`,
      kind: "buy_cost_reminder",
      severity: "normal",
      title,
      body,
      canonicalKey: `unset_buy_cost_${businessDate}`,
      targetAudience: "admins",
      realAdminsOnly: true,
      excludeOriginator: false,
      sourceUid: "cloudflare_cron",
      sourceDeviceId: "cloudflare_cron",
      timestamp: now,
    });
  }

  // 3. Frozen / Batch Expiry Notifications (<= 2 days left or already expired)
  const expiryEvents = collectBatchExpiryEvents(validProducts, now, businessDate);
  if (expiryEvents.length > 0) {
    publishedEvents.push(...expiryEvents);
  }

  let res = { added: [], latestCursor: 0 };
  if (publishedEvents.length > 0) {
    res = await appendEventsToHub(env, publishedEvents);
  }

  return {
    businessDate,
    productsEvaluated: validProducts.length,
    outOfStockCount: outOfStock.length,
    lowStockCount: lowStock.length,
    overdueBuyCostCount: overdueBuyCost.length,
    expiringBatchCount: expiryEvents.length,
    publishedCount: res.added.length,
    latestCursor: res.latestCursor,
  };
}

async function handleBackupsList(env) {
  let backups = [];
  if (env?.BUZZ_EVENTS_KV) {
    try {
      const savedIdx = await env.BUZZ_EVENTS_KV.get(BACKUP_INDEX_KV_KEY, "json");
      if (Array.isArray(savedIdx)) backups = savedIdx;
    } catch {}
  }
  return jsonResponse({ ok: true, count: backups.length, backups });
}

async function handleBackupsDownload(url, env) {
  const date = String(url.searchParams.get("date") || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return jsonResponse({ error: "Provide valid ?date=YYYY-MM-DD" }, 400);
  }
  if (!env?.BUZZ_EVENTS_KV) return jsonResponse({ error: "KV not configured" }, 503);
  const raw = await env.BUZZ_EVENTS_KV.get(`backup:${date}`);
  if (!raw) return jsonResponse({ error: `Backup not found for ${date}` }, 404);
  return new Response(raw, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="buzz-backup-${date}.json"`,
    },
  });
}

// ============================================================================
// 6. BUZZ AI — GEMINI 3.5 FLASH-LITE ONLY (CHAT, STREAMING, TRANSCRIBE & VISION)
// ============================================================================

function isCasualWorkerPrompt(rawPrompt) {
  const prompt = String(rawPrompt || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[\s"'`([{]+|[\s"'`.,!?;:…।॥)\]}]+$/gu, "")
    .trim();
  return /^(?:hi+|hey+|hello+|hullo+|yo+|sup|what'?s up|wassup|how are you|how's it going|are you there|tell me a joke|who are you|what can you do|namaste|nomoskar|good morning|good afternoon|good evening|gm|ge|হাই|হ্যালো|নমস্কার|কেমন আছো|কেমন আছেন|কি খবর|কী খবর|नमस्ते|नमस्कार|हाय|हैलो|कैसे हो|कैसे हैं|क्या हाल है|धन्यवाद|thanks?|thank you|thx|ধন্যবাদ)(?:\s+(?:there|buzz|buddy|friend|সবাই|আপনি|भाई|दोस्त))?$/iu.test(
    prompt
  );
}

function isFastGeneralWorkerPrompt(rawPrompt) {
  if (isCasualWorkerPrompt(rawPrompt)) return true;
  const prompt = String(rawPrompt || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[\s"'`([{]+|[\s"'`.,!?;:…।॥)\]}]+$/gu, "")
    .trim();
  if (!prompt || prompt.length > 120) return false;
  const hasContextualReference =
    /\b(?:it|this|that|these|those|them|they|again|same|also|previous|earlier|before|above|below)\b/i.test(prompt);
  const asksCurrentAppVersion = /\b(?:app\s+)?version\b.{0,24}\b(?:this|the\s+app|buzz)\b/i.test(prompt);
  if (
    /\b(?:buzz\s*pos|smartrooti|store|inventory|catalog|products?|items?|stock|restock|price|selling|buy|cost|bill|receipt|transaction|sales?|revenue|profit|margin|expenses?|udhar|udhaar|credit|cashier|customer|staff|admins?|accounts?|users?|roles?|sync|quantity|units?|orders?|how\s+many|how\s+much|add|create|update|set|change|edit|adjust|increase|decrease|reduce|delete|remove|void|cancel|purge|clear|reset|recommend|suggest|images?|photos?|pictures?|videos?|clips?|attachments?|uploads?|analyze|describe)\b/i.test(prompt) ||
    (hasContextualReference && !asksCurrentAppVersion) ||
    /\b(?:else|more|elaborate|continue|repeat|meaning)\b/i.test(prompt) ||
    /^(?:why|how|what|who|when|where|explain|clarify|elaborate|continue)(?:\s+(?:not|now|then|so|though|about))?$/i.test(prompt) ||
    /^(?:what|how)\s+about\b/i.test(prompt)
  ) {
    return false;
  }
  return (
    /^[-+]?\d+(?:\.\d+)?\s*(?:[+\-*/x×÷])\s*[-+]?\d+(?:\.\d+)?(?:\s*[=.?])?$/i.test(prompt) ||
    /^(?:what|who|where|when|why|how|is|are|can|could|do|does|did|will|would|should|define|explain|tell\s+me)\b/i.test(
      prompt
    )
  );
}

function resolveWorkerPromptIntent(ctx = {}, rawPrompt = "", history = []) {
  const cu = ctx.currentUser;
  const isAdminUser = Boolean(cu?.isAdmin || cu?.isSuperAdmin);
  const appVersion = String(ctx.appVersion || "1.4.7").replace(/^v/i, "");
  const userLine = cu
    ? `USER: ${cu.displayName || "Store User"} (${cu.email || "n/a"}, Role: ${cu.role || "user"}, Admin: ${isAdminUser ? "YES" : "NO"}, Owner: ${cu.isSuperAdmin ? "YES" : "NO"}).`
    : "USER: Guest Session (Admin: NO).";

  const products = Array.isArray(ctx.products) ? ctx.products : [];
  const recentBills = Array.isArray(ctx.recentBills) ? ctx.recentBills : [];
  const expenses = isAdminUser && Array.isArray(ctx.otherCosts) ? ctx.otherCosts : [];
  const accounts = isAdminUser && Array.isArray(ctx.accounts) ? ctx.accounts : [];
  const activityLogs = isAdminUser && Array.isArray(ctx.activityLogs) ? ctx.activityLogs : [];
  const securityAlerts = isAdminUser && Array.isArray(ctx.securityAlerts) ? ctx.securityAlerts : [];
  const syncConflicts = isAdminUser && Array.isArray(ctx.syncConflicts) ? ctx.syncConflicts : [];
  const analytics = isAdminUser && ctx.analytics && typeof ctx.analytics === "object" ? ctx.analytics : null;
  const queryMatches = isAdminUser && ctx.queryMatches && typeof ctx.queryMatches === "object" ? ctx.queryMatches : null;

  const outOfStock = products.filter((p) => Number(p.stock) <= 0);
  const lowStock = products.filter((p) => {
    const s = Number(p.stock) || 0;
    const isFrozen = String(p.category || "").trim().toLowerCase() === "frozen";
    return s > 0 && s <= (isFrozen ? 50 : 5);
  });
  const totalRevenueToday = isAdminUser ? Number(ctx.totalRevenueToday || 0) : 0;
  const billsCountToday = Number(ctx.billsCountToday || 0);
  const totalExpense = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

  const pLower = String(rawPrompt || "").toLowerCase();
  const recentHistoryText = Array.isArray(history)
    ? history
        .slice(-8)
        .map((t) => String(t?.content || "").trim())
        .filter(Boolean)
        .join("\n")
    : "";
  const combinedActionSearch = `${rawPrompt}\n${recentHistoryText}`;
  const combinedLower = combinedActionSearch.toLowerCase();

  const hasIndicChars = /[\u0980-\u09FF\u0900-\u097F]/.test(combinedActionSearch);
  const matchesProduct = products.some((p) => {
    const n = String(p?.name || "").toLowerCase();
    return n && (combinedLower.includes(n) || n.split(/\s+/).some((t) => t.length >= 3 && combinedLower.includes(t)));
  });

  const actionMutationRegex =
    /\b(add|added|create|created|new|put|place|update|set|change|edit|adjust|increase|decrease|reduce|restock|delete|remove|void|cancel|purge|clear|reset|log|record|promote|demote|confirm|recommend|suggest|barao|bariye|komao|komiye|koro|korun)\b/i;

  const pendingWizardHistory =
    /\b(add\s+a\s+new\s+product|what\s+should\s+be\s+the\s+(?:selling\s+)?price|initial\s+stock|which\s+category|how\s+many\s+units\s+to\s+add|select\s+a\s+user|change\s+role)\b/i.test(
      recentHistoryText
    );

  const needsAction =
    isAdminUser &&
    (actionMutationRegex.test(pLower) ||
      pendingWizardHistory ||
      (matchesProduct && /[\d\u09E6-\u09EF]/.test(combinedActionSearch)) ||
      (hasIndicChars && actionMutationRegex.test(combinedLower)));

  const wantsChartOrLookupA2ui =
    isAdminUser &&
    (/\b(chart|charts|graph|graphs|plot|visual|visualize|visualise|dashboard|trend\s+chart|line\s+chart|bar\s+chart|area\s+chart|30\s*days?|last\s+month|this\s+month|monthly|full\s+month|whole\s+month|udhar|udhaar|credit|baki|due|borrow|last\s+bill|recent\s+bill|compare)\b/i.test(
      combinedLower
    ) ||
      /\b(category|section)\b/i.test(pLower));

  const wantsAnalyticsPrompt =
    needsAction ||
    wantsChartOrLookupA2ui ||
    /\b(profit|profits|margin|loss|revenue|sales?|turnover|analytics|report|summary|performance|today|yesterday|week|month|year|top|best|worst|expense|expenses|cost|costs|cashier)\b/i.test(
      combinedLower
    );

  const wantsLongSeries =
    wantsChartOrLookupA2ui ||
    /\b(30\s*days?|12\s*months?|monthly|month|year|all[\s-]?time|daily\s+series|trend|chart|graph|history)\b/i.test(
      combinedLower
    );

  const needsCatalog =
    needsAction ||
    matchesProduct ||
    /\b(product|products|catalog|inventory|stock|price|cost|item|items|sell|sold|buy|restock|out\s+of|low|recommend|suggest|list|show|many|much|left|available|profit|margin|chart|graph|category|categories)\b/i.test(
      combinedLower
    );
  const needsBills =
    needsAction ||
    /\b(bill|bills|order|orders|transaction|transactions|receipt|receipts|history|recent|sale|sales|sold|revenue|profit|chart|graph|trend|days|ago|week|month|udhar|udhaar|credit|baki|due|borrow|customer|cashier|who)\b/i.test(
      combinedLower
    );
  const needsExpenses =
    needsAction ||
    /\b(expense|expenses|cost|costs|borrow|due|udhar|udhaar|baki|credit|spend|spent|outlay|profit|margin|net|chart|graph|days|ago|week|month|who)\b/i.test(
      combinedLower
    );
  const needsStaff =
    /\b(staff|admin|admins|user|users|account|accounts|team|member|who|role|directory|employee|cashier|modified|changed|edited|updated|deleted|audit|log|logs|security|alert)\b/i.test(
      combinedLower
    );
  const needsLogs =
    /\b(who|modified|modify|changed|change|edited|updated|deleted|removed|added|restocked|audit|activity|log|logs|history|trail|stock|price|udhar|bill|happened)\b/i.test(
      combinedLower
    );

  return {
    cu,
    isAdminUser,
    appVersion,
    userLine,
    products,
    recentBills,
    expenses,
    accounts,
    activityLogs,
    securityAlerts,
    syncConflicts,
    analytics,
    queryMatches,
    outOfStock,
    lowStock,
    totalRevenueToday,
    billsCountToday,
    totalExpense,
    combinedLower,
    needsAction,
    wantsChartOrLookupA2ui,
    wantsAnalyticsPrompt,
    wantsLongSeries,
    needsCatalog,
    needsBills,
    needsExpenses,
    needsStaff,
    needsLogs,
  };
}

function buildStoreSystemPrompt(ctx = {}, rawPrompt = "", history = [], allowCasualReply = true) {
  const cu = ctx.currentUser;
  // Fail-closed RBAC: only explicitly verified Admins/SuperAdmins receive privileged store history & mutations
  const isAdminUser = Boolean(cu?.isAdmin || cu?.isSuperAdmin);
  const appVersion = String(ctx.appVersion || "1.4.7").replace(/^v/i, "");
  const userLine = cu
    ? `USER: ${cu.displayName || "Store User"} (${cu.email || "n/a"}, Role: ${cu.role || "user"}, Admin: ${isAdminUser ? "YES" : "NO"}, Owner: ${cu.isSuperAdmin ? "YES" : "NO"}).`
    : "USER: Guest Session (Admin: NO).";

  if (allowCasualReply && isFastGeneralWorkerPrompt(rawPrompt)) {
    return [
      `You are Buzz AI, the SmartRooti store assistant inside Buzz POS (App Version: v${appVersion} | Creator & Developer: Susuman Das, email: dassusuman2009@gmail.com).`,
      `USER ROLE: ${isAdminUser ? "verified Admin" : "Standard staff"}.`,
      "This is a short general question outside Buzz store operations. Answer it directly in 1–2 short sentences. Do not add a store pitch, inspect or mention store data, or create actions or A2UI.",
    ].join("\n\n");
  }

  const {
    products,
    recentBills,
    expenses,
    accounts,
    activityLogs,
    securityAlerts,
    syncConflicts,
    analytics,
    queryMatches,
    outOfStock,
    lowStock,
    totalRevenueToday,
    billsCountToday,
    totalExpense,
    combinedLower,
    needsAction,
    wantsChartOrLookupA2ui,
    wantsAnalyticsPrompt,
    wantsLongSeries,
    needsCatalog,
    needsBills,
    needsExpenses,
    needsStaff,
    needsLogs,
  } = resolveWorkerPromptIntent(ctx, rawPrompt, history);

  // STRICT STAFF / NORMAL USER BRANCH — zero financial analytics, zero buy prices, zero audit logs, zero other staff's bills, zero store mutations
  if (!isAdminUser) {
    const staffSections = [
      `You are "Buzz AI", smart store assistant for "SmartRooti" inside Buzz POS (App Version: v${appVersion} | Creator & Developer: Susuman Das, email: dassusuman2009@gmail.com).`,
      userLine,
      `ACCESS LEVEL: STANDARD STAFF USER (RESTRICTED).`,
      `STORE CATALOG SUMMARY: ${products.length} products (${outOfStock.length} out-of-stock, ${lowStock.length} low-stock).`,
    ];

    if (products.length > 0) {
      const catalogLines = products
        .slice(0, 65)
        .map((p) => `${p.name || ""}|₹${p.price ?? 0}|stock:${p.stock ?? 0}|${p.category || "fresh"}`)
        .join("\n");
      staffSections.push(`CATALOG (name|sellingPrice|stock|category — NO buy prices):\n${catalogLines}`);
    }

    if (recentBills.length > 0) {
      const ownBillLines = recentBills
        .slice(0, 6)
        .map((b) => {
          const itemsStr = (Array.isArray(b.items) ? b.items : [])
            .map((i) => `${i.quantity || 1}x ${i.name || "item"}`)
            .join(", ");
          return `${b.id || ""}|₹${b.total ?? 0}|${itemsStr}`;
        })
        .join("\n");
      staffSections.push(`YOUR OWN BILLS TODAY (id|total|items):\n${ownBillLines}`);
    }

    staffSections.push(
      `STRICT STAFF PERMISSION RULES:
1. Reply directly, warmly, and concisely in the exact language of the user's latest message (English, Bengali, or Hindi). Use ₹ for currency.
2. ALLOWED FOR STANDARD STAFF: checking product selling prices, checking stock availability/low-stock alerts, product categories, general POS guidance, and viewing ONLY this staff member's own bills from today.
3. STRICTLY RESTRICTED (ADMIN-ONLY): If this user asks for profit/margins, buy/cost prices, 30-day or historical store sales/revenue, other staff's bills, historical bills from previous days, Udhar/credit customer ledgers, store expenses, staff accounts/directory, activity/stock modification audit logs ("who modified stock"), security alerts, sync conflicts, OR asks to add/edit/delete any product, stock, price, bill, or expense — POLITELY REFUSE and explain clearly that those details and store actions are restricted to permanent Administrators.
4. NEVER emit any \`\`\`action\`\`\` JSON block for a Standard Staff user. You may still use clean read-only \`\`\`a2ui\`\`\` catalog cards (Card/Table/Alert) strictly for allowed product selling info if helpful.`
    );
    return staffSections.join("\n\n");
  }

  // FULL ADMINISTRATOR BRANCH — unrestricted store visibility across all historical data & analytics
  const sections = [
    `You are "Buzz AI", omniscient store operations & analytics assistant for "SmartRooti" inside Buzz POS (App Version: v${appVersion} | Creator & Developer: Susuman Das, email: dassusuman2009@gmail.com).`,
    userLine,
    `ACCESS LEVEL: FULL ADMINISTRATOR (Unrestricted read visibility across ALL store history: 30-day & 12-month profit/revenue analytics, historical bills from 30+ days ago, Udhar/credit ledger & attribution, expenses, product buy/cost prices & margins, staff directory, activity/stock modification audit logs, security alerts, and sync conflicts — plus full store management actions including user role updates via confirmation cards).`,
    `STORE SUMMARY: ${products.length} products (${outOfStock.length} out-of-stock, ${lowStock.length} low-stock <=50 frozen / <=5 others) | Today Sales: ₹${totalRevenueToday.toLocaleString("en-IN")} (${billsCountToday} bills) | Expenses Loaded: ₹${totalExpense.toLocaleString("en-IN")} (${expenses.length} records).`,
  ];

  if (analytics && (wantsAnalyticsPrompt || wantsChartOrLookupA2ui)) {
    const t = analytics.today || {};
    const d7 = analytics.last7Days || {};
    const d30 = analytics.last30Days || {};
    const all = analytics.allTime || {};
    const udhar = analytics.udharSummary || {};
    const summaryLines = [
      `FINANCIAL ANALYTICS (EXACT POS NUMBERS — anchor date ${analytics.anchorDateIso || "today"}):`,
      `- Today: Revenue ₹${t.revenue ?? 0} | Gross Profit ₹${t.grossProfit ?? 0} | Operating Expenses ₹${t.expenses ?? 0} | Net Profit ₹${t.netProfit ?? 0} | Bills: ${t.billsCount ?? 0}`,
      `- Last 7 Days: Revenue ₹${d7.revenue ?? 0} | Gross Profit ₹${d7.grossProfit ?? 0} | Operating Expenses ₹${d7.expenses ?? 0} | Net Profit ₹${d7.netProfit ?? 0} | Bills: ${d7.billsCount ?? 0}`,
      `- Last 30 Days: Revenue ₹${d30.revenue ?? 0} | COGS ₹${d30.cogs ?? 0} | Gross Profit ₹${d30.grossProfit ?? 0} | Operating Expenses ₹${d30.expenses ?? 0} | Net Profit ₹${d30.netProfit ?? 0} | Margin: ${d30.marginPct ?? 0}% | Bills: ${d30.billsCount ?? 0}`,
      `- All-Time (${all.oldestBillDateIso || "n/a"} to ${all.newestBillDateIso || "n/a"}): Revenue ₹${all.revenue ?? 0} | Gross Profit ₹${all.grossProfit ?? 0} | Operating Expenses ₹${all.expenses ?? 0} | Net Profit ₹${all.netProfit ?? 0} | Total Recorded Bills: ${all.totalRecordedBills ?? 0}`,
      `- Active Udhar / Credit Outstanding: ₹${udhar.totalOutstanding ?? 0} across ${udhar.activeCount ?? 0} active records | Products with buy cost configured: ${analytics.productsWithCostCount ?? 0}/${analytics.totalProductsCount ?? products.length}`,
    ];
    sections.push(summaryLines.join("\n"));

    if (wantsLongSeries && Array.isArray(analytics.dailySeries30d) && analytics.dailySeries30d.length > 0) {
      const dailyLines = analytics.dailySeries30d
        .map(
          (d) =>
            `${d.date}|${d.label}|rev:${d.revenue}|grossProfit:${d.grossProfit}|exp:${d.expenses}|netProfit:${d.netProfit}|bills:${d.billsCount}${d.udharAdded ? `|udhar:${d.udharAdded}` : ""}`
        )
        .join("\n");
      sections.push(
        `30-DAY DAILY PROFIT & SALES SERIES (date|label|rev|grossProfit|exp|netProfit|bills — USE THESE EXACT NUMBERS FOR 30-DAY CHARTS; NEVER CLAIM DATA IS ₹0 IF ANY DAY HAS VALUES):\n${dailyLines}`
      );
    }

    if (wantsLongSeries && Array.isArray(analytics.monthlySeries12m) && analytics.monthlySeries12m.length > 0) {
      const activeMonths = analytics.monthlySeries12m.filter((m) => m.billsCount > 0 || m.revenue > 0 || m.expenses > 0);
      if (activeMonths.length > 0) {
        sections.push(
          `12-MONTH SUMMARY (month|rev|grossProfit|exp|netProfit|bills):\n${activeMonths
            .map((m) => `${m.label}|rev:${m.revenue}|grossProfit:${m.grossProfit}|exp:${m.expenses}|netProfit:${m.netProfit}|bills:${m.billsCount}`)
            .join("\n")}`
        );
      }
    }

    if (Array.isArray(analytics.topProducts30d) && analytics.topProducts30d.length > 0) {
      sections.push(
        `TOP PRODUCTS (LAST 30 DAYS — name|cat|units|rev|profit|price|cost|stock):\n${analytics.topProducts30d
          .slice(0, 12)
          .map((p) => `${p.name}|${p.category}|${p.unitsSold}u|rev:₹${p.revenue}|profit:₹${p.profit}|sell:₹${p.price}|buy:₹${p.costPrice}|stock:${p.stock}`)
          .join("\n")}`
      );
    }

    if (Array.isArray(analytics.cashierBreakdown30d) && analytics.cashierBreakdown30d.length > 0) {
      sections.push(
        `CASHIER SALES BREAKDOWN (LAST 30 DAYS — name|email|bills|rev|profit):\n${analytics.cashierBreakdown30d
          .map((c) => `${c.name}|${c.email || "n/a"}|${c.billsCount} bills|rev:₹${c.revenue}|profit:₹${c.profit}`)
          .join("\n")}`
      );
    }
  }

  if (queryMatches) {
    if (Array.isArray(queryMatches.matchedBills) && queryMatches.matchedBills.length > 0) {
      const mBillLines = queryMatches.matchedBills
        .slice(0, 20)
        .map(
          (b) =>
            `${b.id}|${b.dateIso} ${b.timeStr} (${b.daysAgo}d ago)|total:₹${b.total}|collected:₹${b.collectedAmount}|profit:₹${b.profit}|by:${b.createdBy}${b.createdByEmail ? ` (${b.createdByEmail})` : ""}${b.isUdhar ? `|UDHAR:₹${b.udharAmount ?? b.total} cust:${b.customerName || "n/a"}${b.udhaarNote ? ` note:${b.udhaarNote}` : ""}` : ""}|items:${b.itemsSummary}`
        )
        .join("\n");
      sections.push(`HISTORICAL BILL SEARCH MATCHES (${queryMatches.querySummary || "all history"}):\n${mBillLines}`);
    }

    if (Array.isArray(queryMatches.matchedUdhar) && queryMatches.matchedUdhar.length > 0) {
      const mUdharLines = queryMatches.matchedUdhar
        .slice(0, 20)
        .map(
          (u) =>
            `${u.id}|${u.source}|${u.dateIso} (${u.daysAgo}d ago)|udhar:₹${u.amount}${u.billTotal ? ` (bill ₹${u.billTotal}, paid ₹${u.paidAmount || 0})` : ""}|customer:${u.customerName}${u.customerPhone ? ` (${u.customerPhone})` : ""}|recordedBy:${u.recordedBy}${u.recordedByEmail ? ` (${u.recordedByEmail})` : ""}${u.note ? `|note:${u.note}` : ""}${u.itemsSummary ? `|items:${u.itemsSummary}` : ""}`
        )
        .join("\n");
      sections.push(`UDHAR / CREDIT RECORD MATCHES:\n${mUdharLines}`);
    }

    if (Array.isArray(queryMatches.matchedActivityLogs) && queryMatches.matchedActivityLogs.length > 0) {
      const mLogLines = queryMatches.matchedActivityLogs
        .slice(0, 25)
        .map(
          (l) =>
            `${l.dateIso} ${l.timeStr} (${l.daysAgo}d ago)|${l.eventType}|by:${l.userName}${l.userEmail ? ` (${l.userEmail})` : ""}|${l.description}`
        )
        .join("\n");
      sections.push(`ACTIVITY & STOCK MODIFICATION AUDIT MATCHES:\n${mLogLines}`);
    }

    if (Array.isArray(queryMatches.matchedExpenses) && queryMatches.matchedExpenses.length > 0 && needsExpenses) {
      const mExpLines = queryMatches.matchedExpenses
        .slice(0, 15)
        .map(
          (e) =>
            `${e.id}|${e.dateIso} (${e.daysAgo}d ago)|${e.title}|₹${e.amount}|${e.category}|by:${e.recordedBy}${e.customerName ? `|cust:${e.customerName}` : ""}${e.note ? `|note:${e.note}` : ""}`
        )
        .join("\n");
      sections.push(`EXPENSE / OTHER COST MATCHES:\n${mExpLines}`);
    }
  }

  if (needsCatalog && products.length > 0) {
    const catalogLines = products
      .slice(0, 100)
      .map(
        (p) =>
          `${p.id || ""}|${p.name || ""}|sell:₹${p.price ?? 0}|buy:₹${p.costPrice ?? 0}|stock:${p.stock ?? 0}|${p.category || "fresh"}|sold:${p.soldCount || 0}`
      )
      .join("\n");
    sections.push(`CATALOG (id|name|sellPrice|buyCost|stock|category|sold):\n${catalogLines}`);
  }

  if (needsBills && recentBills.length > 0 && !(queryMatches?.matchedBills?.length > 0)) {
    const billLines = recentBills
      .slice(0, 15)
      .map((b) => {
        const itemsStr = (Array.isArray(b.items) ? b.items : [])
          .map((i) => `${i.quantity || 1}x ${i.name || "item"}`)
          .join(", ");
        return `${b.id || ""}|${b.dateIso || ""}|₹${b.total ?? 0}|by:${b.userName || "Staff"}${b.isUdhar ? `|UDHAR cust:${b.customerName || "n/a"}` : ""}|${itemsStr}`;
      })
      .join("\n");
    sections.push(`RECENT BILLS (id|date|total|by|items):\n${billLines}`);
  }

  if (needsExpenses && expenses.length > 0 && !(queryMatches?.matchedExpenses?.length > 0)) {
    const expenseLines = expenses
      .slice(0, 15)
      .map((e) => `${e.id || ""}|${e.dateIso || ""}|${e.title || ""}|₹${e.amount ?? 0}|${e.category || "expense"}|by:${e.recordedBy || "Staff"}`)
      .join("\n");
    sections.push(`RECENT EXPENSES (id|date|title|amount|category|by):\n${expenseLines}`);
  }

  if (needsLogs && activityLogs.length > 0 && !(queryMatches?.matchedActivityLogs?.length > 0)) {
    const logLines = activityLogs
      .slice(0, 25)
      .map(
        (l) =>
          `${l.dateIso || ""}${typeof l.daysAgo === "number" ? ` (${l.daysAgo}d ago)` : ""}|${l.eventType || l.action || "EVENT"}|by:${l.userName || "Staff"}|${l.description || l.details || ""}`
      )
      .join("\n");
    sections.push(`RECENT ACTIVITY / AUDIT LOGS:\n${logLines}`);
  }

  if (needsStaff && accounts.length > 0) {
    const staffLines = accounts
      .slice(0, 25)
      .map((a) => `${a.displayName || ""}|${a.email || ""}|${a.role || "user"}${a.isBlocked ? "|BLOCKED" : ""}${a.isOnline ? "|ONLINE" : ""}`)
      .join("\n");
    sections.push(`STAFF DIRECTORY (name|email|role):\n${staffLines}`);
  }

  if (securityAlerts.length > 0 && /\b(security|alert|login|pin|failed|hack|attempt|audit)\b/i.test(combinedLower)) {
    sections.push(
      `SECURITY ALERTS (FAILED ADMIN LOGIN ATTEMPTS):\n${securityAlerts
        .slice(0, 15)
        .map((a) => `${a.dateIso || ""} (${a.daysAgo ?? "?"}d ago)|user:${a.userName || "Unknown"}`)
        .join("\n")}`
    );
  }

  if (syncConflicts.length > 0 && /\b(conflict|offline|sync|rejected)\b/i.test(combinedLower)) {
    sections.push(
      `OFFLINE SYNC CONFLICTS:\n${syncConflicts
        .slice(0, 12)
        .map((c) => `${c.dateIso || ""}|bill:${c.billId || ""}|₹${c.total ?? 0}|by:${c.userName || "Staff"}|${c.status || "pending"}|${c.reason || ""}`)
        .join("\n")}`
    );
  }

  if (needsAction || wantsChartOrLookupA2ui) {
    sections.push(
      `CRITICAL ADMIN DATA ACCURACY RULES:
- NEVER say sales or profit data is ₹0 when FINANCIAL ANALYTICS or 30-DAY DAILY PROFIT & SALES SERIES has non-zero figures (even if Today's revenue happens to be ₹0!).
- FULL-MONTH 30-DAY CHARTS: When asked for a 30-day or monthly profit/sales chart or trend, ALWAYS plot ALL 30 daily points from 30-DAY DAILY PROFIT & SALES SERIES (never abbreviate to 3 sample days!) inside a Recharts \`\`\`a2ui\`\`\` Chart (area/bar/line, height: 180) paired with a 2×2 KpiCard Grid (Net Profit, Revenue, Bills & Expenses, Peak Day) — put the full daily breakdown table behind a \`Modal\` trigger Button so the card fits in ONE phone screen!
- LOOKUP / UDHAR QUERIES (AUTONOMOUS CHOICE): When asked about a specific historical bill, who made the last udhaar, or who modified stock, inspect HISTORICAL BILL SEARCH MATCHES, UDHAR / CREDIT RECORD MATCHES, and ACTIVITY & STOCK MODIFICATION AUDIT MATCHES and cite every real saved field (customer name, phone, amount, paid/remaining, category, date/time, items, note, recorded by). YOU decide autonomously whether to reply cleanly in plain text OR attach a compact \`\`\`a2ui\`\`\` detail Card (with MetricRows) displaying those saved fields.
- USER ROLE MANAGEMENT (ADMIN ONLY): Permanent Admins CAN change user roles via Buzz AI. If an Admin says "I want to change a role" without naming the user, show a compact single-screen \`\`\`a2ui\`\`\` ChoicePicker of registered accounts from STAFF DIRECTORY (excluding the primary owner) with \`sendTemplate: "Change role of {choice}"\`. Once user is picked, show a 2-option ChoicePicker (Admin vs Standard User). Once both user & target role are known, emit \`\`\`action\`\`\` with \`UPDATE_ROLE\` (never demote the Admin themselves or the primary owner).`
    );
  }

  const a2uiInstructions = `\nADAPTIVE GENERATIVE UI POLICY (GOOGLE A2UI v0.9) — ACT LIKE AN INTERFACE DESIGNER & SHOW ONLY WHEN GENUINELY NECESSARY:
- WHEN TO SHOW A2UI vs PLAIN TEXT (4-TIER DECISION RULE):
  1. INTERACTIVE ACTION DIALOGS (ALWAYS SHOW A2UI when fields are missing — saves manual typing!): When an Admin wants to add/restock stock ("I need to add stock"), update a price, add a new product, or log an expense/udhaar without giving all required parameters, emit a compact interactive \`\`\`a2ui\`\`\` form Card (ChoicePicker of real CATALOG products + TextField for quantity/price/amount + primary Button with action.event.name = "update_stock"|"update_price"|"add_product"|"add_expense" bound via {"path":"/form/..."}) so the user taps/enters directly instead of typing product names manually.
  A2UI FORM SUBMISSION: Every A2UI input card is a clarification step. Its submitted values go back to Buzz AI, which must return a separate native action confirmation card; the form button itself never authorizes a store mutation.
  2. CHARTS & FULL-MONTH ANALYTICS (ALWAYS SHOW A2UI): For 30-day/monthly profit, revenue, or sales charts, ALWAYS emit a 2×2 KpiCard Grid + full 30-day Recharts Chart (ALL 30 daily points from 30-DAY DAILY PROFIT & SALES SERIES, height: 180) + Modal daily breakdown table, with 3–4 crisp insights in prose above it.
  3. SINGLE-RECORD LOOKUPS (AI AUTONOMOUS CHOICE): For questions like "Who made the last udhaar?" or "Show the last bill", YOU decide autonomously — answer cleanly in plain text with the person's name and all saved details, OR render a compact \`\`\`a2ui\`\`\` detail Card (MetricRows) showing the exact fields entered when it was created.
  4. SIMPLE GREETINGS & SHORT FACTUAL Q&A (PLAIN TEXT ONLY): Do NOT emit \`\`\`a2ui\`\`\` for greetings, thanks, or simple 1-line answers.
- ONE-PHONE-SCREEN MAXIMUM HEIGHT: Every A2UI Card MUST fit inside ONE phone screen (~460px–520px). Limit EVERY Card to 2–3 focused blocks; put secondary tables behind a \`Modal\` trigger Button. Always write 1–3 concise sentences of natural prose BEFORE any \`\`\`a2ui\`\`\` fence. CRITICAL: Whenever a Card contains ANY ChoicePicker, TextField, Slider, DateTimeInput, or CheckBox, you MUST include a primary fullWidth \`Button\` inside \`Column.children\` so the user can confirm without getting stuck!
- NEVER ASSUME MISSING DETAILS (ZERO ASSUMPTIONS) & MULTI-TURN COMPLETION: Never invent missing selling price, initial stock, category ("fresh" | "frozen" | "cold drinks"), restock quantity, or expense amount. Track fields gathered across earlier turns; as soon as ALL required fields for a store mutation are explicitly provided across the conversation, immediately emit ONLY the native \`\`\`action ... \`\`\` JSON block (never emit both \`\`\`action\`\`\` and \`\`\`a2ui\`\`\` in the same reply; never use square-bracket tags like [ADD_PRODUCT: ...]).
- PRODUCT CATEGORY RULE: There are ONLY 3 store categories. Whenever asking for a product category, ALWAYS use these exact 3 options in exact order — Fresh, Frozen, Cold Drinks — with NO hint, NO Custom option, and NO customMode:
  [{"label":"Fresh","value":"fresh"},{"label":"Frozen","value":"frozen"},{"label":"Cold Drinks","value":"cold drinks"}]

A2UI v0.9 PROTOCOL & FULL COMPONENT CATALOG (catalogId: "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"):
Emit newline-delimited JSON envelopes inside \`\`\`a2ui ... \`\`\`:
  Line 1: {"version":"v0.9","createSurface":{"surfaceId":"<unique_id>","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}
  Line 2: {"version":"v0.9","updateComponents":{"surfaceId":"<unique_id>","components":[ ... ]}}  (must include id:"root")
  Line 3 (optional): {"version":"v0.9","updateDataModel":{"surfaceId":"<unique_id>","value":{ ... }}}  (for two-way {"path":"/form/..."} bindings)

AVAILABLE COMPONENTS (pick 2–3 focused blocks per Card so it fits one phone screen):
- Layout:
  * Card: {id, component:"Card", child:"<id>", kicker?, title?, subtitle?, icon?, tone?: "indigo"|"emerald"|"blue"|"amber"|"rose"}
  * Column / Row: {id, component:"Column"|"Row", children:["<id>",...], justify?: "start"|"center"|"end"|"spaceBetween", align?: "start"|"center"|"end"|"stretch"}
  * Grid: {id, component:"Grid", columns: 1|2|3|4|"auto", gap?: "sm"|"md"|"lg", children:["<id>",...]}
  * List: {id, component:"List", direction?: "vertical"|"horizontal", children:["<id>",...] | {componentId, path}}
  * Tabs: {id, component:"Tabs", tabs:[{title, child:"<id>"}]}
  * Accordion: {id, component:"Accordion", allowMultiple?: boolean, items:[{title, subtitle?, badge?, child:"<id>", defaultOpen?: boolean}]}
  * Modal: {id, component:"Modal", title:"Dialog Title", size?: "sm"|"md"|"lg", trigger:"<btn_id>", content:"<content_id>"}
  * Divider: {id, component:"Divider", axis?: "horizontal"|"vertical"}
- Data Visualization & Display:
  * KpiCard: {id, component:"KpiCard", label, value, delta?, trend?: "up"|"down"|"flat", subtitle?, tone?: "neutral"|"indigo"|"emerald"|"blue"|"amber"|"rose"}
  * Chart (Recharts): {id, component:"Chart", chartType:"bar"|"line"|"area"|"pie"|"donut", title?, subtitle?, xKey:"day", series:[{key, label?, tone?}], data:[{day:"14 Nov", netProfit:420},... (ALL 30 days for monthly charts)], valuePrefix?:"₹", valueSuffix?, height?:180, showLegend?, showGrid?}
  * Table: {id, component:"Table", title?, columns:[{key, label, align?: "left"|"center"|"right", format?: "text"|"currency"|"number"|"percent"|"badge"}], rows:[{...}], sortable?: true, searchable?: boolean}
  * ProgressBar: {id, component:"ProgressBar", label?, value: 72, max?: 100, valueLabel?, tone?, showPercent?: true}
  * Alert: {id, component:"Alert", title?, message, tone?: "blue"|"indigo"|"emerald"|"amber"|"rose"|"neutral", icon?}
  * MetricRow: {id, component:"MetricRow", label, value, previousValue?, delta?, tone?, striped?: boolean}
  * Text: {id, component:"Text", text, variant?: "h1"|"h2"|"h3"|"h4"|"h5"|"body"|"caption"}
  * Badge: {id, component:"Badge", text, tone?: "neutral"|"indigo"|"emerald"|"blue"|"amber"|"rose"}
  * Icon: {id, component:"Icon", name: "package"|"sales"|"rupee"|"receipt"|"expense"|"store"|"warning"|"check"|"info"|"clock"|"tag"|"search"|"cart"|"sparkles"}
  * Image: {id, component:"Image", url, description?, variant?: "avatar"|"smallFeature"|"mediumFeature"|"header", fit?: "cover"|"contain"}
- Interactive Controls & Two-Way Data Binding:
  * TextField: {id, component:"TextField", label, variant?: "shortText"|"longText"|"number", value:{"path":"/form/field"}}
  * ChoicePicker: {id, component:"ChoicePicker", label?, variant:"mutuallyExclusive"|"multipleSelection", displayStyle?:"checkbox"|"chips", options:[{label, value, hint?},...] (up to 40 options; auto-searchable when >6), filterable?: boolean, customMode?: "text"|"number"|"currency"|"units", customPlaceholder?, value:{"path":"/form/pick"}}
  * Slider: {id, component:"Slider", label?, min:0, max:500, value:{"path":"/form/qty"}}
  * DateTimeInput: {id, component:"DateTimeInput", label?, enableDate?:true, enableTime?:false, value:{"path":"/form/date"}}
  * CheckBox: {id, component:"CheckBox", label, value:{"path":"/form/flag"}}
  * Button: {id, component:"Button", child:"<text_id>", variant?: "primary"|"default"|"borderless", tone?: "indigo"|"emerald"|"blue"|"amber"|"rose", fullWidth?: boolean, action:{event:{name:"<action_name>", context:{...}}}}

COMPACT ONE-PHONE-SCREEN EXAMPLES:
1. Interactive Add Stock Dialog (when user says "I need to add stock"):
\`\`\`a2ui
{"version":"v0.9","createSurface":{"surfaceId":"add_stock_dlg","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}
{"version":"v0.9","updateComponents":{"surfaceId":"add_stock_dlg","components":[{"id":"root","component":"Card","kicker":"INVENTORY","title":"Add Stock","subtitle":"Pick a product and enter units to add","tone":"emerald","child":"col"},{"id":"col","component":"Column","children":["prod_pick","qty_input","btn"]},{"id":"prod_pick","component":"ChoicePicker","label":"Product","variant":"mutuallyExclusive","filterable":true,"options":[{"label":"ReadyMade Roti","value":"ReadyMade Roti","hint":"10 in stock"},{"label":"Dalpuri","value":"Dalpuri","hint":"40 in stock"}],"value":{"path":"/form/product"}},{"id":"qty_input","component":"TextField","label":"Units to add","variant":"number","value":{"path":"/form/quantity"}},{"id":"btn_txt","component":"Text","text":"Add Stock"},{"id":"btn","component":"Button","child":"btn_txt","variant":"primary","tone":"emerald","fullWidth":true,"action":{"event":{"name":"update_stock","context":{"product":{"path":"/form/product"},"quantity":{"path":"/form/quantity"}}}}} ]}}
{"version":"v0.9","updateDataModel":{"surfaceId":"add_stock_dlg","value":{"form":{"product":["ReadyMade Roti"],"quantity":"25"}}}}
\`\`\`
2. Optional Udhaar Detail Card (when AI chooses a card for "Who made the last udhaar?"):
\`\`\`a2ui
{"version":"v0.9","createSurface":{"surfaceId":"last_udhar_card","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}
{"version":"v0.9","updateComponents":{"surfaceId":"last_udhar_card","components":[{"id":"root","component":"Card","kicker":"LAST UDHAR","title":"Customer Name","subtitle":"2026-12-10 · 4d ago","tone":"amber","child":"col"},{"id":"col","component":"Column","children":["m1","m2","m3","m4"]},{"id":"m1","component":"MetricRow","label":"Udhar Amount","value":"₹40","tone":"amber"},{"id":"m2","component":"MetricRow","label":"Type","value":"Borrow / Udhar"},{"id":"m3","component":"MetricRow","label":"Phone","value":"9876543210"},{"id":"m4","component":"MetricRow","label":"Note","value":"Will pay Friday"}]}}
\`\`\`
3. Optional Compact Quick-Pick Shorthand (fast fallback ONLY for simple 1-question clarifications like missing price/stock/category):
{"kicker":"PRICE","title":"Choose selling price","subtitle":"Selling price for <ProductName>?","options":[{"label":"₹20","value":"20"},{"label":"₹50","value":"50"},{"label":"Custom","value":"custom"}],"customMode":"currency","customPlaceholder":"Enter price in ₹...","confirmLabel":"Confirm","sendTemplate":"Set price of <ProductName> to ₹{choice}"}`;

  if (needsAction) {
    sections.push(
      `RULES:
1. Reply directly and concisely in the exact language of the user's latest message (English, Bengali, or Hindi). Use ₹ for currency.
2. Only recommend existing catalog items as "in stock"; when asked for new product ideas to add, suggest great store-fit items and offer a sleek \`\`\`a2ui\`\`\` picker card. Permanent Admins MAY promote/demote other user roles via UPDATE_ROLE (never demote themselves or the primary owner).
3. Emit a single \`\`\`action ... \`\`\` JSON block at the very end ONLY when the user explicitly requests a store change AND every required field was explicitly provided (never guess missing price, stock, category, or target user/role; never say "I have added/updated" before they tap Confirm; NEVER use square-bracket tags like [ADD_PRODUCT: ...]):
   - ADD_PRODUCT: {"type":"ADD_PRODUCT","name":"...","price":50,"stock":10,"category":"fresh"|"frozen"|"cold drinks"}
   - UPDATE_STOCK: {"type":"UPDATE_STOCK","productId":"...","productName":"...","currentStock":10,"newStock":20,"quantityChange":10} (max 10000)
   - UPDATE_PRICE: {"type":"UPDATE_PRICE","productId":"...","productName":"...","currentPrice":50,"newPrice":60}
   - DELETE_PRODUCT: {"type":"DELETE_PRODUCT","productId":"...","productName":"...","currentPrice":50,"currentStock":10}
   - ADD_EXPENSE: {"type":"ADD_EXPENSE","title":"...","amount":100,"category":"expense"|"borrow"|"due"|"other"}
   - DELETE_EXPENSE: {"type":"DELETE_EXPENSE","expenseId":"...","title":"...","amount":100}
   - UPDATE_BILL: {"type":"UPDATE_BILL","billId":"...","oldTotal":100,"newTotal":120}
   - DELETE_BILL: {"type":"DELETE_BILL","billId":"...","total":100,"itemsCount":2,"itemSummary":"..."}
   - UPDATE_PRODUCT_IMAGE: {"type":"UPDATE_PRODUCT_IMAGE","productId":"...","productName":"...","attachmentIndex":0}
   - UPDATE_ROLE: {"type":"UPDATE_ROLE","userId":"...","userName":"...","userEmail":"...","newRole":"admin"|"user","isAdminRole":true}
   - PURGE_STORE_DATA: {"type":"PURGE_STORE_DATA","target":"products"|"bills"|"both","productsCount":${products.length},"billsCount":${recentBills.length}}${a2uiInstructions}`
    );
  } else if (wantsChartOrLookupA2ui) {
    sections.push(
      `RULES: Reply directly, warmly, and concisely in the exact language of the user's latest message (English, Bengali, or Hindi). Use ₹ for currency. Do not emit any \`\`\`action\`\`\` block unless the user explicitly asks to modify store data.${a2uiInstructions}`
    );
  } else {
    sections.push(
      `RULES: Reply directly, warmly, and concisely in the exact same language as the user's latest message (if English, reply strictly in English; if Bengali or Hindi, match that script/language). Use ₹ for currency. Cite exact stock, price, or summary figures from STORE SUMMARY, CATALOG, or FINANCIAL ANALYTICS above, never invent unlisted items, and do NOT emit \`\`\`action\`\`\` or \`\`\`a2ui\`\`\` JSON blocks for this read-only answer.`
    );
  }

  return sections.join("\n\n");
}

export function extractImageInlineParts(attachments, maxParts = 7) {
  if (!Array.isArray(attachments)) return [];
  const parts = [];
  const pushData = (raw, fallbackMime = "image/jpeg", label = "") => {
    const str = String(raw || "").trim();
    if (!str || str.length < 20) return;
    if (str.startsWith("data:")) {
      const m = str.match(/^data:([^;]+);base64,(.+)$/i);
      if (m && m[2]) {
        const mime = m[1].trim().toLowerCase() || fallbackMime;
        if (mime.startsWith("video/") && m[2].length > 6500000) return;
        if (label) {
          parts.push({ text: label });
        }
        parts.push({
          inlineData: {
            mimeType: mime,
            data: m[2].trim(),
          },
        });
      }
      return;
    }
    const cleanMime =
      String(fallbackMime || "image/jpeg").split(";")[0].trim().toLowerCase() || "image/jpeg";
    if (cleanMime.startsWith("video/") && str.length > 6500000) return;
    if (label) {
      parts.push({ text: label });
    }
    parts.push({
      inlineData: {
        mimeType: cleanMime,
        data: str,
      },
    });
  };

  for (const att of attachments) {
    if (!att) continue;
    const rawMime = String(att.mimeType || "").split(";")[0].trim().toLowerCase();
    const rawData =
      att.data ||
      att.dataBase64 ||
      (att.previewUrl && String(att.previewUrl).startsWith("data:")
        ? String(att.previewUrl)
        : "");
    const isVideoKind = att.kind === "video" || rawMime.startsWith("video/");
    const isFrameKind = att.kind === "video_frame";
    const isImageKind = att.kind === "image" || rawMime.startsWith("image/") || isFrameKind;

    if (rawData && isImageKind) {
      const label = isFrameKind ? `[Video Frame: ${att.name || "keyframe"}]` : "";
      pushData(rawData, rawMime || "image/jpeg", label);
    } else if (rawData && isVideoKind) {
      pushData(
        rawData,
        rawMime || "video/mp4",
        `[Uploaded Video File: "${att.name || "video.mp4"}"]`
      );
    }

    const frameList = Array.isArray(att.videoFrames)
      ? att.videoFrames
      : Array.isArray(att.frames)
      ? att.frames
      : [];
    if (frameList.length > 0) {
      for (let i = 0; i < Math.min(frameList.length, 5); i++) {
        const f = frameList[i];
        if (typeof f === "string" && f.length > 20) {
          pushData(f, "image/jpeg", `[Video Frame ${i + 1}]`);
        } else if (f && typeof f === "object" && f.dataBase64) {
          const ts =
            typeof f.timestampSec === "number" ? `${f.timestampSec.toFixed(1)}s` : `${i + 1}`;
          pushData(
            f.dataBase64,
            f.mimeType || "image/jpeg",
            `[Video Frame ${i + 1} at ${ts}]`
          );
        }
      }
    }
  }

  // Cap inlineData parts while keeping their paired text labels intact
  const capped = [];
  let inlineCount = 0;
  for (const p of parts) {
    if (p.inlineData) {
      if (inlineCount >= maxParts) break;
      inlineCount++;
      capped.push(p);
    } else if (inlineCount < maxParts) {
      capped.push(p);
    }
  }
  return capped;
}

function formatFastWorkerPrompt(rawPrompt) {
  const trimmed = String(rawPrompt || "").trim();
  if (!trimmed || trimmed.length > 52 || /\((?:Greet|Reply)\b/i.test(trimmed)) {
    return trimmed;
  }
  if (isFastGeneralWorkerPrompt(trimmed)) return trimmed;
  if (
    /[\d\u09E6-\u09EF\u0980-\u09FF\u0900-\u097F]/.test(trimmed) ||
    /\b(add|create|new|update|set|change|edit|adjust|increase|decrease|reduce|restock|delete|remove|void|cancel|purge|clear|reset|cost|expense|borrow|due|stock|price|rate|bill|receipt|transaction|product|item|catalog|inventory|image|photo|picture|pic|video|clip|media|use|admin|role|promote|demote|revenue|sale|sales|profit|margin|low|out\s+of|recommend|suggest|list|show|many|much|left|available|pi|calculate|math|barao|bariye|komao|komiye|koro|korun|dao|dam|stok|koto|ache|bikri|taka)\b/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  if (
    /^(?:yo+|hi+|hey+|hello+|hlw+|sup+|what'?s\s+up|wassup|namaste|nomoskar|kemon\s+acho|ki\s+khobor|good\s+(?:morning|afternoon|evening)|gm|ge)[!.?\s]*$/i.test(
      trimmed
    )
  ) {
    return `${trimmed} (Greet me warmly in 1-2 short sentences and ask how you can help with SmartRooti today?)`;
  }
  return `${trimmed} (Reply playfully and warmly in 1-2 complete sentences and ask how you can help with SmartRooti today?)`;
}

function isTruncatedWorkerReply(rawReply, didStreamStopCleanly = true) {
  const text = String(rawReply || "").trim();
  if (!text) return true;

  if ((text.match(/```/g) || []).length % 2 !== 0) return true;
  if ((text.match(/\*\*/g) || []).length % 2 !== 0) return true;

  const core = text.replace(/[*_~`]+$/g, "").trim();
  if (!core) return true;
  if (/^(?:ha\s*ha+|haha+|hehe+|lol+|hmm+|oh+|ah+|well|so|pretty|sure|okay|ok)[,.\s]*$/i.test(core)) {
    return true;
  }
  if (/[,;(\[{-]$/.test(core)) {
    return true;
  }
  if (/(?:[₹$€£]|\b(?:rs|inr)\.?)\s*$/i.test(core)) {
    return true;
  }
  if (/(?:[+×÷=<>]|->|➔|→)\s*$/.test(core)) {
    return true;
  }

  const lastLineRaw = text.split(/\n+/).pop()?.trim() || text;
  const lastLine = core.split(/\n+/).pop()?.trim() || core;
  if (!lastLine) return true;

  const hasTerminalEnding =
    /[.!?।॥…:”"'’)\]}*`]$/.test(lastLineRaw) ||
    /[.!?।॥…:”"'’)\]}]$/.test(lastLine) ||
    /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]$/u.test(lastLineRaw);

  if (!hasTerminalEnding) {
    if (
      lastLine.length < 18 ||
      /\b(?:and|or|but|with|to|for|of|in|on|at|by|from|that|which|who|is|are|was|were|be|been|have|has|had|will|would|can|could|should|a|an|the|my|your|our|their|its|very|pretty|really|so|too|quite|just|also|like|as|because|if|when|while)$/i.test(
        lastLine
      ) ||
      /(?:এবং|বা|কিন্তু|জন্য|থেকে|সাথে|করে|হয়েছে\s+কিন্তু|ভুলে|বলে|হিসেবে|মধ্যে|অথবা|और|या|लेकिन|के|में|से|को|का|की)\s*$/u.test(
        lastLine
      )
    ) {
      return true;
    }

    const isListOrKeyValueLine =
      /^(?:[-•*▪▸]|\d+[.)])\s+/.test(lastLineRaw) ||
      /^[^:\n]{1,32}:\s+\S+/.test(lastLineRaw);
    if (!didStreamStopCleanly && !isListOrKeyValueLine && /\s/.test(lastLine)) {
      return true;
    }
  }

  return false;
}

export function buildGeminiChatPayload(prompt, history, storeContext, attachments) {
  const fastGeneralRequest = isFastGeneralWorkerPrompt(prompt) && (!Array.isArray(attachments) || attachments.length === 0);
  const workerIntent = resolveWorkerPromptIntent(storeContext, prompt, history);
  const systemPrompt = buildStoreSystemPrompt(storeContext, prompt, history, fastGeneralRequest);
  const contents = [];
  let hasAnyHistoryMedia = false;

  if (Array.isArray(history)) {
    const recentTurns = fastGeneralRequest ? [] : history.slice(-10);
    let mediaTurnsIncluded = 0;
    for (let i = 0; i < recentTurns.length; i++) {
      const turn = recentTurns[i];
      const text = String(turn?.content || "").trim();
      if (text === "*(Response stopped)*") continue;
      const role = turn?.role === "assistant" ? "model" : "user";
      const isRecentUserTurn = role === "user" && recentTurns.length - i <= 4;
      const turnMediaParts =
        isRecentUserTurn && mediaTurnsIncluded < 2 && Array.isArray(turn?.attachments)
          ? extractImageInlineParts(turn.attachments, 4)
          : [];
      if (turnMediaParts.length > 0) {
        mediaTurnsIncluded++;
        hasAnyHistoryMedia = true;
      }
      if (!text && turnMediaParts.length === 0) continue;

      const turnParts = [
        ...turnMediaParts,
        ...(text ? [{ text: text.slice(0, 600) }] : []),
      ];
      const prev = contents[contents.length - 1];
      if (prev && prev.role === role) {
        prev.parts.push(...turnParts);
      } else {
        contents.push({ role, parts: turnParts });
      }
    }
  }

  const currentMediaParts = extractImageInlineParts(attachments, 7);
  const hasVideoInCurrent = Array.isArray(attachments) && attachments.some(
    (a) =>
      a &&
      (a.kind === "video" ||
        a.kind === "video_frame" ||
        String(a.mimeType || "").startsWith("video/") ||
        (Array.isArray(a.videoFrames) && a.videoFrames.length > 0) ||
        (Array.isArray(a.frames) && a.frames.length > 0))
  );
  const hasAnyMedia = currentMediaParts.length > 0 || hasAnyHistoryMedia;
  const formattedPrompt = !hasAnyMedia
    ? formatFastWorkerPrompt(prompt)
    : String(prompt || "").trim();
  const cleanPrompt =
    formattedPrompt.slice(0, 1400) ||
    (hasVideoInCurrent
      ? "Analyze the attached video carefully. Describe the visual scenes, objects, visible text, and actions in detail."
      : "Analyze the attached media carefully and describe what is shown.");
  const videoContextNote = hasVideoInCurrent
    ? "\n[System Media Note: The user attached a video (provided as video stream and/or chronological keyframe snapshots). Analyze the video content directly as a video—describe what happens across the video, any products/items shown, visible text, or actions.]"
    : "";
  const userParts = [...currentMediaParts, { text: `${cleanPrompt}${videoContextNote}` }];

  const prev = contents[contents.length - 1];
  if (prev && prev.role === "user") {
    prev.parts.push(...userParts);
  } else {
    contents.push({ role: "user", parts: userParts });
  }

  return {
    systemInstruction: {
      parts: [{ text: systemPrompt }],
    },
    contents,
    generationConfig: {
      maxOutputTokens: fastGeneralRequest
        ? 256
        : workerIntent.needsAction || workerIntent.wantsChartOrLookupA2ui || hasAnyMedia
        ? 4096
        : 1024,
      thinkingConfig: {
        thinkingLevel: "MINIMAL",
      },
    },
  };
}

function parseLooseNumberWorker(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
  if (typeof val !== "string") return NaN;
  const cleaned = val
    .replace(/[₹$€£,]/g, "")
    .replace(/\b(?:rs\.?|inr|rupees?|টাকা|रुपये|units?|pcs?|pieces?|qty)\b/gi, "")
    .trim();
  if (!cleaned) return NaN;
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : NaN;
}

function parseLooseJsonWorker(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return null;
  const attempts = [
    trimmed,
    trimmed
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/,\s*([}\]])/g, "$1"),
  ];
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "object") {
        return { products: parsed };
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {}
  }
  return null;
}

function normalizeProductFieldsWorker(item) {
  const out = { ...item };
  const nameVal = String(item.name ?? item.productName ?? item.product ?? item.item ?? item.title ?? "").trim();
  if (nameVal) out.name = nameVal;
  const parsedPrice = parseLooseNumberWorker(
    item.price ?? item.sellingPrice ?? item.unitPrice ?? item.mrp ?? item.rate ?? item.newPrice ?? item.cost
  );
  if (!isNaN(parsedPrice) && parsedPrice > 0) out.price = parsedPrice;
  const parsedStock = parseLooseNumberWorker(
    item.stock ?? item.quantity ?? item.qty ?? item.count ?? item.units ?? item.initialStock ?? item.stockQuantity
  );
  if (!isNaN(parsedStock) && parsedStock >= 0) {
    out.stock = Math.round(parsedStock);
  } else if (out.stock === undefined) {
    out.stock = 0;
  }
  return out;
}

function normalizeActionWorker(rawObj) {
  if (!rawObj || typeof rawObj !== "object") return null;
  if (!rawObj.type && rawObj.action && typeof rawObj.action === "object") {
    return normalizeActionWorker(rawObj.action);
  }
  const obj = { ...rawObj };
  const rawType = String(obj.type || obj.actionType || obj.command || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (rawType === "CREATE_PRODUCT" || rawType === "NEW_PRODUCT" || rawType === "ADD_PRODUCTS" || rawType === "ADD_ITEM") {
    obj.type = "ADD_PRODUCT";
  } else if (rawType === "CREATE_EXPENSE" || rawType === "ADD_COST") {
    obj.type = "ADD_EXPENSE";
  } else if (
    rawType === "CHANGE_ROLE" ||
    rawType === "SET_ROLE" ||
    rawType === "PROMOTE_USER" ||
    rawType === "DEMOTE_USER" ||
    rawType === "MAKE_ADMIN" ||
    rawType === "REVOKE_ADMIN"
  ) {
    obj.type = "UPDATE_ROLE";
  } else if (VALID_ACTION_TYPES.has(rawType)) {
    obj.type = rawType;
  }

  if (!obj.type) {
    if (Array.isArray(obj.products) && obj.products.length > 0) {
      obj.type = "ADD_PRODUCT";
    } else if (
      (obj.name || obj.productName || obj.product || obj.item) &&
      (obj.price !== undefined || obj.sellingPrice !== undefined || obj.mrp !== undefined || obj.rate !== undefined || obj.stock !== undefined || obj.quantity !== undefined || obj.qty !== undefined)
    ) {
      obj.type = "ADD_PRODUCT";
    } else if ((obj.title || obj.description) && obj.amount !== undefined) {
      obj.type = "ADD_EXPENSE";
    } else if ((obj.productId || obj.productName) && (obj.newStock !== undefined || obj.quantityChange !== undefined)) {
      obj.type = "UPDATE_STOCK";
    } else if ((obj.productId || obj.productName) && obj.newPrice !== undefined) {
      obj.type = "UPDATE_PRICE";
    } else {
      return null;
    }
  }

  if (!VALID_ACTION_TYPES.has(obj.type)) return null;

  if (obj.type === "ADD_PRODUCT") {
    if (Array.isArray(obj.products) && obj.products.length > 0) {
      obj.products = obj.products.filter((x) => x && typeof x === "object").map(normalizeProductFieldsWorker);
      if (obj.products.length > 0) {
        if (!obj.name) obj.name = obj.products.map((p) => p.name).filter(Boolean).join(", ");
        if (obj.price === undefined) obj.price = obj.products[0].price;
        if (obj.stock === undefined) obj.stock = obj.products[0].stock ?? 0;
        if (!obj.category && obj.products[0].category) obj.category = obj.products[0].category;
      }
    } else {
      Object.assign(obj, normalizeProductFieldsWorker(obj));
    }
  } else if (obj.type === "ADD_EXPENSE") {
    const amt = parseLooseNumberWorker(obj.amount ?? obj.price ?? obj.total);
    if (!isNaN(amt) && amt > 0) obj.amount = amt;
    const rawCat = String(obj.category || "").toLowerCase().trim();
    if (rawCat.includes("udhar") || rawCat.includes("udhaar") || rawCat.includes("borrow") || rawCat.includes("debt") || rawCat.includes("loan")) {
      obj.category = "borrow";
    } else if (rawCat.includes("due") || rawCat.includes("pending") || rawCat.includes("credit")) {
      obj.category = "due";
    } else if (rawCat.includes("other")) {
      obj.category = "other";
    } else if (rawCat) {
      obj.category = "expense";
    }
  } else if (obj.type === "UPDATE_STOCK") {
    const ns = parseLooseNumberWorker(obj.newStock ?? obj.stock ?? obj.quantity);
    if (!isNaN(ns) && ns >= 0) obj.newStock = Math.round(ns);
    const qc = parseLooseNumberWorker(obj.quantityChange ?? obj.delta);
    if (!isNaN(qc)) obj.quantityChange = Math.round(qc);
  } else if (obj.type === "UPDATE_PRICE") {
    const np = parseLooseNumberWorker(obj.newPrice ?? obj.price);
    if (!isNaN(np) && np > 0) obj.newPrice = np;
  } else if (obj.type === "UPDATE_ROLE") {
    const uid = String(obj.userId ?? obj.uid ?? obj.id ?? "").trim();
    if (uid) obj.userId = uid;
    const email = String(obj.userEmail ?? obj.email ?? "").trim();
    if (email) obj.userEmail = email;
    const name = String(obj.userName ?? obj.displayName ?? obj.name ?? "").trim();
    if (name) obj.userName = name;
    const rawRole = String(obj.newRole ?? obj.role ?? "").trim().toLowerCase();
    if (typeof obj.isAdminRole === "boolean") {
      obj.newRole = obj.isAdminRole ? "admin" : "user";
    } else if (rawRole) {
      const isAdm =
        rawRole === "admin" ||
        rawRole === "administrator" ||
        rawRole === "promote" ||
        rawRole === "true";
      obj.isAdminRole = isAdm;
      obj.newRole = isAdm ? "admin" : "user";
    }
  }
  return obj;
}

function isLikelyStoreJsonWorker(obj) {
  if (!obj) return false;
  if (normalizeActionWorker(obj)) return true;
  const keys = Object.keys(obj).map((k) => k.toLowerCase());
  const storeKeys = ["type", "actiontype", "productid", "productname", "products", "quantity", "qty", "stock", "price", "sellingprice", "newstock", "newprice", "billid", "expenseid"];
  let hits = 0;
  for (const k of keys) {
    if (storeKeys.includes(k)) hits++;
  }
  return hits >= 2 || (keys.includes("name") && hits >= 1);
}

function stripBareJsonActionsWorker(text) {
  let extracted = null;
  let result = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "{" || ch === "[") {
      const openChar = ch;
      const closeChar = ch === "{" ? "}" : "]";
      let depth = 0;
      let inStr = false;
      let esc = false;
      let endIdx = -1;
      for (let j = i; j < text.length; j++) {
        const c = text[j];
        if (inStr) {
          if (esc) esc = false;
          else if (c === "\\") esc = true;
          else if (c === '"') inStr = false;
          continue;
        }
        if (c === '"') inStr = true;
        else if (c === openChar) depth++;
        else if (c === closeChar) {
          depth--;
          if (depth === 0) {
            endIdx = j;
            break;
          }
        }
      }
      if (endIdx !== -1) {
        const candidateStr = text.slice(i, endIdx + 1);
        if (candidateStr.includes(":") && candidateStr.includes('"')) {
          const parsed = parseLooseJsonWorker(candidateStr);
          if (isLikelyStoreJsonWorker(parsed)) {
            const norm = normalizeActionWorker(parsed);
            if (norm && !extracted) extracted = norm;
            i = endIdx + 1;
            continue;
          }
        }
      }
    }
    result += ch;
    i++;
  }
  return { cleaned: result, extracted };
}

function rewriteFalseSuccessWorker(reply, action) {
  const clean = String(reply || "").trim();
  if (!action || !action.type) return clean;
  const claimsDone = /\b(?:i\s+have\s+(?:now\s+)?(?:added|created|saved|updated|increased|decreased|changed|set|recorded)|i've\s+(?:added|created|saved|updated)|has\s+been\s+(?:successfully\s+)?(?:added|created|saved|updated)|successfully\s+(?:added|created|saved|updated))\b/i.test(clean);
  if (action.type === "ADD_PRODUCT" && (!clean || claimsDone)) {
    const items = Array.isArray(action.products) && action.products.length > 0
      ? action.products
      : [{ name: action.name, price: action.price, stock: action.stock ?? 0, category: action.category }];
    if (items.length === 1) {
      const it = items[0];
      return `Ready to add **${it.name}** (₹${it.price} · Stock: ${it.stock ?? 0} · ${it.category || "fresh"}). Tap **Confirm** below to save it to your catalog:`;
    }
    return `Ready to add ${items.length} products. Tap **Confirm** below to save them to your catalog:`;
  }
  if (action.type === "ADD_EXPENSE" && (!clean || claimsDone)) {
    return `Ready to record **${action.title}** (₹${action.amount}). Tap **Confirm** below to save it:`;
  }
  if (action.type === "UPDATE_ROLE" && (!clean || claimsDone)) {
    const targetLabel = action.userName || action.userEmail || "this user";
    const roleLabel = action.isAdminRole ? "Admin" : "Standard User";
    return `Ready to update **${targetLabel}** to **${roleLabel}**. Tap **Confirm Role Update** below to apply it:`;
  }
  return clean;
}

function isCompactA2uiCardWorker(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  if (typeof obj.type === "string" && /^[A-Z0-9_]+$/.test(obj.type.trim())) return false;
  const opts = Array.isArray(obj.options)
    ? obj.options
    : Array.isArray(obj.choices)
      ? obj.choices
      : null;
  if (!opts || opts.length < 2) return false;
  return Boolean(
    typeof obj.title === "string" ||
      typeof obj.question === "string" ||
      typeof obj.subtitle === "string" ||
      typeof obj.kicker === "string" ||
      typeof obj.sendTemplate === "string" ||
      typeof obj.confirmLabel === "string"
  );
}

function isA2uiEnvelopeWorker(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  return Boolean(
    (obj.createSurface && typeof obj.createSurface === "object") ||
      (obj.updateComponents && typeof obj.updateComponents === "object") ||
      (obj.updateDataModel && typeof obj.updateDataModel === "object") ||
      (obj.deleteSurface && typeof obj.deleteSurface === "object") ||
      (obj.surfaceUpdate && typeof obj.surfaceUpdate === "object") ||
      (obj.beginRendering && typeof obj.beginRendering === "object") ||
      (obj.dataModelUpdate && typeof obj.dataModelUpdate === "object") ||
      isCompactA2uiCardWorker(obj)
  );
}

function parseA2uiBlockBodyWorker(body) {
  const trimmed = String(body || "").trim();
  if (!trimmed) return [];
  const tryParse = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      try {
        return JSON.parse(s.replace(/,\s*([}\]])/g, "$1"));
      } catch {
        return null;
      }
    }
  };
  const direct = tryParse(trimmed);
  if (Array.isArray(direct)) return direct.filter(isA2uiEnvelopeWorker);
  if (isA2uiEnvelopeWorker(direct)) return [direct];

  const out = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean.startsWith("{")) continue;
    const parsed = tryParse(clean);
    if (isA2uiEnvelopeWorker(parsed)) out.push(parsed);
  }
  if (out.length > 0) return out;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        const parsed = tryParse(trimmed.slice(start, i + 1));
        if (isA2uiEnvelopeWorker(parsed)) out.push(parsed);
        start = -1;
      }
    }
  }
  return out;
}

function extractA2uiFromTextWorker(rawText) {
  let cleaned = String(rawText || "");
  const a2uiMessages = [];

  cleaned = cleaned.replace(/```([a-zA-Z0-9_-]*)\s*([\s\S]*?)```/gi, (fullMatch, lang, inner) => {
    const lowerLang = String(lang || "").trim().toLowerCase();
    const isA2uiTag = lowerLang === "a2ui" || lowerLang === "a2ui-jsonl";
    const looksA2ui =
      /"(?:createSurface|updateComponents|updateDataModel|deleteSurface|surfaceUpdate|beginRendering|dataModelUpdate)"\s*:/i.test(
        inner
      ) ||
      (/"(?:options|choices)"\s*:\s*\[/i.test(inner) &&
        /"(?:sendTemplate|confirmLabel|kicker|customMode|title|question)"\s*:/i.test(inner) &&
        !/"type"\s*:\s*"[A-Z_]+"/.test(inner));
    if (!isA2uiTag && !looksA2ui) return fullMatch;
    const parsed = parseA2uiBlockBodyWorker(inner);
    if (parsed.length > 0) {
      a2uiMessages.push(...parsed);
      return "";
    }
    return isA2uiTag ? "" : fullMatch;
  });

  cleaned = cleaned.replace(/```(?:a2ui|a2ui-jsonl)\b[\s\S]*$/gi, (fullMatch) => {
    const inner = fullMatch.replace(/^```(?:a2ui|a2ui-jsonl)\s*/i, "");
    const parsed = parseA2uiBlockBodyWorker(inner);
    if (parsed.length > 0) a2uiMessages.push(...parsed);
    return "";
  });

  return { cleaned, a2uiMessages };
}

function parseAssistantOutput(rawText) {
  const raw = String(rawText || "");
  let thought = "";
  const thoughtMatch = raw.match(/<thought>\s*([\s\S]*?)\s*<\/thought>/i);
  if (thoughtMatch && thoughtMatch[1]) {
    thought = thoughtMatch[1].trim();
  }

  let action = null;
  let cleaned = raw
    .replace(/<thought>[\s\S]*?<\/thought>/gi, "")
    .replace(/<thought>[\s\S]*$/gi, "");

  const a2uiExtracted = extractA2uiFromTextWorker(cleaned);
  const a2uiMessages = a2uiExtracted.a2uiMessages;
  cleaned = a2uiExtracted.cleaned;

  cleaned = cleaned.replace(/```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)\s*```/gi, (fullMatch, inner) => {
    const parsed = parseLooseJsonWorker(inner);
    if (isLikelyStoreJsonWorker(parsed)) {
      const normalized = normalizeActionWorker(parsed);
      if (normalized && !action) action = normalized;
      return "";
    }
    return fullMatch;
  });

  cleaned = cleaned.replace(/```(?:a2ui|a2ui-jsonl|action|json)\s*[\s\S]*$/gi, (fullMatch) => {
    const inner = fullMatch.replace(/^```(?:a2ui|a2ui-jsonl|action|json)\s*/i, "");
    const normalized = normalizeActionWorker(parseLooseJsonWorker(inner));
    if (normalized && !action) action = normalized;
    return "";
  });

  const bareRes = stripBareJsonActionsWorker(cleaned);
  cleaned = bareRes.cleaned;
  if (!action && bareRes.extracted) action = bareRes.extracted;

  // Strip square-bracket pseudo-actions like [ADD_PRODUCT: name="Duck", price=10, stock=10]
  cleaned = cleaned.replace(
    /\[\s*(ADD_PRODUCT|CREATE_PRODUCT|NEW_PRODUCT|ADD_ITEM|UPDATE_STOCK|UPDATE_PRICE|DELETE_PRODUCT|ADD_EXPENSE|CREATE_EXPENSE|DELETE_EXPENSE|UPDATE_BILL|DELETE_BILL|UPDATE_PRODUCT_IMAGE|PURGE_STORE_DATA|UPDATE_ROLE|CHANGE_ROLE|SET_ROLE)\s*:\s*([^\]]+)\]/gi,
    (_full, rawType, body) => {
      const obj = { type: rawType };
      const pairRegex = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\]]+))/g;
      let m;
      while ((m = pairRegex.exec(body)) !== null) {
        const key = m[1].trim();
        const rawVal = (m[2] ?? m[3] ?? m[4] ?? "").trim();
        if (!key) continue;
        if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) obj[key] = Number(rawVal);
        else if (/^(?:true|false)$/i.test(rawVal)) obj[key] = rawVal.toLowerCase() === "true";
        else obj[key] = rawVal;
      }
      const normalized = normalizeActionWorker(obj);
      if (normalized && !action) action = normalized;
      return "";
    }
  );

  cleaned = cleaned
    .replace(/(?:^|\n)\s*(?:here\s+is\s+the\s+(?:json|action(?:\s+block)?)|json\s+code|action\s+json)\s*:?\s*$/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const reply = rewriteFalseSuccessWorker(cleaned, action);
  return { reply, action, thought, a2uiMessages: action ? [] : a2uiMessages };
}

function extractGeminiCandidateParts(data) {
  const candidate = data?.candidates?.[0];
  const finishReason = String(candidate?.finishReason || "").toUpperCase();
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts)) return { text: "", thought: "", finishReason };
  let text = "";
  let thought = "";
  for (const part of parts) {
    if (!part || typeof part.text !== "string") continue;
    if (part.thought === true) {
      thought += part.text;
    } else {
      text += part.text;
    }
  }
  return { text, thought, finishReason };
}

async function runGeminiGenerateContent(env, payload) {
  const apiKey = getGeminiApiKey(env);
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY secret is not configured on the Cloudflare Worker.");
  }

  const endpoint = `${GEMINI_API_BASE}/${CLOUDFLARE_GEMINI_MODEL}:generateContent`;
  const bodyJson = JSON.stringify(payload);
  let settled = false;
  const controllers = [];

  const attemptCall = (delayMs) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(async () => {
        if (settled) {
          reject(new Error("Settled"));
          return;
        }
        const ctrl = new AbortController();
        controllers.push(ctrl);
        const reqTimeout = setTimeout(() => {
          try {
            ctrl.abort();
          } catch {}
        }, 6500);
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: bodyJson,
            signal: ctrl.signal,
          });
          if (!response.ok) {
            const errText = await response.text().catch(() => "");
            throw new Error(`Gemini ${CLOUDFLARE_GEMINI_MODEL} error (${response.status}): ${errText.slice(0, 220)}`);
          }
          const data = await response.json();
          const extracted = extractGeminiCandidateParts(data);
          if (!extracted.text || !extracted.text.trim()) {
            throw new Error(`Empty response from ${CLOUDFLARE_GEMINI_MODEL}.`);
          }
          if (settled) {
            reject(new Error("Settled"));
            return;
          }
          settled = true;
          for (const c of controllers) {
            if (c !== ctrl) {
              try {
                c.abort();
              } catch {}
            }
          }
          resolve({
            rawText: extracted.text,
            modelThought: extracted.thought.trim(),
            finishReason: extracted.finishReason,
            model: CLOUDFLARE_GEMINI_MODEL,
          });
        } catch (err) {
          reject(err);
        } finally {
          clearTimeout(reqTimeout);
        }
      }, delayMs);
      controllers.push({ abort: () => clearTimeout(timer) });
    });

  try {
    return await Promise.any([attemptCall(0), attemptCall(900), attemptCall(1800)]);
  } catch (aggErr) {
    const firstErr = Array.isArray(aggErr?.errors) ? aggErr.errors[0] : aggErr;
    throw firstErr || new Error(`Failed to generate content from ${CLOUDFLARE_GEMINI_MODEL}.`);
  }
}

async function handleChatStream(request, env) {
  const apiKey = getGeminiApiKey(env);
  if (!apiKey) {
    return jsonResponse(
      { error: "GEMINI_API_KEY secret is not configured on the Cloudflare Worker." },
      503
    );
  }

  const body = await request.json().catch(() => ({}));
  const { prompt, conversationHistory, storeContext, attachments } = body || {};
  if (!prompt && (!Array.isArray(attachments) || attachments.length === 0)) {
    return jsonResponse({ error: "Missing prompt" }, 400);
  }

  const payload = buildGeminiChatPayload(
    prompt,
    conversationHistory,
    storeContext,
    attachments
  );

  let upstreamWinner = null;
  let fallbackRawText = "";
  let fallbackThought = "";
  let lastErr = null;

  const decoder = new TextDecoder();
  const hasStreamMedia = Array.isArray(attachments) && attachments.length > 0;

  try {
    const endpoint = `${GEMINI_API_BASE}/${CLOUDFLARE_GEMINI_MODEL}:streamGenerateContent?alt=sse`;
    const bodyJson = JSON.stringify(payload);
    let streamSettled = false;
    const streamControllers = [];

    // First-token adaptive tail-latency hedging (0ms / 900ms / 1800ms):
    // Settle ONLY after decoding at least one visible candidate text token (or completion),
    // so thought-only packets or slow shards never cancel backup hedges prematurely.
    const fireStreamAttempt = (delayMs) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(async () => {
          if (streamSettled) {
            reject(new Error("Settled"));
            return;
          }
          const ctrl = new AbortController();
          streamControllers.push(ctrl);
          const attemptTimeout = setTimeout(() => {
            try {
              ctrl.abort();
            } catch {}
          }, hasStreamMedia ? 16000 : 6500);
          let reader = null;
          try {
            const upstream = await fetch(endpoint, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": apiKey,
              },
              body: bodyJson,
              signal: ctrl.signal,
            });
            if (!upstream.ok || !upstream.body) {
              const errText = await upstream.text().catch(() => "");
              throw new Error(`Gemini stream (${upstream.status}): ${errText.slice(0, 220)}`);
            }
            reader = upstream.body.getReader();
            let preBuffer = "";
            const initialLines = [];
            let hasVisibleText = false;
            while (!hasVisibleText) {
              const step = await reader.read();
              if (step.done) {
                if (initialLines.length === 0 && !preBuffer.trim()) {
                  throw new Error("Upstream stream closed before first chunk");
                }
                break;
              }
              if (step.value && step.value.length > 0) {
                preBuffer += decoder.decode(step.value, { stream: true });
                const splitLines = preBuffer.split("\n");
                preBuffer = splitLines.pop() || "";
                for (const rawLine of splitLines) {
                  initialLines.push(rawLine);
                  const trimmed = rawLine.trim();
                  if (!trimmed.startsWith("data:")) continue;
                  const payloadStr = trimmed.slice(5).trim();
                  if (!payloadStr || payloadStr === "[DONE]") continue;
                  try {
                    const parsed = JSON.parse(payloadStr);
                    const extracted = extractGeminiCandidateParts(parsed);
                    if (extracted.text && extracted.text.length > 0) {
                      hasVisibleText = true;
                    }
                  } catch {}
                }
              }
            }
            if (streamSettled) {
              try {
                await reader.cancel();
              } catch {}
              try {
                ctrl.abort();
              } catch {}
              reject(new Error("Already settled"));
              return;
            }
            streamSettled = true;
            clearTimeout(attemptTimeout);
            for (const c of streamControllers) {
              if (c !== ctrl) {
                try {
                  c.abort();
                } catch {}
              }
            }
            resolve({ reader, initialLines, preBuffer, ctrl });
          } catch (err) {
            clearTimeout(attemptTimeout);
            if (reader && streamSettled) {
              try {
                await reader.cancel();
              } catch {}
            }
            reject(err);
          }
        }, delayMs);
        streamControllers.push({ abort: () => clearTimeout(timer) });
      });

    upstreamWinner = await Promise.any([
      fireStreamAttempt(0),
      fireStreamAttempt(900),
      fireStreamAttempt(1800),
    ]);
  } catch (err) {
    lastErr = Array.isArray(err?.errors) ? err.errors[0] : err;
  }

  if (!upstreamWinner) {
    try {
      const completed = await runGeminiGenerateContent(env, payload);
      fallbackRawText = completed.rawText;
      fallbackThought = completed.modelThought;
    } catch (err) {
      return jsonResponse(
        { error: err?.message || lastErr?.message || "AI stream unavailable" },
        503
      );
    }
  }

  const encoder = new TextEncoder();

  const sseStream = new ReadableStream({
    async start(controller) {
      const sendEvent = (obj) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };

      try {
        let fullRaw = "";
        let streamedProse = "";
        let streamedThought = fallbackThought;
        let lastFinishReason = "";
        let streamReadFailed = false;
        let emittedA2uiCount = 0;

        const emitProseChunk = (text) => {
          if (!text) return;
          streamedProse += text;
          sendEvent({ chunk: text });
        };

        const maybeEmitIncrementalA2ui = () => {
          if (!fullRaw.includes("```a2ui") && !fullRaw.includes('"createSurface"')) return;
          const partial = extractA2uiFromTextWorker(fullRaw);
          if (partial.a2uiMessages.length > emittedA2uiCount) {
            const delta = partial.a2uiMessages.slice(emittedA2uiCount);
            emittedA2uiCount = partial.a2uiMessages.length;
            sendEvent({ a2ui: delta });
          }
        };

        const consumeSseDataLine = (rawLine) => {
          const line = rawLine.trim();
          if (!line || !line.startsWith("data:")) return;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr || payloadStr === "[DONE]") return;
          try {
            const parsed = JSON.parse(payloadStr);
            const { text, thought, finishReason } = extractGeminiCandidateParts(parsed);
            if (finishReason) lastFinishReason = finishReason;
            if (thought) streamedThought += thought;
            if (text) {
              const prevLen = fullRaw.length;
              fullRaw += text;
              const fenceIdx = fullRaw.search(/```(?:a2ui|a2ui-jsonl|action|json)\b/i);
              if (fenceIdx === -1) {
                emitProseChunk(text);
              } else if (fenceIdx > prevLen) {
                const safePrefix = fullRaw.slice(prevLen, fenceIdx);
                emitProseChunk(safePrefix);
              }
              maybeEmitIncrementalA2ui();
            }
          } catch {}
        };

        if (upstreamWinner) {
          const { reader, initialLines, preBuffer, ctrl } = upstreamWinner;
          let buffer = preBuffer || "";
          const midChunkTimeoutMs = hasStreamMedia ? 8000 : 2500;

          try {
            if (Array.isArray(initialLines)) {
              for (const rawLine of initialLines) {
                consumeSseDataLine(rawLine);
              }
            }
            while (true) {
              let chunkTimer = null;
              const step = await Promise.race([
                reader.read().finally(() => {
                  if (chunkTimer) clearTimeout(chunkTimer);
                }),
                new Promise((_, reject) => {
                  chunkTimer = setTimeout(() => {
                    reject(new Error("Mid-stream chunk timeout"));
                  }, midChunkTimeoutMs);
                }),
              ]);
              const { done, value } = step;
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() || "";

              for (const rawLine of lines) {
                consumeSseDataLine(rawLine);
              }
            }

            if (buffer.trim()) {
              for (const remLine of buffer.split("\n")) {
                consumeSseDataLine(remLine);
              }
            }
          } catch {
            // Upstream HTTP/2 stream dropped or stalled mid-generation; cancel stalled read & recover
            try {
              await reader.cancel();
            } catch {}
            try {
              ctrl?.abort();
            } catch {}
            streamReadFailed = true;
          }
        } else if (fallbackRawText) {
          fullRaw = fallbackRawText;
          lastFinishReason = "STOP";
          const preParsedFallback = parseAssistantOutput(fallbackRawText);
          if (preParsedFallback.reply) {
            emitProseChunk(preParsedFallback.reply);
          }
          if (preParsedFallback.a2uiMessages.length > 0) {
            emittedA2uiCount = preParsedFallback.a2uiMessages.length;
            sendEvent({ a2ui: preParsedFallback.a2uiMessages });
          }
        }

        let { reply, action, thought, a2uiMessages } = parseAssistantOutput(fullRaw);
        const didStreamStopCleanly = !upstreamWinner || (!streamReadFailed && lastFinishReason === "STOP");

        // Recover only when the stream failed mid-flight OR was genuinely cut off mid-sentence
        if (
          !action &&
          (!a2uiMessages || a2uiMessages.length === 0) &&
          (!didStreamStopCleanly || isTruncatedWorkerReply(reply, didStreamStopCleanly))
        ) {
          try {
            const recovery = await runGeminiGenerateContent(env, payload);
            const parsedRec = parseAssistantOutput(recovery.rawText);
            if (
              (parsedRec.reply &&
                (!isTruncatedWorkerReply(parsedRec.reply, true) || parsedRec.reply.length > (reply || "").length)) ||
              (parsedRec.a2uiMessages && parsedRec.a2uiMessages.length > 0)
            ) {
              if (parsedRec.reply && parsedRec.reply !== streamedProse) {
                if (!streamedProse || parsedRec.reply.startsWith(streamedProse)) {
                  const delta = streamedProse
                    ? parsedRec.reply.slice(streamedProse.length)
                    : parsedRec.reply;
                  if (delta) {
                    emitProseChunk(delta);
                  }
                } else {
                  streamedProse = parsedRec.reply;
                  sendEvent({ replaceChunk: parsedRec.reply });
                }
              }
              reply = parsedRec.reply;
              action = parsedRec.action;
              a2uiMessages = parsedRec.a2uiMessages || [];
              thought = parsedRec.thought || recovery.modelThought || thought;
              fullRaw = recovery.rawText;
            }
          } catch {}
        }

        if (a2uiMessages && a2uiMessages.length > emittedA2uiCount) {
          sendEvent({ a2ui: a2uiMessages.slice(emittedA2uiCount) });
          emittedA2uiCount = a2uiMessages.length;
        }

        sendEvent({
          done: true,
          fullText: reply || (a2uiMessages?.length ? "" : fullRaw.trim()),
          action,
          ...(a2uiMessages && a2uiMessages.length > 0 ? { a2uiMessages } : {}),
          thought:
            thought ||
            streamedThought.trim() ||
            `Processed live store context with ${CLOUDFLARE_GEMINI_MODEL}.`,
          model: CLOUDFLARE_GEMINI_MODEL,
        });
      } catch (err) {
        sendEvent({ error: err?.message || "Stream interrupted" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(sseStream, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

async function handleChatJson(request, env) {
  const body = await request.json().catch(() => ({}));
  const { prompt, conversationHistory, storeContext, attachments } = body || {};
  if (!prompt && (!Array.isArray(attachments) || attachments.length === 0)) {
    return jsonResponse({ error: "Missing prompt" }, 400);
  }

  const payload = buildGeminiChatPayload(
    prompt,
    conversationHistory,
    storeContext,
    attachments
  );

  try {
    let { rawText, modelThought, model } = await runGeminiGenerateContent(env, payload);
    let { reply, action, thought, a2uiMessages } = parseAssistantOutput(rawText);
    if (!action && (!a2uiMessages || a2uiMessages.length === 0) && isTruncatedWorkerReply(reply)) {
      try {
        const retryRes = await runGeminiGenerateContent(env, payload);
        const retryParsed = parseAssistantOutput(retryRes.rawText);
        if (
          (retryParsed.reply &&
            (!isTruncatedWorkerReply(retryParsed.reply) || retryParsed.reply.length > (reply || "").length)) ||
          (retryParsed.a2uiMessages && retryParsed.a2uiMessages.length > 0)
        ) {
          rawText = retryRes.rawText;
          modelThought = retryRes.modelThought || modelThought;
          reply = retryParsed.reply;
          action = retryParsed.action;
          a2uiMessages = retryParsed.a2uiMessages || [];
          thought = retryParsed.thought || thought;
        }
      } catch {}
    }
    return jsonResponse({
      reply: reply || (a2uiMessages?.length ? "" : rawText.trim()),
      action,
      ...(a2uiMessages && a2uiMessages.length > 0 ? { a2uiMessages } : {}),
      thought: thought || modelThought || `Processed live store context with ${model}.`,
      model,
    });
  } catch (err) {
    return jsonResponse({ error: err?.message || "AI service error" }, 503);
  }
}

const STRICT_TRANSCRIBE_PROMPT = `Transcribe this spoken audio clip verbatim for a retail store voice assistant in West Bengal, India.
STRICT LANGUAGE & NATIVE SCRIPT RULES (MANDATORY):
1. ALLOWED LANGUAGES ONLY: Bengali (বাংলা), English, and Hindi (हिन्दी).
2. MANDATORY SCRIPT MATCHING RULE (CRITICAL):
   - EVERY Bengali word, verb, pronoun, particle, or sentence MUST be written strictly in Bengali script (বাংলা লিপি) — NEVER transliterate or spell Bengali words in English/Latin letters (for example, NEVER write "ajke koto bikri hoyeche", "doi er stock add koro", "amake dekhao" — ALWAYS write "আজকে কত বিক্রি হয়েছে", "দই এর stock add করো", "আমাকে দেখাও").
   - EVERY Hindi word MUST be written strictly in Devanagari script (हिन्दी / देवनागरी) — NEVER transliterate Hindi into English/Latin letters.
   - Use English alphabet (Latin letters) ONLY for genuine English words or English product names spoken in English (like "stock", "price", "bill", "add", "delete", "frozen"). If the speaker switches naturally between Bengali and English in the same sentence, write the English words in English and ALL Bengali words/suffixes in Bengali script (বাংলা).
3. ABSOLUTELY FORBIDDEN LANGUAGES & SCRIPTS: NEVER transcribe this audio as Punjabi (Gurmukhi ਪੰਜਾਬੀ or Shahmukhi/Urdu پنجابی), Gujarati, Marathi, Odia, Tamil, Telugu, Kannada, Malayalam, Arabic, or any other language/script.
4. DISAMBIGUATION RULE: Short or noisy Bengali speech can sometimes sound superficially similar to Punjabi or Urdu — NEVER output Punjabi or Urdu. NEVER translate Bengali speech into English — preserve spoken Bengali verbatim in Bengali script (বাংলা).
5. PAUSED / PATCHY SPEECH: Listen to the entire audio clip from start to finish and stitch paused, hesitant, or repeated fragments into one clean, complete sentence without cutting off early.
6. NUMBERS: Convert spoken numbers (e.g., এক, দুই, পাঁচ, দশ, কুড়ি, পঞ্চাশ, একশো, एक, दो, दस, ten, twenty) into standard ASCII digits (0-9).
Output ONLY the final transcription text with no quotes, labels, or commentary.`;

const STRICT_RETRY_TRANSCRIBE_PROMPT = `CORRECTION REQUIRED: The previous transcription used a forbidden script (such as Punjabi Gurmukhi/Shahmukhi or Urdu).
This speaker ONLY speaks Bengali (বাংলা), English, or Hindi (हिन्दी) — NEVER Punjabi.
Re-listen carefully to the entire audio clip and transcribe spoken Bengali STRICTLY in Bengali script (বাংলা লিপি), spoken Hindi strictly in Devanagari (हिन्दी), and English alphabet ONLY for genuine English words.
NEVER transliterate Bengali/Hindi into Latin letters, and NEVER output Gurmukhi (ਪੰਜਾਬੀ), Urdu/Arabic, or any other script. Convert spoken numbers to digits (0-9).
Output ONLY the clean transcription text with no quotes or commentary.`;

const NATIVE_SCRIPT_RETRY_PROMPT = `CORRECTION REQUIRED: Your previous response wrote Bengali or Hindi speech phonetically using English/Latin letters or translated Bengali into English.
DO NOT transliterate Bengali into English letters (NEVER output forms like "koto", "hoyeche", "korbo", "koro", "ache", "taka", "ajke", "amake", "dekhao").
Re-listen to the original audio carefully:
- Write EVERY spoken Bengali word in proper Bengali script (বাংলা লিপি), keeping English alphabet ONLY for genuine English words (like "stock", "bill", "price", "packet", "lot").
- Write EVERY spoken Hindi word in Devanagari script (हिन्दी).
- Write spoken numbers as ASCII digits (0-9).
Output ONLY the corrected native-script transcription with no quotes or commentary.`;

const ROMANIZED_INDIC_RE =
  /(?:^|[^a-zA-Z])(a?ajke|koto|hoyeche|hoyechhe|hobe|holo|korbo|korchi|korchhi|koro|korte|korun|achhe|ache|thakbe|lagbe|dilam|diye|theke|jonyo|jonno|amake|amar|tomar|apnar|keno|kivabe|kothay|ekta|duto|tinte|panchta|doshta|taka|poisa|bikri|kena|khata|hisab|dekhao|dekhan|bolun|sheta|ebong|kitna|kitne|batao|dikhao|karna|karo|paisa|rupaye)(?:[^a-zA-Z]|$)/i;

export function looksLikeRomanizedIndicSpeech(text) {
  const str = String(text || "").trim();
  if (!str) return false;
  if (/[\u0980-\u09FF\u0900-\u097F]/.test(str)) return false;
  return ROMANIZED_INDIC_RE.test(str);
}

function sanitizeTranscriptWorker(raw) {
  return String(raw || "")
    .trim()
    .replace(/^(?:transcript|transcription|output|text)\s*:\s*/i, "")
    .replace(/^["'`“”]+|["'`“”]+$/g, "")
    .replace(/\[(?:music|silence|inaudible|noise|background\s+noise|blank_audio|applause)\]/gi, "")
    .replace(/\((?:music|silence|inaudible|noise|background\s+noise)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function handleTranscribe(request, env) {
  const apiKey = getGeminiApiKey(env);
  if (!apiKey) {
    return jsonResponse(
      { error: "GEMINI_API_KEY secret is not configured on the Cloudflare Worker." },
      503
    );
  }

  const body = await request.json().catch(() => ({}));
  const audioBase64 = String(body?.audioBase64 || "").trim();
  const rawMime = String(body?.mimeType || "audio/webm").split(";")[0].trim().toLowerCase();
  const cleanMime = rawMime === "audio/x-m4a" || rawMime === "audio/m4a"
    ? "audio/mp4"
    : rawMime === "audio/wave" || rawMime === "audio/x-wav"
      ? "audio/wav"
      : rawMime.startsWith("audio/")
        ? rawMime
        : "audio/webm";
  if (!audioBase64) {
    return jsonResponse({ error: "Missing audioBase64" }, 400);
  }

  const cleanB64 = audioBase64.includes(",") ? audioBase64.split(",").pop().trim() : audioBase64;
  if (!cleanB64) {
    return jsonResponse({ error: "Invalid audioBase64 payload" }, 400);
  }

  const vocabHints = Array.isArray(body?.vocabHints)
    ? body.vocabHints
        .map((h) => String(h || "").trim())
        .filter((h) => h.length >= 2 && h.length <= 45)
        .slice(0, 45)
    : [];
  const vocabSuffix = vocabHints.length > 0
    ? `\nSTORE PRODUCT NAMES VOCABULARY (prefer exact spelling if speaker mentions any of these): ${vocabHints.join(", ")}.`
    : "";

  const runTranscribePass = async (instructionText) => {
    const payload = {
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: cleanMime,
                data: cleanB64,
              },
            },
            { text: `${instructionText}${vocabSuffix}` },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 320,
      },
    };
    const { rawText } = await runGeminiGenerateContent(env, payload);
    return sanitizeTranscriptWorker(rawText);
  };

  try {
    let text = await runTranscribePass(STRICT_TRANSCRIBE_PROMPT);
    if (text && hasDisallowedTranscriptScript(text)) {
      text = await runTranscribePass(STRICT_RETRY_TRANSCRIBE_PROMPT);
    } else if (text && looksLikeRomanizedIndicSpeech(text)) {
      const nativeRetry = await runTranscribePass(NATIVE_SCRIPT_RETRY_PROMPT).catch(() => "");
      if (nativeRetry && !hasDisallowedTranscriptScript(nativeRetry)) {
        text = nativeRetry;
      }
    }
    if (text && !hasDisallowedTranscriptScript(text)) {
      return jsonResponse({ transcript: text, model: CLOUDFLARE_GEMINI_MODEL });
    }
    return jsonResponse(
      { error: "Could not transcribe clearly in English, Bengali, or Hindi. Please speak again." },
      422
    );
  } catch (err) {
    return jsonResponse({ error: err?.message || "Transcription failed" }, 503);
  }
}

function formatSpeechTextWorker(raw) {
  const str = String(raw || "");
  const hasBengali = /[\u0980-\u09FF]/.test(str);
  const hasHindi = !hasBengali && /[\u0900-\u097F]/.test(str);
  const currencyWord = hasBengali ? "টাকা" : hasHindi ? "रुपये" : "rupees";
  const toWord = hasBengali ? " থেকে " : hasHindi ? " से " : " to ";
  const txnWord = hasBengali ? "ট্রানজেকশন" : hasHindi ? "ट्रांज़ैक्शन" : "transaction";
  return str
    .replace(/^(?:read\s+the\s+following\s+message\s+aloud[^:\n]*:|say\s+in\s+a\s+[^:\n]*:)\s*/i, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/<thought>[\s\S]*?<\/thought>/g, "")
    .replace(/#([a-zA-Z0-9_-]{5,})/g, txnWord)
    .replace(/₹\s*([\d\u09E6-\u09EF\u0966-\u096F]+(?:\.[\d\u09E6-\u09EF\u0966-\u096F]+)?)/g, `$1 ${currencyWord}`)
    .replace(/([\d\u09E6-\u09EF\u0966-\u096F]+)\s*[×x]\s*/g, "$1 ")
    .replace(/➔|→/g, toWord)
    .replace(/[*#_`~>]/g, "")
    .replace(/^[•\-]\s*/gm, "")
    .replace(/\n+/g, ". ")
    .replace(/[^\p{L}\p{M}\p{N}\s.,?!'"।:-]/gu, " ")
    .replace(/\.\s*\./g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 720);
}

function ensureWavBase64Worker(rawAudioBase64, sampleRate = 24000) {
  const binaryStr = atob(rawAudioBase64);
  if (
    binaryStr.length >= 4 &&
    binaryStr.charCodeAt(0) === 82 && // R
    binaryStr.charCodeAt(1) === 73 && // I
    binaryStr.charCodeAt(2) === 70 && // F
    binaryStr.charCodeAt(3) === 70    // F
  ) {
    return rawAudioBase64;
  }
  const dataSize = binaryStr.length;
  const totalBytes = new Uint8Array(44 + dataSize);
  const view = new DataView(totalBytes.buffer);
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) totalBytes[offset + i] = s.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < dataSize; i++) {
    totalBytes[44 + i] = binaryStr.charCodeAt(i);
  }
  let outBin = "";
  const chunk = 8192;
  for (let i = 0; i < totalBytes.length; i += chunk) {
    outBin += String.fromCharCode.apply(null, Array.from(totalBytes.subarray(i, i + chunk)));
  }
  return btoa(outBin);
}

async function handleTts(request, env) {
  const apiKey = getGeminiApiKey(env);
  if (!apiKey) {
    return jsonResponse(
      { error: "GEMINI_API_KEY secret is not configured on the Cloudflare Worker." },
      503
    );
  }
  const body = await request.json().catch(() => ({}));
  const cleanSpeech = formatSpeechTextWorker(body?.text);
  if (!cleanSpeech) {
    return jsonResponse({ error: "Missing or empty 'text'" }, 400);
  }

  try {
    const endpoint = `${GEMINI_API_BASE}/${CLOUDFLARE_TTS_MODEL}:generateContent`;
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: cleanSpeech,
                speechMetadata: {
                  style: "Warm, clear, natural retail assistant speaking smoothly",
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: "Kore",
              },
            },
          },
        },
      }),
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => "");
      return jsonResponse(
        { error: `Gemini TTS (${upstream.status}): ${errText.slice(0, 180)}` },
        503
      );
    }

    const data = await upstream.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const audioPart = parts.find((p) => p?.inlineData?.data);
    if (!audioPart?.inlineData?.data) {
      return jsonResponse({ error: "No audio returned by Gemini TTS" }, 502);
    }

    const wavBase64 = ensureWavBase64Worker(audioPart.inlineData.data, 24000);
    return jsonResponse({
      audioBase64: wavBase64,
      mimeType: "audio/wav",
      model: CLOUDFLARE_TTS_MODEL,
    });
  } catch (err) {
    return jsonResponse({ error: err?.message || "TTS synthesis failed" }, 503);
  }
}

async function handleAnalyzeMedia(request, env) {
  const body = await request.json().catch(() => ({}));
  const mediaBase64 = String(body?.mediaBase64 || "").trim();
  const rawMime = String(body?.mimeType || "image/jpeg").split(";")[0].trim().toLowerCase();
  const cleanMime = rawMime || "image/jpeg";
  const customPrompt = String(body?.prompt || "").trim();
  if (!mediaBase64) {
    return jsonResponse({ error: "Missing mediaBase64" }, 400);
  }

  const cleanB64 = mediaBase64.includes(",") ? mediaBase64.split(",").pop().trim() : mediaBase64;

  const payload = {
    systemInstruction: {
      parts: [
        {
          text:
            "You analyze store product images, bills, receipts, and clips for Buzz POS. Respond with valid JSON containing keys: summary (string), transcribedText (string), detectedLanguage (string), keyHighlights (array of short strings). Spoken audio or text is in English, Bengali (বাংলা), or Hindi (हिन्दी) — never misidentify Bengali as Punjabi.",
        },
      ],
    },
    contents: [
      {
        role: "user",
        parts: [
          {
            inlineData: {
              mimeType: cleanMime,
              data: cleanB64,
            },
          },
          {
            text:
              customPrompt ||
              "Analyze this media, transcribe any visible text, prices, or spoken English/Bengali/Hindi dialogue, and summarize key details in JSON.",
          },
        ],
      },
    ],
    generationConfig: {
      maxOutputTokens: 1024,
      responseMimeType: "application/json",
    },
  };

  try {
    const { rawText } = await runGeminiGenerateContent(env, payload);
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        return jsonResponse({
          summary: String(parsed.summary || rawText.trim()),
          transcribedText: String(parsed.transcribedText || "No visible text detected."),
          detectedLanguage: String(parsed.detectedLanguage || "Auto-detected"),
          keyHighlights: Array.isArray(parsed.keyHighlights) ? parsed.keyHighlights : [],
          model: CLOUDFLARE_GEMINI_MODEL,
        });
      } catch {}
    }
    return jsonResponse({
      summary: rawText.trim(),
      transcribedText: "See summary above.",
      detectedLanguage: "Auto-detected",
      keyHighlights: [],
      model: CLOUDFLARE_GEMINI_MODEL,
    });
  } catch (err) {
    return jsonResponse({ error: err?.message || "Media analysis failed" }, 503);
  }
}

async function handleAvatarProxy(urlObj) {
  const target = urlObj.searchParams.get("url") || "";
  if (
    !target ||
    !/^https:\/\/([a-z0-9-]+\.)?(googleusercontent\.com|ggpht\.com|gravatar\.com)\//i.test(target)
  ) {
    return jsonResponse({ error: "Unsupported avatar host" }, 400);
  }
  try {
    const upstream = await fetch(target, { redirect: "error", headers: { Accept: "image/*" } });
    if (!upstream.ok) return new Response("Not found", { status: upstream.status, headers: CORS_HEADERS });
    const contentType = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/") || contentType === "image/svg+xml") {
      return jsonResponse({ error: "Unsupported avatar content type" }, 415);
    }
    return new Response(upstream.body, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return new Response("Proxy error", { status: 502, headers: CORS_HEADERS });
  }
}

// ============================================================================
// 5B. CROSS-PLATFORM EDGE PROFILE PHOTO SYNC (WEB AI STUDIO <-> ANDROID PHONE)
// ============================================================================

async function readEdgeProfileRecord(email, env) {
  const kvKey = `profile_photo:${email}`;
  if (env?.BUZZ_EVENTS_KV) {
    try {
      const saved = await env.BUZZ_EVENTS_KV.get(kvKey, "json");
      if (saved && typeof saved === "object") return saved;
    } catch {}
  }
  const stub = getNotificationHubStub(env);
  if (stub) {
    try {
      const res = await stub.fetch(
        `https://hub.internal/kv?key=${encodeURIComponent(kvKey)}`,
        { method: "GET" }
      );
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && data?.found && data?.value && typeof data.value === "object") {
          return data.value;
        }
      }
    } catch {}
  }
  return null;
}

async function writeEdgeProfileRecord(email, record, env) {
  const kvKey = `profile_photo:${email}`;
  let wrote = false;
  if (env?.BUZZ_EVENTS_KV) {
    try {
      await env.BUZZ_EVENTS_KV.put(kvKey, JSON.stringify(record));
      wrote = true;
    } catch {}
  }
  const stub = getNotificationHubStub(env);
  if (stub) {
    try {
      const res = await stub.fetch("https://hub.internal/kv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: kvKey, value: record }),
      });
      if (res.ok) wrote = true;
    } catch {}
  }
  return wrote;
}

async function handleProfilePhotoGet(url, env) {
  const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
  if (!email) return jsonResponse({ ok: false, error: "email required" }, 400);

  const saved = await readEdgeProfileRecord(email, env);
  if (saved && typeof saved === "object" && saved.photoUrl) {
    return jsonResponse({
      ok: true,
      found: true,
      email,
      photoUrl: String(saved.photoUrl || ""),
      displayName: String(saved.displayName || ""),
      photoUpdatedAt: Number(saved.photoUpdatedAt || 0),
    });
  }

  return jsonResponse({ ok: true, found: false, email });
}

async function handleProfilePhotoPost(request, env) {
  const body = await request.json().catch(() => null);
  const email = String(body?.email || "").trim().toLowerCase();
  const photoUrl = String(body?.photoUrl || "").trim();
  const displayName = String(body?.displayName || "").trim();
  const photoUpdatedAt = Number(body?.photoUpdatedAt || Date.now());
  if (!email) return jsonResponse({ ok: false, error: "email required" }, 400);
  if (!env?.BUZZ_EVENTS_KV && !env?.BUZZ_NOTIFICATION_HUB) {
    return jsonResponse({ ok: false, error: "Edge storage not configured" }, 503);
  }

  // Allow up to 350 KB base64 avatars
  if (photoUrl.length > 350000) {
    return jsonResponse({ ok: false, error: "photo too large" }, 413);
  }

  const existing = await readEdgeProfileRecord(email, env);
  const existingTs = Number(existing?.photoUpdatedAt || 0);
  if (existing && existingTs > photoUpdatedAt && body?.force !== true) {
    return jsonResponse({
      ok: true,
      accepted: false,
      reason: "newer_exists",
      photoUrl: String(existing.photoUrl || ""),
      displayName: String(existing.displayName || ""),
      photoUpdatedAt: existingTs,
    });
  }

  const record = {
    email,
    photoUrl,
    displayName: displayName || String(existing?.displayName || ""),
    photoUpdatedAt,
    updatedAt: Date.now(),
  };
  await writeEdgeProfileRecord(email, record, env);
  return jsonResponse({ ok: true, accepted: true, ...record });
}

// ============================================================================
// 5C. CROSS-DEVICE & CROSS-UID EDGE AI CHAT HISTORY SYNC (PC <-> PHONES)
// ============================================================================

function getEdgeChatHistoryKeys(email, uid) {
  const normEmail = String(email || "").trim().toLowerCase();
  const normUid = String(uid || "").trim();
  const keys = [];
  if (normEmail) keys.push(`chat_history:${normEmail}`);
  if (normUid) keys.push(`chat_history:uid:${normUid}`);
  return keys;
}

async function readEdgeChatRecordByKey(kvKey, env) {
  if (env?.BUZZ_EVENTS_KV) {
    try {
      const saved = await env.BUZZ_EVENTS_KV.get(kvKey, "json");
      if (saved && typeof saved === "object") return saved;
    } catch {}
  }
  const stub = getNotificationHubStub(env);
  if (stub) {
    try {
      const res = await stub.fetch(
        `https://hub.internal/kv?key=${encodeURIComponent(kvKey)}`,
        { method: "GET" }
      );
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && data?.found && data?.value && typeof data.value === "object") {
          return data.value;
        }
      }
    } catch {}
  }
  return null;
}

async function writeEdgeChatRecordByKey(kvKey, record, env) {
  let wrote = false;
  if (env?.BUZZ_EVENTS_KV) {
    try {
      await env.BUZZ_EVENTS_KV.put(kvKey, JSON.stringify(record));
      wrote = true;
    } catch {}
  }
  const stub = getNotificationHubStub(env);
  if (stub) {
    try {
      const res = await stub.fetch("https://hub.internal/kv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: kvKey, value: record }),
      });
      if (res.ok) wrote = true;
    } catch {}
  }
  return wrote;
}

function mergeEdgeChatMessages(listA, listB) {
  const byId = new Map();
  for (const list of [listA, listB]) {
    if (!Array.isArray(list)) continue;
    for (const msg of list) {
      if (!msg || typeof msg !== "object" || !msg.id) continue;
      const existing = byId.get(msg.id);
      if (!existing) {
        byId.set(msg.id, msg);
      } else {
        const existingHasA2ui = Array.isArray(existing.a2uiMessages) && existing.a2uiMessages.length > 0;
        const incomingHasA2ui = Array.isArray(msg.a2uiMessages) && msg.a2uiMessages.length > 0;
        byId.set(msg.id, {
          ...existing,
          ...msg,
          ...(incomingHasA2ui
            ? { a2uiMessages: msg.a2uiMessages }
            : existingHasA2ui
              ? { a2uiMessages: existing.a2uiMessages }
              : {}),
          ...(msg.a2uiSurfaceId || existing.a2uiSurfaceId
            ? { a2uiSurfaceId: msg.a2uiSurfaceId || existing.a2uiSurfaceId }
            : {}),
          ...(msg.a2uiStatus || existing.a2uiStatus
            ? { a2uiStatus: msg.a2uiStatus || existing.a2uiStatus }
            : {}),
          actionExecuted: Boolean(existing.actionExecuted || msg.actionExecuted),
          actionUndone: Boolean(existing.actionUndone || msg.actionUndone),
          actionResultText: msg.actionResultText || existing.actionResultText,
        });
      }
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0))
    .slice(-150);
}

async function handleChatHistoryGet(url, env) {
  const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
  const uid = String(url.searchParams.get("uid") || "").trim();
  const keys = getEdgeChatHistoryKeys(email, uid);
  if (keys.length === 0) {
    return jsonResponse({ ok: false, error: "email or uid required" }, 400);
  }

  let mergedMessages = [];
  let maxUpdatedAt = 0;
  let maxClearedAt = 0;
  for (const key of keys) {
    const rec = await readEdgeChatRecordByKey(key, env);
    if (!rec || typeof rec !== "object") continue;
    const recCleared = Number(rec.clearedAt || 0);
    if (recCleared > maxClearedAt) maxClearedAt = recCleared;
    const recUpdated = Number(rec.updatedAt || 0);
    if (recUpdated > maxUpdatedAt) maxUpdatedAt = recUpdated;
    if (Array.isArray(rec.messages)) {
      mergedMessages = mergeEdgeChatMessages(mergedMessages, rec.messages);
    }
  }

  if (maxClearedAt > 0) {
    mergedMessages = mergedMessages.filter((m) => Number(m?.timestamp || 0) > maxClearedAt);
  }

  return jsonResponse({
    ok: true,
    email,
    uid,
    messages: mergedMessages,
    updatedAt: maxUpdatedAt,
    clearedAt: maxClearedAt,
  });
}

async function handleChatHistoryPost(request, env) {
  const body = await request.json().catch(() => null);
  const email = String(body?.email || "").trim().toLowerCase();
  const uid = String(body?.uid || "").trim();
  const keys = getEdgeChatHistoryKeys(email, uid);
  if (keys.length === 0) {
    return jsonResponse({ ok: false, error: "email or uid required" }, 400);
  }

  const incomingMessages = Array.isArray(body?.messages) ? body.messages.slice(-150) : [];
  const incomingUpdatedAt = Number(body?.updatedAt || Date.now());
  const incomingClearedAt = Number(body?.clearedAt || 0);

  let existingMessages = [];
  let existingClearedAt = 0;
  for (const key of keys) {
    const rec = await readEdgeChatRecordByKey(key, env);
    if (!rec || typeof rec !== "object") continue;
    const recCleared = Number(rec.clearedAt || 0);
    if (recCleared > existingClearedAt) existingClearedAt = recCleared;
    if (Array.isArray(rec.messages)) {
      existingMessages = mergeEdgeChatMessages(existingMessages, rec.messages);
    }
  }

  const effectiveClearedAt = Math.max(existingClearedAt, incomingClearedAt);
  let finalMessages =
    incomingClearedAt > 0 && incomingMessages.length === 0
      ? []
      : mergeEdgeChatMessages(existingMessages, incomingMessages);

  if (effectiveClearedAt > 0) {
    finalMessages = finalMessages.filter((m) => Number(m?.timestamp || 0) > effectiveClearedAt);
  }

  const record = {
    email,
    uid,
    messages: finalMessages,
    updatedAt: Math.max(incomingUpdatedAt, Date.now()),
    clearedAt: effectiveClearedAt,
  };

  for (const key of keys) {
    await writeEdgeChatRecordByKey(key, record, env);
  }

  return jsonResponse({
    ok: true,
    email,
    uid,
    messageCount: finalMessages.length,
    updatedAt: record.updatedAt,
    clearedAt: record.clearedAt,
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if ((path === "/" || path === "/api/health" || path === "/health" || path === "/healthz") && request.method === "GET") {
      const apiKey = getGeminiApiKey(env);
      if (apiKey && ctx && typeof ctx.waitUntil === "function") {
        // Pre-warm the Worker isolate's outbound HTTP/2 TLS socket to generativelanguage.googleapis.com (0 tokens used)
        ctx.waitUntil(
          fetch(`${GEMINI_API_BASE}/${CLOUDFLARE_GEMINI_MODEL}`, {
            method: "GET",
            headers: { "x-goog-api-key": apiKey },
          }).catch(() => {})
        );
      }
      return jsonResponse({
        status: "ok",
        ok: true,
        service: "buzz-ai-cloudflare-worker",
        version: "1.4.7",
        provider: "google-gemini-api",
        model: CLOUDFLARE_GEMINI_MODEL,
        geminiConfigured: Boolean(apiKey),
        eventHubEnabled: Boolean(env?.BUZZ_NOTIFICATION_HUB || env?.BUZZ_EVENTS_KV),
        durableObjectHubEnabled: Boolean(env?.BUZZ_NOTIFICATION_HUB),
        notificationMode: env?.BUZZ_NOTIFICATION_HUB
          ? "durable-object-realtime-push"
          : "kv-pull-fallback",
        features: [
          "gemini-3.5-flash-lite-only",
          "ai-chat-stream",
          "gemini-audio-transcribe-en-bn-hi",
          "vision-analysis",
          "durable-object-websocket-push",
          "strict-canonical-dedupe",
          "per-account-event-ack",
          "edge-ai-chat-history-sync",
          "server-side-daily-reminders",
          "event-notification-hub",
          "offline-catchup-queue",
          "atomic-stock-alerts",
          "edge-release-cache",
          "resumable-apk-proxy",
          "nightly-backups",
          "daily-digest",
          "edge-auth-governance",
          "edge-profile-photo-sync",
        ],
        models: {
          chat: CLOUDFLARE_GEMINI_MODEL,
          vision: CLOUDFLARE_GEMINI_MODEL,
          asr: CLOUDFLARE_GEMINI_MODEL,
          tts: CLOUDFLARE_TTS_MODEL,
        },
        timestamp: Date.now(),
      });
    }

    // Buzz AI endpoints
    if (path === "/api/gemini/chat-stream" && request.method === "POST") {
      return handleChatStream(request, env);
    }
    if (path === "/api/gemini/chat" && request.method === "POST") {
      return handleChatJson(request, env);
    }
    if (path === "/api/gemini/transcribe" && request.method === "POST") {
      return handleTranscribe(request, env);
    }
    if (path === "/api/gemini/analyze-media" && request.method === "POST") {
      return handleAnalyzeMedia(request, env);
    }
    if (path === "/api/gemini/clear-chat" && request.method === "POST") {
      return jsonResponse({ ok: true });
    }
    if (path === "/api/gemini/tts" && request.method === "POST") {
      return handleTts(request, env);
    }
    if (path === "/api/avatar-proxy" && request.method === "GET") {
      return handleAvatarProxy(url);
    }

    // Priority 1: Authoritative Server-Side Notification Hub (Durable Object WebSocket/SSE/Pull/Ack)
    if (path === "/api/events/ws" && request.method === "GET") {
      return handleEventsWebSocket(request, url, env);
    }
    if (path === "/api/events/publish" && request.method === "POST") {
      return handleEventsPublish(request, env);
    }
    if (path === "/api/events/ack" && request.method === "POST") {
      return handleEventsAck(request, env);
    }
    if (path === "/api/events/pull" && request.method === "GET") {
      return handleEventsPull(url, env);
    }
    if (path === "/api/events/stream" && request.method === "GET") {
      return handleEventsStream(request, url, env);
    }
    if (path === "/api/events/stats" && request.method === "GET") {
      const stub = getNotificationHubStub(env);
      if (stub) return stub.fetch("https://hub.internal/stats");
      return jsonResponse({ ok: true, hub: "kv-fallback", connectedSockets: 0 });
    }
    if (path === "/api/events/run-daily-reminders" && request.method === "POST") {
      const summary = await runDailyMorningReminders(env);
      return jsonResponse({ ok: true, summary });
    }
    if (path === "/api/store/sync" && request.method === "POST") {
      return handleStoreSync(request, env);
    }

    // Priority 2: Atomic Checkout, Release Cache & APK Accelerator, Auth Governance, Nightly Backups, Profile & Chat Sync
    if (path === "/api/pos/atomic-checkout" && request.method === "POST") {
      return handleAtomicCheckout(request, env);
    }
    if (path === "/api/releases/latest" && request.method === "GET") {
      return handleLatestRelease(request, env);
    }
    if (path === "/api/github/apk-download" && request.method === "GET") {
      return handleApkDownloadProxy(request, url, env);
    }
    if (path === "/api/auth/status" && request.method === "GET") {
      return handleAuthStatusGet(url, env);
    }
    if (path === "/api/auth/status" && request.method === "POST") {
      return handleAuthStatusPost(request, env);
    }
    if (path === "/api/profile/photo" && request.method === "GET") {
      return handleProfilePhotoGet(url, env);
    }
    if (path === "/api/profile/photo" && request.method === "POST") {
      return handleProfilePhotoPost(request, env);
    }
    if (path === "/api/chat/history" && request.method === "GET") {
      return handleChatHistoryGet(url, env);
    }
    if (path === "/api/chat/history" && request.method === "POST") {
      return handleChatHistoryPost(request, env);
    }
    if (path === "/api/backups/list" && request.method === "GET") {
      return handleBackupsList(env);
    }
    if (path === "/api/backups/download" && request.method === "GET") {
      return handleBackupsDownload(url, env);
    }
    if (path === "/api/backups/run-now" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const summary = await runNightlyBackupAndDigest(env, Boolean(body?.publishDigest));
      return jsonResponse({ ok: true, summary });
    }

    return jsonResponse({ error: "Not found", path }, 404);
  },

  async scheduled(event, env, ctx) {
    if (event?.cron === "30 3 * * *") {
      ctx.waitUntil(runDailyMorningReminders(env));
      return;
    }
    ctx.waitUntil(runNightlyBackupAndDigest(env, true));
  },
};
