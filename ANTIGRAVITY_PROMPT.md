# Antigravity Deployment & APK Build Prompt (`Buzz v1.3.8`)

> **✅ STATUS: COMPLETED & VERIFIED (`2026-11-29`)** — Cloudflare `buzz-ai` v1.3.8 (with `GEMINI_API_KEY`, `BuzzNotificationHub` Durable Object, `BUZZ_EVENTS_KV`, and both crons) is deployed and verified live (`/api/health`, `/api/events/stats`, `/api/events/ws`, `/api/events/run-daily-reminders`, `/api/gemini/chat`, `/api/gemini/tts`, `/api/releases/latest`), and `Buzz-v1.3.8.apk` is published on GitHub Releases (`v1.3.8`).

Copy and paste the entire prompt inside the block below directly to Antigravity after pulling/uploading this source code:

---

```text
You are deploying Buzz POS v1.3.8 (Cloudflare 24/7 Edge Server + Android APK + GitHub Release).
Follow EVERY step below in exact order and do NOT skip verification checks.

=====================================================================
STEP 1 — DEPLOY CLOUDFLARE WORKER (`buzz-ai`)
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
     - `"30 3 * * *"` (9:00 AM IST: morning Out-of-Stock / Low-Stock & Missing Buy-Cost reminders)

2. Verify the Worker secret `GEMINI_API_KEY` is set:
   ```bash
   cd cloudflare-worker
   npx wrangler secret list
   ```
   If `GEMINI_API_KEY` is missing, set it with `npx wrangler secret put GEMINI_API_KEY`.

3. DO NOT change the AI model policy in `cloudflare-worker/buzz-ai.mjs`:
   - `CLOUDFLARE_GEMINI_MODEL = "gemini-3.5-flash-lite"` MUST remain the ONLY model used for:
     - `POST /api/gemini/chat`
     - `POST /api/gemini/chat-stream`
     - `POST /api/gemini/transcribe` (strict English, Bengali `বাংলা`, and Hindi `हिन्दी` ONLY — anti-Punjabi script guard + `temperature: 0` + store product `vocabHints`)
     - `POST /api/gemini/analyze-media`
   - `CLOUDFLARE_TTS_MODEL = "gemini-3.8-flash-lite-tts"` is used EXCLUSIVELY for `POST /api/gemini/tts` (natural 24kHz `"Kore"` neural voice for the Listen button on both Web and Android APK).
   - Do NOT switch chat/stream/transcribe to Llama, Gemma, Mistral, Whisper, or any other model.
   - Do NOT alter chat `thinkingConfig` unless the user explicitly asks you to.

4. Deploy the Worker:
   ```bash
   cd cloudflare-worker
   npx wrangler deploy
   ```

5. Run ALL Cloudflare post-deploy verification checks (ALL MUST PASS):
   a) Health check:
      ```bash
      curl -s https://buzz-ai.dassusuman2009.workers.dev/api/health
      ```
      MUST return:
      - `"version": "1.3.8"`
      - `"model": "gemini-3.5-flash-lite"`
      - `"models": { "chat": "gemini-3.5-flash-lite", "vision": "gemini-3.5-flash-lite", "asr": "gemini-3.5-flash-lite", "tts": "gemini-3.8-flash-lite-tts" }`
      - `"geminiConfigured": true`
      - `"durableObjectHubEnabled": true`
      - `"notificationMode": "durable-object-realtime-push"`

   b) Server-side Notification Hub check (Durable Object, single-delivery, zero duplicates):
      ```bash
      curl -s https://buzz-ai.dassusuman2009.workers.dev/api/events/stats
      ```
      MUST return `"ok": true, "hub": "durable-object"`.

   c) Natural Neural TTS check (fixes robotic "Listen" voice on Android & Web):
      ```bash
      curl -s -X POST https://buzz-ai.dassusuman2009.workers.dev/api/gemini/tts \
        -H "Content-Type: application/json" \
        -d '{"text":"Hello, today total sales is 500 rupees."}' | head -c 160
      ```
      MUST return HTTP 200 JSON containing `"audioBase64":"UklGR...` (valid RIFF WAV) and `"mimeType":"audio/wav"`.

   d) Daily reminders endpoint check:
      ```bash
      curl -s -X POST https://buzz-ai.dassusuman2009.workers.dev/api/events/run-daily-reminders
      ```
      MUST return `{"ok":true,"summary":...}`.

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
   Confirm `package.json`, `metadata.json`, `index.html`, and `android/app/build.gradle` are all at version `1.3.8` (`versionCode 138`, `versionName "1.3.8"`).

