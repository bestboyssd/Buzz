# Antigravity Deployment & APK Build Prompt (`Buzz v1.4.0`)

> **🚀 ACTION REQUIRED BY ANTIGRAVITY (`v1.4.0`)** — Deploy the updated `cloudflare-worker/buzz-ai.mjs` to Cloudflare Workers (`https://buzz-ai.dassusuman2009.workers.dev`, Account `004b1e645593363772bd49517a72bd63`) so the 24/7 Edge Server runs the new **Lot-Free Per-Batch 10-Day Frozen Expiry & 6-Day Quantity Expiry Alert** logic (`EXPIRY_WARNING_DAYS = 4`, showing exact expiring quantity per batch), and build/publish `Buzz-v1.4.0.apk` to GitHub Releases (`v1.4.0`).

Copy and paste the entire prompt inside the block below directly to Antigravity after pulling/uploading this source code:

---

```text
You are deploying Buzz POS v1.4.0 (Cloudflare 24/7 Edge Server + Android APK + GitHub Release).
Because AI Studio cannot directly deploy to the remote Cloudflare Worker account, you MUST deploy `cloudflare-worker/buzz-ai.mjs` to Cloudflare AND build/publish `Buzz-v1.4.0.apk`.
Follow EVERY step below in exact order and do NOT skip verification checks.

=====================================================================
STEP 1 — DEPLOY CLOUDFLARE WORKER (`buzz-ai` v1.4.0)
=====================================================================
Working directory: `cloudflare-worker/`
Cloudflare Account ID: `004b1e645593363772bd49517a72bd63`
Live Worker URL: `https://buzz-ai.dassusuman2009.workers.dev`

1. Verify `cloudflare-worker/wrangler.toml` is intact with ALL bindings:
   - `name = "buzz-ai"`, `main = "buzz-ai.mjs"`
   - KV Namespace: `BUZZ_EVENTS_KV` (`id = "926ae8a03ab349449b1970d2e05f54d1"`)
   - Durable Object: `BUZZ_NOTIFICATION_HUB` -> `class_name = "BuzzNotificationHub"`
     with SQLite migration `tag = "v1-buzz-notification-hub"`, `new_sqlite_classes = ["BuzzNotificationHub"]`
   - Cron triggers:
     - `"30 18 * * *"` (12:00 AM IST midnight shift close: nightly Firestore backup + Daily Store Digest notification)
     - `"30 3 * * *"` (9:00 AM IST: morning Out-of-Stock / Low-Stock, Missing Buy-Cost, and Per-Batch 6-Day Elapsed / 4-Days-Left Quantity Expiry reminders)

