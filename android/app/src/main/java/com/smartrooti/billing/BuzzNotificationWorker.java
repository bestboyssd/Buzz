package com.smartrooti.billing;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;

/**
 * Authoritative Server-Side Background Notification Worker for Buzz POS.
 * Pulls exclusively from the 24/7 Cloudflare Durable Object Notification Hub (/api/events/pull)
 * using a unified monotonic server cursor & canonical keys shared synchronously with the JS WebView.
 * Zero legacy Firestore REST polling -> zero duplicate notifications.
 */
public class BuzzNotificationWorker extends Worker {
    public static final String CHANNEL_ID = "buzz_pos_alerts_high_v3";
    private static final String PREFS_NAME = "BuzzNativeAlertPrefs";
    private static final String CLOUDFLARE_EVENTS_PULL_URL = "https://buzz-ai.dassusuman2009.workers.dev/api/events/pull";
    private static final long CANONICAL_STOCK_TTL_MS = 180000L; // 3 minutes
    private static final Object PREFS_LOCK = new Object();
    private static final java.util.concurrent.atomic.AtomicBoolean IS_RUNNING_CHECK = new java.util.concurrent.atomic.AtomicBoolean(false);

    public BuzzNotificationWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    public static int deterministicId(String key) {
        if (key == null || key.isEmpty()) return 10001;
        int hash = 0;
        for (int i = 0; i < key.length(); i++) {
            hash = (hash * 31) + key.charAt(i);
        }
        int pos = (hash == Integer.MIN_VALUE) ? 0 : Math.abs(hash);
        return (pos % 800000000) + 10000;
    }

    public static long getLastEventCursor(Context context) {
        if (context == null) return 0L;
        synchronized (PREFS_LOCK) {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return prefs.getLong("last_cf_cursor", 0L);
        }
    }

    public static void setLastEventCursor(Context context, long cursor) {
        if (context == null || cursor <= 0L) return;
        synchronized (PREFS_LOCK) {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            long existing = prefs.getLong("last_cf_cursor", 0L);
            if (cursor > existing) {
                prefs.edit()
                        .putLong("last_cf_cursor", cursor)
                        .putBoolean("worker_initialized_v2", true)
                        .apply();
            }
        }
    }

    public static void syncContext(
            Context context,
            String userUid,
            String userEmail,
            boolean isAdmin,
            boolean isRealAdmin,
            String deviceId
    ) {
        if (context == null) return;
        final Context appCtx = context.getApplicationContext();
        boolean needsCloudflareSeed = false;
        synchronized (PREFS_LOCK) {
            SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String cleanUid = userUid != null ? userUid.trim() : "";
            String cleanEmail = userEmail != null ? userEmail.trim().toLowerCase(Locale.US) : "";
            String cleanDeviceId = deviceId != null ? deviceId.trim() : "";
            String prevUid = prefs.getString("current_uid", "");
            boolean prevAdmin = prefs.getBoolean("is_admin", false);
            boolean prevRealAdmin = prefs.getBoolean("is_real_admin", false);
            long now = System.currentTimeMillis();
            boolean signedOut = cleanUid.isEmpty();
            boolean effectiveAdmin = !signedOut && isAdmin;
            boolean effectiveRealAdmin = !signedOut && isRealAdmin;
            boolean accountSwitched = !cleanUid.isEmpty() && !cleanUid.equals(prevUid);
            boolean switchedBetweenAccounts = accountSwitched && !prevUid.isEmpty();
            boolean roleChanged = (prevAdmin != effectiveAdmin) || (prevRealAdmin != effectiveRealAdmin);
            long existingCursor = prefs.getLong("last_cf_cursor", 0L);
            boolean initialized = prefs.getBoolean("worker_initialized_v2", false);
            SharedPreferences.Editor editor = prefs.edit()
                    .putBoolean("auth_context_known", !signedOut)
                    .putString("current_uid", cleanUid)
                    .putString("current_email", signedOut ? "" : cleanEmail)
                    .putBoolean("is_admin", effectiveAdmin)
                    .putBoolean("is_real_admin", effectiveRealAdmin)
                    .putString("device_id", cleanDeviceId);
            if (signedOut) {
                editor.putLong("last_cf_cursor", 0L)
                        .putBoolean("worker_initialized_v2", false);
                existingCursor = 0L;
            } else if (accountSwitched || roleChanged || !initialized || existingCursor <= 0L) {
                editor.putLong("install_baseline_ts", Math.max(prefs.getLong("install_baseline_ts", 0L), now))
                        .putLong("last_broadcast_ts", Math.max(prefs.getLong("last_broadcast_ts", 0L), now))
                        .putLong("last_security_ts", Math.max(prefs.getLong("last_security_ts", 0L), now))
                        .putLong("last_stock_ts", Math.max(prefs.getLong("last_stock_ts", 0L), now))
                        .putLong("last_conflict_ts", Math.max(prefs.getLong("last_conflict_ts", 0L), now));
                if (accountSwitched || !initialized || existingCursor <= 0L) {
                    // Synchronously seed cursor to current timestamp so background/foreground polls never pull historical showers
                    editor.putLong("last_cf_cursor", now)
                            .putBoolean("worker_initialized_v1", true)
                            .putBoolean("worker_initialized_v2", true);
                    existingCursor = now;
                    needsCloudflareSeed = true;
                }
            }
            editor.apply();
        }

        if (needsCloudflareSeed) {
            seedCloudflareBaselineAsync(appCtx);
        }
    }

