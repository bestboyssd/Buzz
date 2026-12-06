# Antigravity Deployment & APK Build Prompt (`Buzz v1.4.1`)

> **🚀 ACTION REQUIRED BY ANTIGRAVITY (`v1.4.1`)** — Deploy the updated `cloudflare-worker/buzz-ai.mjs` to Cloudflare Workers (`https://buzz-ai.dassusuman2009.workers.dev`, Account `004b1e645593363772bd49517a72bd63`) so the 24/7 Edge Server runs the new **Frozen Item Low-Stock Threshold (`<= 50` for Frozen items only)** across real-time stock alerts, restock pruning, daily morning reminders, and Buzz AI inventory context, and build/publish `Buzz-v1.4.1.apk` to GitHub Releases (`v1.4.1`).

Copy and paste the entire prompt inside the block below directly to Antigravity after pulling/uploading this source code:

---

```text
You are deploying Buzz POS v1.4.1 (Cloudflare 24/7 Edge Server + Android APK + GitHub Release).
Because AI Studio cannot directly deploy to the remote Cloudflare Worker account, you MUST deploy `cloudflare-worker/buzz-ai.mjs` to Cloudflare AND build/publish `Buzz-v1.4.1.apk`.
Follow EVERY step below in exact order and do NOT skip verification checks.

=====================================================================
STEP 1 — DEPLOY CLOUDFLARE WORKER (`buzz-ai` v1.4.1)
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

2. Verify what changed in `cloudflare-worker/buzz-ai.mjs` for `v1.4.1`:
   - **Frozen Item Low-Stock Threshold (`<= 50` for Frozen items only)**:
     - `classifyStockDrop(prevStock, nextStock, category)` & `handleAtomicCheckout` trigger `low_stock` when a Frozen product (`category === "frozen"`) drops to `<= 50` (from `> 50`), while non-frozen products (`fresh`, `cold drinks`) continue triggering at `<= 10`.
     - `pruneRestockedStockEvents` prunes `low_stock` alerts for Frozen items only when `liveStock > 50` (and `> 10` for non-frozen items).
     - `runDailyMorningReminders` and `buildStoreSystemPrompt` flag Frozen items as low stock at `<= 50` units.
   - `filterEventsForClient` & `normalizeServerEvent` strictly enforce `isRealAdmin === true` (`realAdminsOnly: true`) for Daily Z-Report (`digest`), nightly backups (`backup`), security lockout/break-in alerts (`security`), buy-cost reminders (`buy_cost_reminder`, `buy_cost_set`), and `targetAudience: "admins"` notifications.
   - `collectBatchExpiryEvents(products, businessDate, nowMs)` triggers after **6 days** on a 10-day Frozen batch (`EXPIRY_WARNING_DAYS = 4`, i.e., `daysLeft <= 4`), evaluates each restock batch independently by `batch.id`, includes the **exact remaining quantity in pieces**, and has **all Lot Number text completely removed**.
   - **Per-Account Cross-Device Alert Acknowledgment (`POST /api/events/ack`)** and **Unified Email-Keyed Buzz AI Chat History (`GET /api/chat/history` & `POST /api/chat/history`)**.
   - `/api/health` returns `"version": "1.4.1"` with `"per-account-event-ack"` and `"edge-ai-chat-history-sync"` in `features`.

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
      - `"version": "1.4.1"`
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
   Confirm `package.json`, `metadata.json`, `index.html`, `android/app/build.gradle`, and `cloudflare-worker/buzz-ai.mjs` are all at version `1.4.1` (`versionCode 141`, `versionName "1.4.1"`).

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
   - `android/app/src/main/java/com/smartrooti/billing/MainActivity.java`
   - `android/app/src/main/java/com/smartrooti/billing/BuzzNotificationWorker.java`
   - `android/app/src/main/java/com/smartrooti/billing/BuzzRealtimeSyncService.java`

=====================================================================
STEP 3 — BUILD & TEST ANDROID APK (`Buzz-v1.4.1.apk`)
=====================================================================
```bash
cd android
./gradlew testDebugUnitTest
./gradlew assembleDebug
```
(Or `./gradlew assembleRelease` if your signing keystore is configured.)

Copy/rename the output APK to `Buzz-v1.4.1.apk` (do NOT name it generic `Buzz.apk`).

=====================================================================
STEP 4 — PUBLISH TO GITHUB & GITHUB RELEASES (`v1.4.1`)
=====================================================================
1. Commit and push all source changes to `main`:
   ```bash
   git status
   git add .
   git commit -m "Buzz v1.4.1: from-scratch Store Intelligence redesign, notification background/modal fixes, frozen <=50 low-stock threshold, and latest-batch stock reconciliation"
   git push origin main
   ```

2. Create or update GitHub Release tag `v1.4.1` on `bestboyssd/Buzz` with ONLY the single asset `Buzz-v1.4.1.apk`.

3. Verify the release is visible via Cloudflare edge cache:
   ```bash
   curl -s https://buzz-ai.dassusuman2009.workers.dev/api/releases/latest
   ```

=====================================================================
WHAT WAS UPDATED IN v1.4.1 (SUMMARY FOR RELEASE NOTES)
=====================================================================
- **From-Scratch Store Intelligence Redesign in Analytics** (`src/pages/Analytics.tsx` — lower section only; top financial chart & profit ledger untouched):
  - Replaced the floating 4-pill switcher with a **Unified Header Deck + Architectural Bottom-Underline Navigation Rail** (`Buy Next`, `Velocity`, `Patterns`, `Ask AI` with a 2px sliding underline indicator).
  - **Buy Next**: Replaced the cramped 3-column summary header and squished single-card list with a **2-part Wholesale Restock Docket Banner** and **individual 2-tier restock cards** (Tier 1: product photo, full name, status indicator, and dedicated `Order +X / ₹Y` box; Tier 2: full-width 14-day demand meter with complete untruncated velocity text `Sold 80 in 30d (~2.7/day)` and `stock / target14dStock target (14d)`).
  - **Velocity**: Dedicated **#1 Revenue Leader Spotlight Hero Card** with a 3-metric strip (`Volume`, `Unit spread`, `Store share`), separate `#2`–`#5` Runners-Up card, Category Breakdown cards, and Slow-Moving Stock docket.
  - **Patterns**: Side-by-side `7-day forecast` and `Average bill` cards, standalone `Weekly traffic rhythm` bar chart, **2×2 Shift Performance Bento Matrix** (`Morning`, `Afternoon`, `Evening`, `Night` as 4 individual grid cards), and `Bought together` pairs card.
  - **Ask AI**: Clean 2×2 strategy prompt grid, structured live store briefing card, and command input bar.