2. Verify what changed in `cloudflare-worker/buzz-ai.mjs` for `v1.4.0`:
   - `filterEventsForClient` & `normalizeServerEvent` now strictly enforce `isRealAdmin === true` (`realAdminsOnly: true`) for Daily Z-Report (`digest`), nightly backups (`backup`), security lockout/break-in alerts (`security`), buy-cost reminders (`buy_cost_reminder`, `buy_cost_set`), and `targetAudience: "admins"` notifications — so normal users NEVER receive Z-Report or admin notifications even if an older client passes `role=admin` with `isRealAdmin=false`.
   - `runDailyMorningReminders` now includes pre-existing catalog products without a `createdAt` timestamp in `overdueBuyCost` so the missing buy-cost count matches Admin → Buy Prices.
   - `collectBatchExpiryEvents(products, businessDate, nowMs)` triggers after **6 days** on a 10-day Frozen batch (`EXPIRY_WARNING_DAYS = 4`, i.e., `daysLeft <= 4`), evaluates each restock batch independently by `batch.id`, includes the **exact remaining quantity in pieces** (packet system completely removed), and has **all Lot Number text completely removed**.
   - `GET /api/profile/photo?uid=<uid>` & `POST /api/profile/photo` backed by `BuzzNotificationHub` Durable Object storage (`this.ctx.storage`, key `profile_photo:<uid>`) + KV backup (`BUZZ_EVENTS_KV`), providing zero-latency cloud profile photo persistence and conflict-free timestamp resolution (`customPhotoUpdatedAt`) alongside Firestore.
   - `EVENT_RETENTION_MS = 24 * 60 * 60 * 1000` (strict 24-hour / 1-day auto-expiry on all server notifications including broadcasts) + `pruneRestockedStockEvents` (`POST /prune-stock` invoked automatically on `/api/store/sync` and `appendEventsToState` superseding older stock alerts per `productId`) + `since <= 0` returning `events: []` so new users and reinstalled apps NEVER receive a historical notification shower or stale "Out of Stock" alerts for restocked items (like Luchi).
   - **Per-Account Cross-Device Alert Acknowledgment (`POST /api/events/ack`)**:
     - Because Web Auth (`tidy-byte-g5xj8`) and Native Android Auth (`buzz-8521` in `google-services.json`) generate different Firebase `uid` values for the **same Google account (`email`)**, acknowledging/dismissing an alert (Security Alert, Broadcast Notification, Offline Stock Conflict, or Missing Buy-Cost Reminder) on **any one device** of that account (e.g., 1 PC or either of 2 Android phones) records both `uid` and normalized `email` (`acknowledgedByUids`, `acknowledgedByEmails`) in Firestore (`settings/alert_acks_<emailSlug>`) AND pushes `POST /api/events/ack` to `BuzzNotificationHub`.
     - `BuzzNotificationHub` immediately stamps `acknowledgedByUids` / `acknowledgedByEmails` on matching events, filters them out of `GET /api/events/pull` (`filterEventsForClient`) for any device sharing that `uid` or `email`, and pushes a live `{ type: "ack", ack }` WebSocket/SSE frame to all connected devices of that same account so the alert closes everywhere on that account — while any **different account** still receives and acknowledges the alert independently.
   - **Unified Email-Keyed Buzz AI Chat History (`GET /api/chat/history` & `POST /api/chat/history`)**:
     - `AdminAIAssistant.tsx` now keys cloud chat history by **normalized email first** (`settings/ai_chat_history_<emailSlug>`) instead of only `user.uid`, automatically merges any existing UID-scoped `settings/ai_chat_history_<uid>` documents from PC (`uid_web`) and phones (`uid_android`), and mirrors to Cloudflare Edge (`GET/POST /api/chat/history?email=<email>&uid=<uid>`) so all devices logged into the same Google account share one continuous AI conversation.
   - `/api/health` returns `"version": "1.4.0"` with `"per-account-event-ack"` and `"edge-ai-chat-history-sync"` in `features`.

3. Verify the Worker secret `GEMINI_API_KEY` is set:
   ```bash
   cd cloudflare-worker
   npx wrangler secret list
   ```
   If `GEMINI_API_KEY` is missing, set it with `npx wrangler secret put GEMINI_API_KEY`.

4. DO NOT change the AI model policy in `cloudflare-worker/buzz-ai.mjs`:
   - `CLOUDFLARE_GEMINI_MODEL = "gemini-3.5-flash-lite"` MUST remain the ONLY model used for:
     - `POST /api/gemini/chat`
     - `POST /api/gemini/chat-stream`
     - `POST /api/gemini/transcribe` (strict English, Bengali `বাংলা`, and Hindi `हिन्दी` ONLY — anti-Punjabi script guard + romanized Indic guard + `temperature: 0` + store product `vocabHints`)
     - `POST /api/gemini/analyze-media`
   - `CLOUDFLARE_TTS_MODEL = "gemini-3.8-flash-lite-tts"` is used EXCLUSIVELY for `POST /api/gemini/tts` (natural 24kHz `"Kore"` neural voice for the Listen button on both Web and Android APK).

5. Deploy the Worker to Cloudflare:
   ```bash
   cd cloudflare-worker
   npx wrangler deploy
   ```

