# Antigravity Continuation Handoff (`Buzz v1.4.7`)

> **⚠️ IMPORTANT HANDOVER & REPO ISOLATION NOTICE (FOR GOOGLE AI STUDIO & ANTIGRAVITY)**
> * **Experimental Build Stayed Local Only (Do NOT Upload / Push to `main`)**: An isolated experimental build (**Buzz Exp**, `com.smartrooti.billing.exp`, local branch `exp/security`, `buzz-exp` Firebase project, `buzz-ai-exp` Worker) stays local-only on the owner's phone. Never push experimental files or upload experimental APKs to GitHub Releases. Whenever updating GitHub, push **only production-ready `main` files meant to be shared**.

> **CURRENT STATE (2026-12-19, `v1.4.7` Synced):**
> * Production Cloudflare Worker `buzz-ai` (`https://buzz-ai.dassusuman2009.workers.dev`) is deployed on `v1.4.7` (`gemini-3.5-flash-lite` + `gemini-3.8-flash-lite-tts` `"Kore"`) with intent-scoped read-only fast paths (`resolveWorkerPromptIntent`), `isTruncatedWorkerReply` `STOP`-aware cutoff checks, mid-stream read watchdogs, and `replaceChunk` recovery.
> * Client optimizations & fixes complete: startup route/AI/`recharts` code-splitting (`src/lib/gemini/edgeConfig.ts`, `src/App.tsx`, `src/pages/Admin.tsx`, `src/components/ai/BuzzChartCanvas.tsx` cutting startup JS by ~54%), `React.memo` + `requestAnimationFrame` streaming chunk batching (`AiMarkdownContent.tsx`, `BuzzA2uiMessageSurface.tsx`, `AdminAIAssistant.tsx`), Worker-aware client hedge deduplication (`resolveClientStreamHedgeStrategy`), fail-closed A2UI stock-picker Staff RBAC guard (`src/lib/a2uiProtocol.ts`), `server.ts` `/api/gemini/chat-stream` `contextIntent` fix, and restored `v1.4.5` `Send Notification` UI (`src/pages/Admin.tsx`).
> * All `119` unit tests (`npx tsx --test --test-force-exit src/lib/*.test.ts`), `tsc --noEmit`, `vite build`, and `Buzz-v1.4.7.apk` build/ADB install passed cleanly.

Copy and paste the entire prompt inside the block below directly to Antigravity with the current workspace:

---

```text
You are maintaining Buzz POS v1.4.7 (Cloudflare 24/7 Edge Server + React/Capacitor WebView App + Android APK).
All v1.4.7 Worker optimizations, startup code-splitting (~54% main bundle reduction), streaming chunk batching, client/Worker hedge deduplication, A2UI RBAC/picker safeguards, and v1.4.5 Send Notification UI parity are implemented and verified (`tsc --noEmit`, 119/119 unit tests, and `vite build`). Keep production work cleanly scoped on `main` (`buzz-8521` / `tidy-byte-g5xj8` / `https://buzz-ai.dassusuman2009.workers.dev`) and never push experimental `Buzz Exp` configs or APKs to GitHub.

=====================================================================
REFERENCE CHECKLIST — KEEP EXISTING v1.4.7 ARCHITECTURE
=====================================================================

=====================================================================
STEP 1 — VERIFY CLOUDFLARE WORKERS (`buzz-ai` / `buzz-ai-exp` v1.4.7)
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