- **Notification System Reliability & Deduplication Audit Fixes** (`BuzzNotificationWorker.java`, `MainActivity.java`, `cloudflareEvents.ts`, `utils.ts`, `InAppNotificationBanner.tsx`, `sw-notifications.js`, `cloudflare-worker/buzz-ai.mjs`):
  - Paused WebView WebSocket cursor advancement while native Android is backgrounded (`isNativeBackgrounded()`) so `BuzzNotificationWorker` exclusively owns background push notifications without WebView swallowing them.
  - Protected modal-backed alerts (`broadcast`, `security`, `conflict`, `buy_cost_reminder`) from automatic `seenCursor` dismissal across devices until explicitly acknowledged.
  - Propagated `slotKey` (`slot_stock_<pid>`, `slot_expiry_<pid>_<bid>`) so evolving stock alerts replace the active in-app banner in place instead of stacking.
- **Frozen Item Low-Stock Threshold (`<= 50` for Frozen items only)** (`Products.tsx`, `Analytics.tsx`, `stockAlerts.ts`, `cloudflareEvents.ts`, `geminiApi.ts`, `cloudflare-worker/buzz-ai.mjs`):
  - Frozen products (`category === "frozen"`) now show as **Low stock** when stock is `<= 50` (and `> 0`) on the Stock page, Analytics inventory health, Buzz AI store context, daily morning reminders, and real-time stock transition alerts, while non-frozen products (`fresh`, `cold drinks`) retain their standard low-stock threshold.
- **Same-Day Batch Merging & Latest-Batch Manual Stock Edit Reconciliation** (`batchUtils.ts`, `ProductsContext.tsx`, `AddProductModal.tsx`, `BatchDetailsSheet.tsx`, `Products.tsx`):
  - Adding a second batch on the same calendar day (`today`) now merges directly into the existing batch for that day (`remainingQty += qty`, `initialQty += qty`) so today always displays as a single combined batch instead of two separate batches.
  - Editing stock higher or lower from the products list now always adds to or deducts from the **latest batch** (added today or most recently added; or the single batch if only 1 batch exists) and adjusts `initialQty` alongside `remainingQty` on manual reductions so reducing stock (e.g., 164 -> 160) shows `160 added` instead of a false `4 sold`.
- **Batch Details Sheet & Near-Expiry UI Polish** (`BatchDetailsSheet.tsx`, `Products.tsx`, `batchUtils.ts`):
  - Added the solid bottom extension skirt (`h-[100dvh]`) to `BatchDetailsSheet.tsx` so dragging the batch sheet upward keeps the bottom seamlessly solid like the **Update Inventory** sheet.
  - Preserved the normal blue theme on the **See batches** button, **Stock Distribution** bar/legend dot, **Batch 1** badge, card border, and stock progress bar for near-expiry products — keeping only the near-expiry shelf-life pill (`3d shelf life`) and days-left countdown in yellow on a single non-wrapping row.
- **Formatted & Scrollable "What's New" Release Notes in Update Modal** (`App.tsx`, `versionCheck.ts`):
  - Replaced the 3-line truncated plain-text `<p>` in the **New Update Available** modal with `parseReleaseNotes` + `renderInlineTokens` inside a scrollable container so Markdown headings, bullets, and bold text render cleanly without raw `### **` syntax.
- **Installed Custom Engineering & Design Skills** (`/.skills/gravitas` & `/.skills/unslop`):
  - Installed and enforced `udaysharmadev/Gravitas` (`gravitas` + `gravitas-typescript`) and `heydamir/unslop` (`unslop` 9-pass UI polish system).
```