6. Run ALL Cloudflare post-deploy verification checks (ALL MUST PASS):
   a) Health check:
      ```bash
      curl -s https://buzz-ai.dassusuman2009.workers.dev/api/health
      ```
      MUST return:
      - `"version": "1.4.0"`
      - `"model": "gemini-3.5-flash-lite"`
      - `"models": { "chat": "gemini-3.5-flash-lite", "vision": "gemini-3.5-flash-lite", "asr": "gemini-3.5-flash-lite", "tts": "gemini-3.8-flash-lite-tts" }`
      - `"geminiConfigured": true`
      - `"durableObjectHubEnabled": true`
      - `"notificationMode": "durable-object-realtime-push"`
      - `"features"` containing `"per-account-event-ack"` and `"edge-ai-chat-history-sync"`

   b) Server-side Notification Hub check:
      ```bash
      curl -s https://buzz-ai.dassusuman2009.workers.dev/api/events/stats
      ```
      MUST return `"ok": true, "hub": "durable-object"`.

   c) Per-account Event Ack endpoint check:
      ```bash
      curl -s -X POST https://buzz-ai.dassusuman2009.workers.dev/api/events/ack \
        -H "Content-Type: application/json" \
        -d '{"kind":"broadcast","canonicalKey":"health_test_ack","uid":"test_uid","email":"test@example.com"}'
      ```
      MUST return `{"ok":true,...}`.

   d) Unified Edge AI Chat History endpoint check:
      ```bash
      curl -s "https://buzz-ai.dassusuman2009.workers.dev/api/chat/history?email=test@example.com&uid=test_uid"
      ```
      MUST return `{"ok":true,"email":"test@example.com","uid":"test_uid","messages":[]...}`.

   e) Daily & Per-Batch Expiry reminders endpoint check:
      ```bash
      curl -s -X POST https://buzz-ai.dassusuman2009.workers.dev/api/events/run-daily-reminders
      ```
      MUST return `{"ok":true,"summary":...}` (including `expiryAlertCount`).

   f) Profile Photo Durable Object backup endpoint check:
      ```bash
      curl -s "https://buzz-ai.dassusuman2009.workers.dev/api/profile/photo?email=test@example.com"
      ```
      MUST return `{"ok":true,...}`.

=====================================================================
STEP 2 — BUILD WEB BUNDLE & SYNC CAPACITOR ANDROID PROJECT
=====================================================================
From the repository root:

1. Install dependencies & run unit tests + production build:
   ```bash
   npm install
   npx tsx --test --test-force-exit src/lib/*.test.ts
   npm run build
   ```
   Confirm `package.json`, `metadata.json`, `index.html`, `android/app/build.gradle`, and `cloudflare-worker/buzz-ai.mjs` are all at version `1.4.0` (`versionCode 140`, `versionName "1.4.0"`).

2. Confirm `android/app/google-services.json` is present and untruncated (`project_id: "buzz-8521"`, required for native Android Google Sign-In).

3. Verify `android/app/src/main/AndroidManifest.xml` has Android Auto-Backup disabled so uninstalling and reinstalling the APK never restores stale WebView `localStorage` or old cached profile pictures:
   - `android:allowBackup="false"`
   - `android:fullBackupContent="false"`

4. Sync updated web assets and native Java files into Android:
   ```bash
   npx cap sync android
   node scripts/patch-capacitor-android.mjs
   ```

5. Verify the updated native Android files are present:
   - `android/app/src/main/java/com/smartrooti/billing/MainActivity.java` (exports `syncAuthIdentity` for background worker auth headers + native notification delivery + SmartRooti 80mm thermal print bridge)
   - `android/app/src/main/java/com/smartrooti/billing/BuzzNotificationWorker.java` (seeds `last_cf_cursor = now` and `install_baseline_ts` on login/reinstall, checks `acknowledgedByUids` & `acknowledgedByEmails` per account, and enforces 24-hour event expiry so background pulls never replay historical or already-acknowledged alerts)
   - `android/app/src/main/java/com/smartrooti/billing/BuzzRealtimeSyncService.java` (instant reconnect catch-up)

=====================================================================
STEP 3 — BUILD & TEST ANDROID APK (`Buzz-v1.4.0.apk`)
=====================================================================
```bash
cd android
./gradlew testDebugUnitTest
./gradlew assembleDebug
```
(Or `./gradlew assembleRelease` if your signing keystore is configured.)

Copy/rename the output APK to `Buzz-v1.4.0.apk` (do NOT name it generic `Buzz.apk`).

=====================================================================
STEP 4 — PUBLISH TO GITHUB & GITHUB RELEASES (`v1.4.0`)
=====================================================================
1. Commit and push all source changes to `main`:
   ```bash
   git status
   git add .
   git commit -m "Buzz v1.4.0: unify AI chat history & settings by email across PC/phones, add per-account cross-device alert acknowledgment (/api/events/ack), and 24h notification expiry"
   git push origin main
   ```

