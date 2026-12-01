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
     - `"30 19 * * *"` (1:00 AM IST: nightly Firestore backup + Daily Store Digest notification)
     - `"30 3 * * *"` (9:00 AM IST: morning Out-of-Stock / Low-Stock, Missing Buy-Cost, and Per-Batch 6-Day Elapsed / 4-Days-Left Quantity Expiry reminders)

2. Verify what changed in `cloudflare-worker/buzz-ai.mjs` for `v1.4.0`:
   - `filterEventsForClient` & `normalizeServerEvent` now strictly enforce `isRealAdmin === true` (`realAdminsOnly: true`) for Daily Z-Report (`digest`), nightly backups (`backup`), security lockout/break-in alerts (`security`), buy-cost reminders (`buy_cost_reminder`, `buy_cost_set`), and `targetAudience: "admins"` notifications — so normal users NEVER receive Z-Report or admin notifications even if an older client passes `role=admin` with `isRealAdmin=false`.
   - `runDailyMorningReminders` now includes pre-existing catalog products without a `createdAt` timestamp in `overdueBuyCost` so the missing buy-cost count matches Admin → Buy Prices.
   - `collectBatchExpiryEvents(products, businessDate, nowMs)` triggers after **6 days** on a 10-day Frozen batch (`EXPIRY_WARNING_DAYS = 4`, i.e., `daysLeft <= 4`), evaluates each restock batch independently by `batch.id`, includes the **exact remaining quantity in pieces** (packet system completely removed), and has **all Lot Number text completely removed**.
   - `GET /api/profile/photo?uid=<uid>` & `POST /api/profile/photo` backed by `BuzzNotificationHub` Durable Object storage (`this.ctx.storage`, key `profile_photo:<uid>`) + KV backup (`BUZZ_EVENTS_KV`), providing zero-latency cloud profile photo persistence and conflict-free timestamp resolution (`customPhotoUpdatedAt`) alongside Firestore.
   - `/api/health` returns `"version": "1.4.0"`.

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

   b) Server-side Notification Hub check:
      ```bash
      curl -s https://buzz-ai.dassusuman2009.workers.dev/api/events/stats
      ```
      MUST return `"ok": true, "hub": "durable-object"`.

   c) Daily & Per-Batch Expiry reminders endpoint check:
      ```bash
      curl -s -X POST https://buzz-ai.dassusuman2009.workers.dev/api/events/run-daily-reminders
      ```
      MUST return `{"ok":true,"summary":...}` (including `expiryAlertCount`).

   d) Profile Photo Durable Object backup endpoint check:
      ```bash
      curl -s "https://buzz-ai.dassusuman2009.workers.dev/api/profile/photo?uid=health_test_uid"
      ```
      MUST return `{"ok":true,"uid":"health_test_uid","photoURL":null,"updatedAt":0}`.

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
   - `android/app/src/main/java/com/smartrooti/billing/BuzzNotificationWorker.java` (reads `uid`, `role`, `isRealAdmin` from `BuzzNativeAlertPrefs` so background OS notifications pass server role filtering + supports `expiry_reminder` kind)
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
   git commit -m "Buzz v1.4.0: Redesign See Batches modal, fix Google login & Android reinstall profile photo overwrite, link profile photo to Cloudflare DO, harden offline SQLite sync, restore tactile whitish card press highlight & water-smooth Admin animations"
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
- Redesigned "See Batches" Sheet (`ProductBatchModal`): clean top-to-bottom FIFO batch ledger with 3-metric overview strip (Total Stock, Active Batches, Next Expiry), progress bar & shelf-life visual timeline per batch, and "Change Dates" button completely removed so added/expiry dates are read-only and tamper-free.
- Fixed Profile Picture Revert Bug on Reinstall & Google Sign-In (`AuthContext.tsx` + `AndroidManifest.xml` + `cloudflare-worker/buzz-ai.mjs`):
  - Google Sign-In no longer blindly overwrites `users/{uid}.photoURL` with Google's default avatar when `customPhotoUpdatedAt` exists in Firestore or Cloudflare Durable Object (`GET/POST /api/profile/photo`).
  - Disabled Android Auto-Backup (`android:allowBackup="false"`, `android:fullBackupContent="false"`) so uninstalling and reinstalling the APK never restores stale WebView `localStorage` over newer cloud data.
- Hardened Direct Online Sync & Offline SQLite Cache (`firestoreWriteGuard.ts`, `billCheckoutOps.ts`, `ProductsContext.tsx`, `OtherCostsContext.tsx`, `sqliteAdapter.ts`):
  - Raised online commit window to 10s (`commitOfflineReady`) across all product, bill, udhaar, and cost writes so online changes upload directly to Firestore before resolving.
  - Fixed `sqliteSaveProduct` to always merge partial product updates with the existing SQLite/IndexedDB row so editing a product never wipes `costPrice`, `costBatches`, `stockBatches`, or `soldCount`.
  - Fixed `computeProductSignature` to include `costPrice`, `costBatches`, and the tail of `image` so buy-price edits and photo updates never get skipped by SQLite diffing.
- Restored Tactile Whitish Surface Press Highlight & Water-Smooth Animations (`index.css`, `Home.tsx`, `Products.tsx`, `Checkout.tsx`, `History.tsx`, `OtherCosts.tsx`, `AllBills.tsx`, `Analytics.tsx`, `Admin.tsx`):
  - Restored the subtle whitish press highlight (`hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c]`) across all cards and rows in POS, Stock, Checkout, Activity, Analytics, and Admin.
  - Wrapped all Admin panel sub-views (`Buy Prices`, `User Accounts`, `Sync Conflicts`, `Activity Logs`, `Reset PIN`, `Dashboard`, and `PIN Login`) in `<AnimatePresence mode="wait">` with staggered water-flow spring transitions.
```