    private static String buildPullUrl(
            long since,
            String uid,
            String email,
            boolean isAdmin,
            boolean isRealAdmin,
            String deviceId
    ) throws Exception {
        String role = isRealAdmin ? "superadmin" : "user";
        return CLOUDFLARE_EVENTS_PULL_URL
                + "?since=" + Math.max(0L, since)
                + "&uid=" + URLEncoder.encode(uid != null ? uid : "", "UTF-8")
                + "&email=" + URLEncoder.encode(email != null ? email : "", "UTF-8")
                + "&role=" + URLEncoder.encode(role, "UTF-8")
                + "&isRealAdmin=" + (isRealAdmin ? "true" : "false")
                + "&deviceId=" + URLEncoder.encode(deviceId != null ? deviceId : "", "UTF-8");
    }

    public static void seedCloudflareBaselineAsync(final Context context) {
        if (context == null) return;
        new Thread(() -> {
            try {
                Context appCtx = context.getApplicationContext();
                if (!isNetworkConnected(appCtx)) return;
                SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                String currentUid = prefs.getString("current_uid", "");
                if (currentUid.isEmpty()) return;
                String currentEmail = prefs.getString("current_email", "");
                boolean isRealAdmin = prefs.getBoolean("is_real_admin", false);
                boolean isAdmin = isRealAdmin || prefs.getBoolean("is_admin", false);
                String deviceId = prefs.getString("device_id", "");

                String queryUrl = buildPullUrl(0L, currentUid, currentEmail, isAdmin, isRealAdmin, deviceId);
                JSONObject resp = fetchJson(queryUrl);
                if (resp == null || !resp.optBoolean("ok", false)) return;

                long latestCursor = resp.optLong("latestCursor", 0L);
                long serverTime = resp.optLong("serverTime", System.currentTimeMillis());
                long seedCursor = latestCursor > 0L ? latestCursor : serverTime;

                synchronized (PREFS_LOCK) {
                    long existingCursor = prefs.getLong("last_cf_cursor", 0L);
                    SharedPreferences.Editor ed = prefs.edit()
                            .putBoolean("worker_initialized_v1", true)
                            .putBoolean("worker_initialized_v2", true)
                            .putLong("last_cf_cursor", Math.max(existingCursor, seedCursor));
                    ed.apply();
                }
            } catch (Exception ignored) {
            }
        }, "BuzzCfBaselineSeed").start();
    }