2. Sync updated web assets and native Java files into Android:
   ```bash
   npx cap sync android
   ```
   (Ensure `scripts/patch-capacitor-android.mjs` runs if present so Gboard word suggestions & voice typing stay enabled.)

3. Verify the updated native Android files are present:
   - `android/app/src/main/java/com/smartrooti/billing/MainActivity.java` (high-quality offline TTS voice fallback + unified server notification cursor + SmartRooti 80mm thermal print bridge)
   - `android/app/src/main/java/com/smartrooti/billing/BuzzNotificationWorker.java` (Cloudflare-only server-side pull, zero duplicate Firestore polling)
   - `android/app/src/main/java/com/smartrooti/billing/BuzzRealtimeSyncService.java` (instant reconnect catch-up)

=====================================================================
STEP 3 — BUILD & TEST ANDROID APK (`Buzz-v1.3.8.apk`)
=====================================================================
```bash
cd android
./gradlew testDebugUnitTest
./gradlew assembleDebug
```
(Or `./gradlew assembleRelease` if your signing keystore is configured.)

Copy/rename the output APK to `Buzz-v1.3.8.apk` (do NOT name it generic `Buzz.apk`).

=====================================================================
STEP 4 — PUBLISH TO GITHUB & GITHUB RELEASES (`v1.3.8`)
=====================================================================
1. Commit and push all source changes to `main` (if not already pushed):
   ```bash
   git status
   git add .
   git commit -m "Buzz v1.3.8: Udhar print fix, Buzz AI ADD_PRODUCT & JSON strip, auto center-crop images, improved ASR & Gemini Neural TTS, server-side notification hub"
   git push origin main
   ```

2. Create or update GitHub Release tag `v1.3.8` on `bestboyssd/Buzz` with ONLY the single asset `Buzz-v1.3.8.apk` (remove any stale `Buzz-v1.3.8.apk` first if replacing an existing v1.3.8 release).

3. Verify the release is visible via Cloudflare edge cache:
   ```bash
   curl -s https://buzz-ai.dassusuman2009.workers.dev/api/releases/latest
   ```

=====================================================================
WHAT WAS FIXED IN THIS BUILD (SUMMARY FOR RELEASE NOTES)
=====================================================================
- Paid <-> Put on Udhar <-> Settled printing fixed everywhere (thermal HTML, Android Print Bridge, Bluetooth ESC/POS, SQLite `isUdhar`/customer columns, live bill lookup in History & All Bills).
- Buzz AI never leaks raw JSON code into chat bubbles, reliably attaches Confirm cards for ADD_PRODUCT (even when model emits `quantity`/`qty` or `₹` strings), and never falsely claims a product was already added before tapping Confirm.
- Adding a product image skips the manual crop/adjust popup and automatically center-crops square (showing 100% of square images and the exact center of landscape/portrait photos).
- Voice transcription upgraded with 16kHz/64kbps audio capture, store product vocabulary hints, `temperature: 0`, and dedicated `gemini-3.5-transcribe` on Node server + `gemini-3.5-flash-lite` on Cloudflare (strict English/Bengali/Hindi only, never Punjabi).
- "Listen" voice upgraded to natural 24kHz Gemini Neural TTS (`gemini-3.8-flash-lite-tts`, voice `"Kore"`) on BOTH Web and Android APK via Cloudflare `/api/gemini/tts`, plus neural Android offline fallback voice selection.
- 100% server-side real-time notifications via Cloudflare Durable Object (`BuzzNotificationHub`) with WebSocket push + canonical dedupe (zero duplicate notifications).
```
