# Antigravity Deployment & APK Build Prompt (`Buzz v1.4.2`)

> **🚀 ACTION REQUIRED BY ANTIGRAVITY (`v1.4.2`)** — Deploy the updated `cloudflare-worker/buzz-ai.mjs` (`v1.4.2`) to Cloudflare Workers (`https://buzz-ai.dassusuman2009.workers.dev`, Account `004b1e645593363772bd49517a72bd63`) so the 24/7 Edge Server runs `maxOutputTokens: 1536` + `thinkingConfig: { thinkingLevel: "MINIMAL" }` (preventing mid-message token truncation), the ~75%-smaller intent-scoped system prompt, and explicit Creator (`Susuman Das, dassusuman2009@gmail.com`) + App Version (`v1.4.2`) awareness, and build/publish `Buzz-v1.4.2.apk` to GitHub Releases (`v1.4.2`).

Copy and paste the entire prompt inside the block below directly to Antigravity after pulling/uploading this source code:

---

```text
You are deploying Buzz POS v1.4.2 (Cloudflare 24/7 Edge Server + Android APK + GitHub Release).
Because AI Studio cannot directly deploy to the remote Cloudflare Worker account, you MUST deploy `cloudflare-worker/buzz-ai.mjs` to Cloudflare AND build/publish `Buzz-v1.4.2.apk`.
Follow EVERY step below in exact order and do NOT skip verification checks.

=====================================================================
STEP 1 — DEPLOY CLOUDFLARE WORKER (`buzz-ai` v1.4.2)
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

2. Verify what changed in `cloudflare-worker/buzz-ai.mjs` for `v1.4.2`:
   - **Buzz AI Mid-Message Cutoff Fix & Sub-Second Streaming Optimization (`v1.4.2`)**:
     - `buildGeminiChatPayload` now uses `maxOutputTokens: 1536` and `thinkingConfig: { thinkingLevel: "MINIMAL" }` so internal thinking tokens never consume the output token budget or cut off sentences mid-word, and trims conversation history to the last 3 turns (`420` chars per turn).
     - `handleChatStream` splits any trailing SSE `buffer` by `\n` before closing so final chunks are never dropped.
     - `buildStoreSystemPrompt(storeContext, prompt)` is ~75% smaller via prompt-intent scoping (`needsCatalog`, `needsBills`, `needsExpenses`, `needsStaff`, `needsActionRules`) and explicitly includes:
       `App Version: v1.4.2 | Creator & Developer: Susuman Das, email: dassusuman2009@gmail.com`.
   - **Frozen Item Low-Stock Threshold (`<= 50` for Frozen items only)** across `classifyStockDrop`, `handleAtomicCheckout`, `pruneRestockedStockEvents`, `runDailyMorningReminders`, and `buildStoreSystemPrompt`.
   - **Per-Account Cross-Device Alert Acknowledgment (`POST /api/events/ack`)** and **Unified Email-Keyed Buzz AI Chat History (`GET /api/chat/history` & `POST /api/chat/history`)**.
   - `/api/health` returns `"version": "1.4.2"`.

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
      - `"version": "1.4.2"`
      - `"model": "gemini-3.5-flash-lite"`
      - `"models": { "chat": "gemini-3.5-flash-lite", "vision": "gemini-3.5-flash-lite", "asr": "gemini-3.5-flash-lite", "tts": "gemini-3.8-flash-lite-tts" }`
      - `"geminiConfigured": true`
      - `"durableObjectHubEnabled": true`
      - `"notificationMode": "durable-object-realtime-push"`

   b) Creator & Version AI Stream check:
      ```bash
      curl -s -N -X POST https://buzz-ai.dassusuman2009.workers.dev/api/gemini/chat-stream \
        -H "Content-Type: application/json" \
        -d '{"prompt":"Who is your creator and what app version is this?","storeContext":{"appVersion":"1.4.2"}}'
      ```
      MUST stream a complete, untruncated response naming **Susuman Das** (`dassusuman2009@gmail.com`) and **v1.4.2** ending with `{"done":true,...}`.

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
   Confirm `package.json`, `metadata.json`, `index.html`, `android/app/build.gradle`, and `cloudflare-worker/buzz-ai.mjs` are all at version `1.4.2` (`versionCode 142`, `versionName "1.4.2"`).

2. Confirm `android/app/google-services.json` is present and untruncated (`project_id: "buzz-8521"`, required for native Android Google Sign-In).

3. Sync updated web assets and native Java files into Android:
   ```bash
   npx cap sync android
   node scripts/patch-capacitor-android.mjs
   ```

=====================================================================
STEP 3 — BUILD & TEST ANDROID APK (`Buzz-v1.4.2.apk`)
=====================================================================
```bash
cd android
./gradlew testDebugUnitTest
./gradlew assembleDebug
```
(Or `./gradlew assembleRelease` if your signing keystore is configured.)

Copy/rename the output APK to `Buzz-v1.4.2.apk` (do NOT name it generic `Buzz.apk`).

=====================================================================
STEP 4 — PUBLISH TO GITHUB & GITHUB RELEASES (`v1.4.2`)
=====================================================================
1. Commit and push all source changes to `main`:
   ```bash
   git status
   git add .
   git commit -m "Buzz v1.4.2: fix Buzz AI mid-message stream cutoff, compact intent-scoped system prompt with creator & version awareness, Z-Report smart default tab, and Last seen formatting"
   git push origin main
   ```

2. Create or update GitHub Release tag `v1.4.2` on `bestboyssd/Buzz` with ONLY the single asset `Buzz-v1.4.2.apk`.

3. Verify the release is visible via Cloudflare edge cache:
   ```bash
   curl -s https://buzz-ai.dassusuman2009.workers.dev/api/releases/latest
   ```

=====================================================================
WHAT WAS UPDATED IN v1.4.2 (SUMMARY FOR RELEASE NOTES)
=====================================================================
- **Buzz AI Mid-Message Stream Cutoff Fix & Sub-Second Live Streaming** (`src/lib/geminiApi.ts`, `server.ts`, `cloudflare-worker/buzz-ai.mjs`):
  - Removed the aggressive 3.0s (`geminiApi.ts`) and 2.2s (`server.ts`) inter-chunk abort timers that were aborting SSE streams mid-sentence and finalizing cut-off words.
  - Raised `maxOutputTokens` to `1536` with `thinkingConfig: { thinkingLevel: "MINIMAL" }` so thinking tokens never exhaust the output token budget mid-sentence.
  - Added automatic `/api/gemini/chat` completion recovery if an SSE connection drops before sending `done: true`.
  - Shrunk Buzz AI system prompts by ~75% via prompt-intent scoping (`scopeStoreContextForPrompt` & `buildStoreSystemPrompt`) and removed the 2.2s/2.4s duplicate request storm, keeping 100% live Gemini responses with zero dummy/canned data.
  - Added explicit Creator & Developer identity (**Susuman Das**, `dassusuman2009@gmail.com`) and App Version (**`v1.4.2`**) to Buzz AI's system prompt.
- **Admin Panel Buzz AI Auto-Redirect Bug Fix** (`src/pages/Admin.tsx`):
  - Fixed a bug where restarting the app and opening the Admin Panel automatically redirected into Buzz AI by always initializing `isAIAssistantOpen` to `false` and clearing `sessionStorage.removeItem("buzz_ai_assistant_open")`.
- **Smart Z-Report Default Date (`Today` vs `Yesterday`)** (`src/pages/Analytics.tsx`, `src/lib/bugFixes.ts`):
  - Opening the Z-Report now automatically opens **Today** if at least 1 bill has been billed today, or **Yesterday** (`offset: 1`) if 0 bills have been billed today.
- **User Accounts Dynamic `Last seen` Formatting** (`src/pages/Admin.tsx`, `src/lib/bugFixes.ts`):
  - Replaced buggy `Synced xx/yy/zzzz` text in User Accounts with dynamic relative timestamps: `Last seen just now`, `Last seen Xm ago`, `Last seen Xh ago`, `Last seen today`, `Last seen yesterday`, and `Last seen DD/MM/YYYY`.
- **Backend Stream `AbortError` & Missing Key Fallback Fix** (`server.ts`):
  - Fixed `DOMException [AbortError]: This operation was aborted` and `No GEMINI_API_KEY configured` console errors by gracefully handling client disconnects and delegating to the 24/7 Cloudflare Edge AI stream when no local key is set.
```