2. Verify what changed in `cloudflare-worker/buzz-ai.mjs` for `v1.4.6`:
   - **Adaptive A2UI v0.9 Policy & Full-Month (30-Day) Analytics (`v1.4.6`)**:
     - `buildStoreSystemPrompt()` injects full `FINANCIAL ANALYTICS`, `30-DAY DAILY PROFIT & SALES SERIES`, `HISTORICAL BILL SEARCH MATCHES`, `UDHAR / CREDIT RECORD MATCHES`, and `ACTIVITY & STOCK MODIFICATION AUDIT MATCHES` for verified Admins (strictly stripped for staff).
     - Enforces the 4-tier Adaptive A2UI policy: interactive action dialogs (`update_stock`, `update_price`, `add_product`, `add_expense`) when mutation fields are missing so admins don't type manually; full 30-day Recharts `Chart` + 2×2 `KpiCard` Grid + `Modal` daily table for monthly profit/sales requests; autonomous AI choice (plain text OR compact `MetricRow` detail Card) for lookup queries like `"Who made the last udhaar?"`; plain text only for simple greetings/Q&A.
     - `isCompactA2uiCardWorker` + `extractA2uiFromTextWorker` cleanly extract both standard A2UI v0.9 JSONL and compact cards into `data: {"a2ui": [...]}` SSE frames and `a2uiMessages` on `{ done: true }` while stripping raw JSON from prose.
     - `buildStoreSystemPrompt(storeContext, prompt)` explicitly includes:
       `App Version: v1.4.7 | Creator & Developer: Susuman Das, email: dassusuman2009@gmail.com`.
     - `/api/health` returns `"version": "1.4.7"`.
     - `buildGeminiChatPayload` uses `maxOutputTokens: 4096` and `thinkingConfig: { thinkingLevel: "MINIMAL" }` (while strictly keeping `CLOUDFLARE_GEMINI_MODEL = "gemini-3.5-flash-lite"` and `CLOUDFLARE_TTS_MODEL = "gemini-3.8-flash-lite-tts"`).
   - **Video Attachment & Media Processing (`v1.4.5`)**:
     - `extractImageInlineParts()` supports video inline parts, chronological keyframe snapshots, poster URL preview recovery, and size guards, while pairing text labels with inline media parts.
   - **Partial Payment & Udhar Split Ledger + Udhar Category Alignment**:
     - `handleStoreSync()` preserves `udharPaidAmount` and `udharAmount` on synced bills in `STORE_BILLS_KV_KEY`.
     - `runNightlyBackupAndDigest()` includes the paid cash portion (`udharPaidAmount`) of partial-Udhar bills in daily revenue while excluding only the unpaid `udharAmount`.
     - `normalizeActionWorker()` maps `"udhar"` and `"udhaar"` to `"borrow"` for `ADD_EXPENSE` actions, and `buildStoreSystemPrompt` labels `borrow` as `"Udhar"`.
   - **Buzz AI ~0.8s Latency, Google 503 Tail-Latency Hedging & Multilingual Mid-Response Cutoff Recovery**:
     - `handleChatStream` and `runGeminiGenerateContent` use **adaptive tail-latency hedging** (`0` extra quota used when Attempt #1 responds quickly).
     - `isTruncatedWorkerReply` + `extractGeminiCandidateParts` (`finishReason: "STOP"` verification) in `cloudflare-worker/buzz-ai.mjs` and `isTruncatedOrIncompleteAiReply` in `src/lib/adminAccountUtils.ts` / `src/lib/geminiApi.ts` / `server.ts` catch mid-sentence cutoffs in English, Bengali, and Hindi (such as dangling currency symbols like `"ভুলে ₹"`, unclosed bold/code spans, dangling connectors, or mid-stream network read drops) and automatically recover the full response with **0ms latency added** to normal responses.
     - `GET /api/health` pre-warms the Worker isolate's outbound HTTP/2 TLS socket to `generativelanguage.googleapis.com` via `ctx.waitUntil(...)` at 0 token cost.
     - **Short General Questions & Client Fallback Timing (`v1.4.7`)**: Preserve standalone greetings/questions verbatim, skip store snapshots and chat history, and use a concise 256-token Worker/server prompt; in `src/lib/geminiApi.ts`, keep the text SSE quiet-stream window at 14s and start the direct Worker JSON fallback after 1.5s for text (4.5s when media is attached). Do not call Gemini directly from the client.
     - **A2UI Stock Form Safety (`v1.4.7`)**: A stock form submission sends its chosen product/quantity back to Buzz AI as a follow-up. The AI must return a separate native POS confirmation action; the form callback itself never writes stock.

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
     - `POST /api/gemini/transcribe` (strict English, Bengali `বাংলা`, and Hindi `हिन्दी` ONLY)
     - `POST /api/gemini/analyze-media`
   - `CLOUDFLARE_TTS_MODEL = "gemini-3.8-flash-lite-tts"` is used EXCLUSIVELY for `POST /api/gemini/tts` (natural 24kHz `"Kore"` neural voice for the Listen button on both Web and Android APK).

5. Both Workers are already deployed. Redeploy only the Worker whose source you changed after validating its bindings and keeping its existing project identity:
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
      - `"version": "1.4.7"`
      - `"model": "gemini-3.5-flash-lite"`
      - `"models": { "chat": "gemini-3.5-flash-lite", "vision": "gemini-3.5-flash-lite", "asr": "gemini-3.5-flash-lite", "tts": "gemini-3.8-flash-lite-tts" }`
      - `"geminiConfigured": true`
      - `"durableObjectHubEnabled": true`
      - `"notificationMode": "durable-object-realtime-push"`

   b) Creator & Version AI Stream check:
      ```bash
      curl -s -N -X POST https://buzz-ai.dassusuman2009.workers.dev/api/gemini/chat-stream \
        -H "Content-Type: text/plain;charset=UTF-8" \
        -d '{"prompt":"Who is your creator and what app version is this?","storeContext":{"appVersion":"1.4.7"}}'
      ```
      MUST stream a complete, untruncated response naming **Susuman Das** (`dassusuman2009@gmail.com`) and **v1.4.7** ending with `{"done":true,...}` in ~1 second.

   c) A2UI Interactive UI Stream check:
      ```bash
      curl -s -N -X POST https://buzz-ai.dassusuman2009.workers.dev/api/gemini/chat-stream \
        -H "Content-Type: text/plain;charset=UTF-8" \
        -d '{"prompt":"Which new snack product should I add to my store?","storeContext":{"appVersion":"1.4.7","products":[{"id":"p1","name":"Paratha","price":20,"stock":12,"category":"fresh"}]}}'
      ```
      MUST stream clean prose without raw JSON in `chunk` frames, emit a `data: {"a2ui":[...]}` event (or `a2uiMessages` in `{"done":true,...}`), and finish cleanly with `{"done":true,...}`.