2. Create or update GitHub Release tag `v1.4.0` on `bestboyssd/Buzz` with ONLY the single asset `Buzz-v1.4.0.apk`.

3. Verify the release is visible via Cloudflare edge cache:
   ```bash
   curl -s https://buzz-ai.dassusuman2009.workers.dev/api/releases/latest
   ```

=====================================================================
WHAT WAS UPDATED IN v1.4.0 (SUMMARY FOR RELEASE NOTES)
=====================================================================
- Per-Account Cross-Device Alert Acknowledgment (`cloudflare-worker/buzz-ai.mjs`, `cloudflareEvents.ts`, `App.tsx`, `BuzzNotificationWorker.java`):
  - Confirming/acknowledging any alert (Security Alert, Broadcast Notification, Offline Bill Stock Conflict, or Missing Buy-Cost Reminder) on one device (PC or Phone) now acknowledges it for that entire account (`user.uid` + normalized `user.email`) across all devices via Firestore (`settings/alert_acks_<emailSlug>`) and Cloudflare (`POST /api/events/ack` + live WebSocket/SSE `type: "ack"` push), while separate accounts still receive and acknowledge alerts independently.
- Unified Cross-Platform Buzz AI Chat History & Profile Preferences (`AdminAIAssistant.tsx`, `AuthContext.tsx`, `Settings.tsx`, `cloudflare-worker/buzz-ai.mjs`):
  - Resolved the PC Web Auth (`tidy-byte-g5xj8`) vs. Android Native Auth (`buzz-8521`) UID split by keying Buzz AI chat history by normalized Google email first (`settings/ai_chat_history_<emailSlug>` + Cloudflare `/api/chat/history`), automatically merging legacy `settings/ai_chat_history_<uid>` conversations from PC and phones into one live thread, and syncing settings across sibling `profile_*` documents.
- 24-Hour Broadcast Auto-Expiry & Anti-Shower Notification Guard (`cloudflare-worker/buzz-ai.mjs`, `cloudflareEvents.ts`, `BuzzNotificationWorker.java`, `sw-notifications.js`, `App.tsx`):
  - All broadcast and server notifications strictly expire after 24 hours (1 day) on both Cloudflare Durable Object storage and Firestore (`settings/admin_broadcast_notification` auto-deletes once > 24h old).
- Smooth Right-to-Left Swipe-to-Delete on Admin Activity Logs & All Bills (`SwipeToDeleteItem.tsx`, `Admin.tsx`, `AllBills.tsx`, disabled on `History.tsx` Business Activity so employees cannot accidentally swipe-delete bills):
  - Swiping a bill in **All Bills** now snaps back and displays the exact `"Delete this bill and restore items to stock?"` confirmation warning (`Cancel` / `Confirm Delete`) before deleting and restoring stock.
- Thermal Receipt & Z-Report Print Updates (`receiptHelpers.ts`, `printerManager.ts`, `zReportPrintEngine.ts`):
  - Printed customer bills (both 58mm/80mm HTML thermal receipts and direct Bluetooth ESC/POS receipts) now display `FSSAI Lic. No.: 22825119000308`.
  - Removed the `Cashier Sign` / `Verified By` signature sections from the Daily Z-Report printout (HTML and ESC/POS).
- Admin Panel Buy Prices, Send Notification & User Accounts Polish (`Admin.tsx`):
  - Unified the Product Buy Prices profit display into a single elevated Cost & Profit strip (eliminating the duplicate profit badge) and disabled the `Update` button until the input buy price differs from the saved buy price.
  - Redesigned the **Send Notification** modal with a 3-column audience selector, quick message templates, and dynamic CTA button.
  - Fixed fast-scroll avatar clipping/ping jitter on PC Chrome in **User Accounts** and deduplicated multi-UID accounts by email.
- Fixed "See Batches" Background Blur & Batch Distribution Colors (`Products.tsx`, `BatchDetailsSheet.tsx`), and removed inner scrolling from the Receipt Details modal (`BillReceiptModal.tsx`).
- Automatic Udhar Amount Removal on Bill Delete (`billCheckoutOps.ts`, `costBatchUtils.ts`, `BillReceiptModal.tsx`, `OtherCosts.tsx`, `Analytics.tsx`).
```