    public static boolean isNetworkConnected(Context ctx) {
        if (ctx == null) return true;
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network nw = cm.getActiveNetwork();
                if (nw == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(nw);
                return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            }
            return cm.getActiveNetworkInfo() != null && cm.getActiveNetworkInfo().isConnected();
        } catch (Exception e) {
            return true;
        }
    }

    private static String normalizeKind(String kind) {
        String safe = kind != null ? kind.trim().toLowerCase(Locale.US) : "";
        if ("stock_reminder".equals(safe) || "buy_cost_reminder".equals(safe) || "buy_cost_set".equals(safe) || "expiry_reminder".equals(safe)) {
            return "reminder";
        }
        return safe.isEmpty() ? "stock" : safe;
    }

    public static void markAlertHandled(Context context, String kind, String key, long timestamp) {
        if (context == null) return;
        synchronized (PREFS_LOCK) {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit();
            String safeKind = normalizeKind(kind);
            String safeKey = key != null ? key.trim() : "";
            long ts = timestamp > 0L ? timestamp : System.currentTimeMillis();

            if ("broadcast".equals(safeKind)) {
                long prevTs = prefs.getLong("last_broadcast_ts", 0L);
                if (ts > prevTs) {
                    editor.putLong("last_broadcast_ts", ts);
                }
                if (!safeKey.isEmpty()) {
                    Set<String> set = new HashSet<>(prefs.getStringSet("notified_broadcast_keys", new HashSet<>()));
                    set.add(safeKey);
                    editor.putStringSet("notified_broadcast_keys", trimStringSet(set, 200));
                }
            } else if ("security".equals(safeKind)) {
                long prevTs = prefs.getLong("last_security_ts", 0L);
                if (ts > prevTs) {
                    editor.putLong("last_security_ts", ts);
                }
                if (!safeKey.isEmpty()) {
                    Set<String> set = new HashSet<>(prefs.getStringSet("notified_security_keys", new HashSet<>()));
                    set.add(safeKey);
                    editor.putStringSet("notified_security_keys", trimStringSet(set, 200));
                }
            } else if ("conflict".equals(safeKind)) {
                if (!safeKey.isEmpty()) {
                    Set<String> set = new HashSet<>(prefs.getStringSet("notified_conflict_keys", new HashSet<>()));
                    set.add(safeKey);
                    editor.putStringSet("notified_conflict_keys", trimStringSet(set, 200));
                }
            } else if ("digest".equals(safeKind)) {
                if (!safeKey.isEmpty()) {
                    Set<String> set = new HashSet<>(prefs.getStringSet("notified_digest_keys", new HashSet<>()));
                    set.add(safeKey);
                    editor.putStringSet("notified_digest_keys", trimStringSet(set, 200));
                }
            } else if ("reminder".equals(safeKind)) {
                if (!safeKey.isEmpty()) {
                    Set<String> set = new HashSet<>(prefs.getStringSet("notified_reminder_keys", new HashSet<>()));
                    set.add(safeKey);
                    editor.putStringSet("notified_reminder_keys", trimStringSet(set, 200));
                }
            } else if ("stock".equals(safeKind)) {
                if (!safeKey.isEmpty()) {
                    if (safeKey.startsWith("stock_canonical_")) {
                        recordCanonicalStockHandled(prefs, editor, safeKey, ts);
                    } else {
                        Set<String> set = new HashSet<>(prefs.getStringSet("notified_stock_keys", new HashSet<>()));
                        set.add(safeKey);
                        editor.putStringSet("notified_stock_keys", trimStringSet(set, 250));
                    }
                }
            }
            editor.apply();
        }
    }

    public static boolean wasAlertHandled(Context context, String kind, String key, long timestamp) {
        if (context == null) return false;
        synchronized (PREFS_LOCK) {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            long now = System.currentTimeMillis();
            if (timestamp > 0L) {
                // Strictly expire notifications older than 24 hours (1 day)
                if (now - timestamp >= 86400000L) {
                    return true;
                }
                // Never replay notifications created before the app install or current account sign-in baseline
                long installBaseline = prefs.getLong("install_baseline_ts", 0L);
                if (installBaseline > 0L && timestamp < installBaseline - 5000L) {
                    return true;
                }
            }
            String safeKind = normalizeKind(kind);
            String safeKey = key != null ? key.trim() : "";

            if ("broadcast".equals(safeKind)) {
                return !safeKey.isEmpty() && prefs.getStringSet("notified_broadcast_keys", new HashSet<>()).contains(safeKey);
            } else if ("digest".equals(safeKind)) {
                return !safeKey.isEmpty() && prefs.getStringSet("notified_digest_keys", new HashSet<>()).contains(safeKey);
            } else if ("reminder".equals(safeKind)) {
                return !safeKey.isEmpty() && prefs.getStringSet("notified_reminder_keys", new HashSet<>()).contains(safeKey);
            } else if ("security".equals(safeKind)) {
                return !safeKey.isEmpty() && prefs.getStringSet("notified_security_keys", new HashSet<>()).contains(safeKey);
            } else if ("conflict".equals(safeKind)) {
                return !safeKey.isEmpty() && prefs.getStringSet("notified_conflict_keys", new HashSet<>()).contains(safeKey);
            } else if ("stock".equals(safeKind)) {
                if (safeKey.isEmpty()) return false;
                if (safeKey.startsWith("stock_canonical_")) {
                    return wasCanonicalStockRecentlyHandled(prefs, safeKey, now);
                }
                return prefs.getStringSet("notified_stock_keys", new HashSet<>()).contains(safeKey);
            }
            return false;
        }
    }

    private static Set<String> trimStringSet(Set<String> set, int maxSize) {
        if (set.size() <= maxSize) return set;
        Set<String> trimmed = new HashSet<>();
        int keepStart = set.size() - maxSize;
        int idx = 0;
        for (String s : set) {
            if (idx >= keepStart) {
                trimmed.add(s);
            }
            idx++;
        }
        return trimmed;
    }

    private static JSONObject loadCanonicalStockMap(SharedPreferences prefs) {
        try {
            String raw = prefs.getString("recent_stock_states_json", "{}");
            return new JSONObject(raw != null ? raw : "{}");
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static boolean wasCanonicalStockRecentlyHandled(SharedPreferences prefs, String canonicalKey, long now) {
        if (canonicalKey == null || canonicalKey.isEmpty()) return false;
        JSONObject map = loadCanonicalStockMap(prefs);
        long prevTs = map.optLong(canonicalKey, 0L);
        return prevTs > 0L && (now - prevTs) < CANONICAL_STOCK_TTL_MS;
    }

    private static void recordCanonicalStockHandled(
            SharedPreferences prefs,
            SharedPreferences.Editor editor,
            String canonicalKey,
            long now
    ) {
        try {
            JSONObject map = loadCanonicalStockMap(prefs);
            long cutoff = System.currentTimeMillis() - CANONICAL_STOCK_TTL_MS;
            JSONObject pruned = new JSONObject();
            Iterator<String> it = map.keys();
            while (it.hasNext()) {
                String k = it.next();
                long v = map.optLong(k, 0L);
                if (v > cutoff) {
                    pruned.put(k, v);
                }
            }
            pruned.put(canonicalKey, now);
            editor.putString("recent_stock_states_json", pruned.toString());
        } catch (Exception ignored) {
        }
    }

    public static void ensureBaselineInitialized(Context context) {
        if (context == null) return;
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean("baseline_timestamps_seeded_v2", false)) {
            long now = System.currentTimeMillis();
            prefs.edit()
                    .putLong("install_baseline_ts", Math.max(prefs.getLong("install_baseline_ts", 0L), now))
                    .putLong("last_broadcast_ts", Math.max(prefs.getLong("last_broadcast_ts", 0L), now))
                    .putLong("last_security_ts", Math.max(prefs.getLong("last_security_ts", 0L), now))
                    .putLong("last_stock_ts", Math.max(prefs.getLong("last_stock_ts", 0L), now))
                    .putLong("last_conflict_ts", Math.max(prefs.getLong("last_conflict_ts", 0L), now))
                    .putBoolean("baseline_timestamps_seeded_v2", true)
                    .apply();
        }
    }

    public static boolean areNotificationsEnabled(Context context) {
        if (context == null) return true;
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getBoolean("notifications_enabled", true);
    }

    public static void setNotificationsEnabled(Context context, boolean enabled) {
        if (context == null) return;
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean("notifications_enabled", enabled).apply();
    }

    @NonNull
    @Override
    public Result doWork() {
        runAlertCheckNow(getApplicationContext());
        return Result.success();
    }

    public static void runAlertCheckNow(Context context) {
        if (context == null) return;
        if (!IS_RUNNING_CHECK.compareAndSet(false, true)) {
            return;
        }
        PowerManager.WakeLock wakeLock = null;
        try {
            try {
                PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BuzzPOS:AlertCheckWakeLock");
                    wakeLock.setReferenceCounted(false);
                    wakeLock.acquire(15000L);
                }
            } catch (Exception ignored) {
            }

            Context appCtx = context.getApplicationContext();
            ensureChannel(appCtx);
            ensureBaselineInitialized(appCtx);

            SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            if (!prefs.getBoolean("notifications_enabled", true)) {
                return;
            }
            boolean authContextKnown = prefs.getBoolean("auth_context_known", false);
            String currentUid = prefs.getString("current_uid", "");
            if (!authContextKnown || currentUid.isEmpty()) {
                return;
            }

            boolean isFirstRun = !prefs.getBoolean("worker_initialized_v2", false);

            // SINGLE authoritative notification channel: Cloudflare Durable Object Notification Hub
            boolean ok = checkCloudflareEvents(appCtx, prefs, isFirstRun);

            if (ok && isFirstRun) {
                synchronized (PREFS_LOCK) {
                    prefs.edit()
                            .putBoolean("worker_initialized_v1", true)
                            .putBoolean("worker_initialized_v2", true)
                            .apply();
                }
            }
        } finally {
            if (wakeLock != null) {
                try {
                    if (wakeLock.isHeld()) {
                        wakeLock.release();
                    }
                } catch (Exception ignored) {
                }
            }
            IS_RUNNING_CHECK.set(false);
        }
    }

    private static boolean doesEventMatchNativeRole(
            JSONObject ev,
            String uid,
            String email,
            boolean isAdmin,
            boolean isRealAdmin,
            String deviceId
    ) {
        if (ev == null || uid == null || uid.trim().isEmpty()) return false;
        String rawKind = ev.optString("kind", "stock").trim().toLowerCase(Locale.US);
        String evId = ev.optString("id", "").trim().toLowerCase(Locale.US);
        String canonicalKey = ev.optString("canonicalKey", "").trim().toLowerCase(Locale.US);
        String targetAudience = ev.optString("targetAudience", "all").trim().toLowerCase(Locale.US);
        boolean hasAdminOnlyPrefix = evId.startsWith("digest_")
                || evId.startsWith("daily_digest_")
                || evId.startsWith("security_")
                || evId.startsWith("unset_buy_cost_")
                || evId.startsWith("buy_cost_set_")
                || evId.startsWith("expiry_")
                || evId.startsWith("backup_")
                || evId.startsWith("offline_conflict_")
                || evId.startsWith("conflict_")
                || evId.startsWith("account_governance_")
                || canonicalKey.startsWith("digest_")
                || canonicalKey.startsWith("daily_digest_")
                || canonicalKey.startsWith("security_")
                || canonicalKey.startsWith("unset_buy_cost_")
                || canonicalKey.startsWith("buy_cost_set_")
                || canonicalKey.startsWith("expiry_")
                || canonicalKey.startsWith("backup_")
                || canonicalKey.startsWith("offline_conflict_")
                || canonicalKey.startsWith("conflict_")
                || canonicalKey.startsWith("account_governance_");
        boolean realAdminsOnly = ev.optBoolean("realAdminsOnly", false)
                || hasAdminOnlyPrefix
                || "digest".equals(rawKind)
                || "backup".equals(rawKind)
                || "security".equals(rawKind)
                || "buy_cost_reminder".equals(rawKind)
                || "buy_cost_set".equals(rawKind)
                || "expiry_reminder".equals(rawKind)
                || "conflict".equals(rawKind)
                || "account_governance".equals(rawKind);
        if (realAdminsOnly && !isRealAdmin) {
            return false;
        }
        if (!isRealAdmin) {
            boolean isAllowedStockAlert =
                    ("stock".equals(rawKind) || "stock_reminder".equals(rawKind))
                            && !"admins".equals(targetAudience);
            boolean isAllowedBroadcast =
                    "broadcast".equals(rawKind)
                            && ("all".equals(targetAudience) || "users".equals(targetAudience));
            if (!isAllowedStockAlert && !isAllowedBroadcast) {
                return false;
            }
        }
        if ("users".equals(targetAudience) && isRealAdmin) {
            return false;
        }

        String sourceUid = ev.optString("sourceUid", "").trim();
        String sourceEmail = ev.optString("sourceEmail", "").trim().toLowerCase(Locale.US);
        String sourceDeviceId = ev.optString("sourceDeviceId", "").trim();

        if ("security".equals(rawKind)) {
            if (!uid.isEmpty() && uid.equals(sourceUid)) return false;
            if (!email.isEmpty() && email.equals(sourceEmail)) return false;
            if (!deviceId.isEmpty() && deviceId.equals(sourceDeviceId)) return false;
            return isRealAdmin;
        }

        if ("broadcast".equals(rawKind) || ev.optBoolean("excludeOriginator", false)) {
            if (!deviceId.isEmpty() && !sourceDeviceId.isEmpty()) {
                if (deviceId.equals(sourceDeviceId)) return false;
            } else if (!uid.isEmpty() && uid.equals(sourceUid)) {
                return false;
            }
        }

        if ("conflict".equals(rawKind)) {
            return isRealAdmin;
        }

        if ("admins".equals(targetAudience) && !isRealAdmin) {
            return false;
        }
        return true;
    }

    private static boolean isEventAcknowledgedByAccount(JSONObject ev, String rawUid, String rawEmail) {
        if (ev == null) return false;
        String uid = rawUid != null ? rawUid.trim() : "";
        String email = rawEmail != null ? rawEmail.trim().toLowerCase() : "";
        if (!uid.isEmpty()) {
            JSONArray ackUids = ev.optJSONArray("acknowledgedByUids");
            if (ackUids != null) {
                for (int i = 0; i < ackUids.length(); i++) {
                    if (uid.equals(ackUids.optString(i, "").trim())) {
                        return true;
                    }
                }
            }
        }
        if (!email.isEmpty()) {
            JSONArray ackEmails = ev.optJSONArray("acknowledgedByEmails");
            if (ackEmails != null) {
                for (int i = 0; i < ackEmails.length(); i++) {
                    if (email.equals(ackEmails.optString(i, "").trim().toLowerCase())) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    private static boolean checkCloudflareEvents(Context context, SharedPreferences prefs, boolean isFirstRun) {
        try {
            String currentUid = prefs.getString("current_uid", "");
            if (currentUid == null || currentUid.trim().isEmpty()) {
                return false;
            }
            String currentEmail = prefs.getString("current_email", "");
            boolean isRealAdmin = prefs.getBoolean("is_real_admin", false);
            boolean isAdmin = isRealAdmin || prefs.getBoolean("is_admin", false);
            String deviceId = prefs.getString("device_id", "");
            long lastCursor = getLastEventCursor(context);
            boolean shouldSeedOnly = isFirstRun || lastCursor <= 0L;

            String queryUrl = buildPullUrl(lastCursor, currentUid, currentEmail, isAdmin, isRealAdmin, deviceId);
            JSONObject resp = fetchJson(queryUrl);
            if (resp == null || !resp.optBoolean("ok", false)) {
                return false;
            }

            long latestCursor = resp.optLong("latestCursor", lastCursor);
            long serverTime = resp.optLong("serverTime", System.currentTimeMillis());

            if (shouldSeedOnly) {
                long seedCursor = latestCursor > 0L ? latestCursor : serverTime;
                setLastEventCursor(context, seedCursor);
                return true;
            }

            JSONArray events = resp.optJSONArray("events");
            long maxSeenCursor = Math.max(lastCursor, latestCursor);
            if (events != null) {
                for (int i = 0; i < events.length(); i++) {
                    JSONObject ev = events.optJSONObject(i);
                    if (ev == null) continue;
                    long evCursor = ev.optLong("cursor", 0L);
                    if (evCursor > maxSeenCursor) {
                        maxSeenCursor = evCursor;
                    }
                    String evId = ev.optString("id", "").trim();
                    String kind = normalizeKind(ev.optString("kind", "stock"));
                    String canonicalKey = ev.optString("canonicalKey", evId).trim();
                    if (canonicalKey.isEmpty()) canonicalKey = evId;
                    long ts = ev.optLong("timestamp", evCursor > 0L ? evCursor : System.currentTimeMillis());

                    if (evId.isEmpty()) continue;
                    if (isEventAcknowledgedByAccount(ev, currentUid, currentEmail)) {
                        markAlertHandled(context, kind, evId, ts);
                        markAlertHandled(context, kind, canonicalKey, ts);
                        continue;
                    }
                    if (!doesEventMatchNativeRole(ev, currentUid, currentEmail, isAdmin, isRealAdmin, deviceId)) {
                        continue;
                    }
                    if (wasAlertHandled(context, kind, evId, ts) || wasAlertHandled(context, kind, canonicalKey, ts)) {
                        continue;
                    }

                    markAlertHandled(context, kind, evId, ts);
                    markAlertHandled(context, kind, canonicalKey, ts);

                    String title = ev.optString("title", "Buzz POS Alert");
                    String body = ev.optString("body", "");
                    sendNotification(context, deterministicId(canonicalKey), title, body);
                }
            }

            if (maxSeenCursor > lastCursor) {
                setLastEventCursor(context, maxSeenCursor);
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static JSONObject fetchJson(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            int code = conn.getResponseCode();
            if (code != 200) return null;

            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream()))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
            }
            return new JSONObject(sb.toString());
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
            if (existing != null) return;

            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Buzz POS Critical Alerts",
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("Real-time stock, conflict, admin broadcast, and security alerts");
            channel.enableVibration(true);
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            channel.setSound(soundUri, attrs);
            nm.createNotificationChannel(channel);
        }
    }

    public static boolean hasSystemNotificationPermission(Context context) {
        if (context == null) return false;
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    return false;
                }
            }
            return NotificationManagerCompat.from(context).areNotificationsEnabled();
        } catch (Exception e) {
            return true;
        }
    }

    public static boolean showNativeNotification(Context context, int id, String title, String body) {
        return sendNotification(context, id, title, body);
    }

    public static boolean sendNotification(Context context, int id, String title, String body) {
        if (!hasSystemNotificationPermission(context)) {
            return false;
        }
        ensureChannel(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(context, id, launchIntent, flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(pi);

        try {
            nm.notify(id, builder.build());
            return true;
        } catch (SecurityException se) {
            return false;
        }
    }
}