=====================================================================
STEP 2 — IF SOURCE CHANGES, BUILD WEB BUNDLE & SYNC CAPACITOR ANDROID PROJECT
=====================================================================
From the repository root:

1. Install dependencies & run unit tests + production build:
   ```bash
   npm install
   npx tsx --test --test-force-exit src/lib/*.test.ts
   npm run build
   ```
   Confirm `package.json`, `metadata.json`, `index.html`, `android/app/build.gradle`, `server.ts`, `src/lib/geminiApi.ts`, and `cloudflare-worker/buzz-ai.mjs` are all at version `1.4.7` (`versionCode 147`, `versionName "1.4.7"`).

2. Confirm `android/app/google-services.json` is present and untruncated (`project_id: "buzz-8521"`, required for native Android Google Sign-In).

3. Sync updated web assets and native Java files into Android:
   ```bash
   npx cap sync android
   node scripts/patch-capacitor-android.mjs
   ```

=====================================================================
STEP 3 — IF SOURCE CHANGES, BUILD & INSTALL THE AFFECTED APK LOCALLY
=====================================================================
```bash
cd android
./gradlew testDebugUnitTest
./gradlew assembleDebug
```
(Or `./gradlew assembleRelease` if your signing keystore is configured.)

Copy/rename the output APK to `Buzz-v1.4.7.apk` (do NOT name it generic `Buzz.apk`).

=====================================================================
STEP 4 — KEEP THIS HANDOFF LOCAL
=====================================================================
Do not run `git push`, create a GitHub tag/release, or upload either APK. Keep the two APKs as local files and keep all EXP identity/configuration isolated from production.

=====================================================================
WHAT WAS UPDATED IN v1.4.4 (SUMMARY FOR RELEASE NOTES)
=====================================================================
- **Long-Press `Put on Udhar` Partial Payment & Udhar Split System** (`src/pages/Checkout.tsx`, `src/lib/firestore/costBatchUtils.ts`, `src/lib/firestore/billCheckoutOps.ts`, `src/lib/receiptHelpers.ts`, `src/lib/printerManager.ts`, `src/components/BillReceiptModal.tsx`):
  - **Quick Tap vs. Long-Press (`480ms`)**: Quick-tapping `Put on Udhar` opens the standard 100% Udhar modal; holding `Put on Udhar` for `480ms` opens the **Partial Payment & Udhar** modal with Customer Name (required), Phone Number (optional), Udhar Note (optional), and the symmetrical **Partial Payment Split** card (`Paid Now` & `On Udhar` inputs with live progress bar and strict clamping to `[0, billTotal]`).
  - **Symmetrical Pinned Footer & Keyboard-Safe Flex Layout**: Uses a 3-part flex column layout (`flex flex-col max-h-[calc(100dvh-1.25rem)] overflow-hidden`) with a fixed header, scrollable form body, and pinned `grid grid-cols-2 gap-2.5` footer (`h-11` equal-size `Cancel` and `Save · ₹X Udhar` / `Confirm · ₹X` buttons) so soft-keyboard opening never clips the `Paid Now` / `On Udhar` cards.
  - **Clean `Pending Sync` + `Partial Udhar` Bill Cards (`src/pages/History.tsx`, `src/pages/AllBills.tsx`)**: Keeps `PENDING SYNC` directly beside `#billId`, places `Partial Udhar (₹X Due)` / `On Udhar` on its own line under `#billId`, and removes the truncated `· Paid...` suffix from the timestamp row.
  - **Accurate Accounting Across All Views**: Only the unpaid `udharAmount` is added to `other_costs` under category `"borrow"` (**Udhar**), while the collected `paidAmount` is immediately counted in Today's Flow, Analytics 7d/30d revenue & proportional item profit, Daily Z-Report collected cash, thermal receipts, and WhatsApp/PDF shares.
- **Analytics 30-Day Gross Sales Z-Report Date Anchor & 6 X-Axis Ticks** (`src/pages/Analytics.tsx`, `src/lib/adminAccountUtils.ts`):
  - `resolve30DayChartAnchorDate()` anchors the 30-day gross sales window to Yesterday when 0 bills exist today and Today when `>= 1` bill exists today (matching Z-Report's exact default date sense), and renders all 6 X-axis date ticks (`[1, 6, 11, 17, 22, 29]`) with right-edge alignment (`textAnchor="end"`) on index 29 so the last date never clips off-screen.
- **Zero-Swap Catalog Sorting & Native Android SplashScreen Preload Gate** (`src/lib/ProductsContext.tsx`, `src/pages/Home.tsx`, `src/lib/BillsContext.tsx`, `src/lib/capacitor.ts`, `src/App.tsx`):
  - Unified deterministic catalog sorting (`sortCatalogProducts` + `syncCatalogSalesCountsFromBills`) and holds the native Android Capacitor `SplashScreen` until initial cloud products + bills finish hydrating when online (or loads immediately from local SQLite/Dexie cache when offline), eliminating startup product position swapping between *Paratha* and *Big Matar Shahi Kachori*.
- **Unslopped Data Management Modal** (`src/pages/Admin.tsx`):
  - Removed the `Connected Database` and `Direct Cloud Recovery` sections and redesigned `Data Management` around a clean `Complete snapshot (JSON)` backup & restore card with live catalog/ledger counters.
- **Force Logout All (Includes Triggering Admin)** (`src/pages/Admin.tsx`, `src/lib/AuthContext.tsx`):
  - Tapping **Force Logout All** stamps `forcedLogoutAt` in Firestore (`settings/blocked_users`) and Cloudflare Edge KV (`/api/auth/status`) and immediately logs out **every** signed-in session across all devices, including the admin who triggered it.
- **Other Costs `Borrow` -> `Udhar` Rename, Sticky Date Section Headers & White Border Glitch Fix** (`src/pages/OtherCosts.tsx`, `src/index.css`):
  - Renamed the `Borrow` category tab, form selector, and item badges in Other Costs to **`Udhar`**, added sticky date section headers matching All Bills, and eliminated the transient white border flash when switching filter tabs (`All -> Udhar`).
- **100+ Failure-Scenario Audit & 8 Edge-Case Bug Fixes**:
  1. **Online Partial-Udhar Bill Item Edits (`billCheckoutOps.ts`)**: Fixed `updateBill()` reading `preservedUdharPaidAmount` from Firestore so editing items on an online partial-Udhar bill never resets `udharPaidAmount` to `0`, and automatically removes the linked `other_costs` Udhar record if the edited bill total drops `<= paidAmount`.
  2. **Z-Report Cache Subtraction on Partial-Udhar Delete (`billCheckoutOps.ts`)**: Fixed `removeDeletedBillFromLocalCachesAndZReport()` subtracting only the unpaid `udharAmount` (not full `bill.total`) from cached `udharBillsTotal`.
  3. **Offline Sync Conflict Recovery for Partial Udhar (`offlineBillSyncOps.ts`, `costBatchUtils.ts`)**: Preserved `isUdhar`, `udharPaidAmount`, `udharAmount`, `customerName`, `customerPhone`, `udhaarNote`, and `linkedOtherCostId` across `SyncConflictRecord` retries and Admin force-approvals.
  4. **Buzz AI Expense Category Normalization (`geminiApi.ts`, `AdminAIAssistant.tsx`, `cloudflare-worker/buzz-ai.mjs`)**: Fixed `normalizeClientExpenseCategory("udhar")` mapping to `"borrow"` (`"Udhar"` ledger) instead of `"due"`.
  5. **Store Intelligence 7d/30d Partial-Udhar Revenue & Profit (`Analytics.tsx`)**: Updated `aiInsights` to include the collected cash ratio (`paidAmount / billTotal`) of partial-Udhar bills in 7d/30d revenue, velocity, and product profit.
  6. **History "Today's Flow" Udhar Accounting (`History.tsx`)**: Fixed `todayRevenue` in `History.tsx` so unpaid Udhar is excluded from Today's Flow while partial-Udhar paid amounts are included.
  7. **Cloudflare Nightly Digest Partial-Udhar Revenue (`cloudflare-worker/buzz-ai.mjs`)**: Included `udharPaidAmount` in the 12:00 AM IST shift digest revenue calculation.
  8. **Receipt Modal Partial-Udhar Input Clamping (`BillReceiptModal.tsx`, `OtherCosts.tsx`)**: Clamped `udharPaidInput` when bill totals change and clamped manual Other Costs entry amounts to `MAX_BILL_AMOUNT` (`₹10,000`).
```
