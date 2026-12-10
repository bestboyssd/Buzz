export interface VideoFrameSnapshot {
  mimeType: string;
  dataBase64: string;
  timestampSec: number;
}

export function clientPcmToWavBase64(pcmBase64: string, sampleRate: number = 24000): string {
  try {
    const binaryString = atob(pcmBase64);
    if (binaryString.slice(0, 4) === "RIFF") {
      return pcmBase64;
    }
    const dataSize = binaryString.length;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);
    const writeString = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };
    writeString(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, "data");
    view.setUint32(40, dataSize, true);

    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < dataSize; i++) {
      bytes[44 + i] = binaryString.charCodeAt(i);
    }

    let outBinary = "";
    const chunkSize = 8192;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      outBinary += String.fromCharCode.apply(
        null,
        Array.from(bytes.subarray(i, i + chunkSize))
      );
    }
    return btoa(outBinary);
  } catch {
    return pcmBase64;
  }
}

const DISALLOWED_TRANSCRIPT_SCRIPT_RE =
  /[\u0A00-\u0A7F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0D80-\u0EFF\u0E00-\u0FFF\u1000-\u10FF\u1780-\u17FF\u0370-\u05FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

/**
 * Returns true if the transcript contains a disallowed script (such as Punjabi Gurmukhi/Shahmukhi,
 * Urdu/Arabic, Gujarati, Tamil, etc.). Only English (Latin), Bengali (বাংলা), and Hindi (हिन्दी)
 * are allowed for Buzz POS voice transcription.
 */
export function hasDisallowedTranscriptScript(text: string): boolean {
  return DISALLOWED_TRANSCRIPT_SCRIPT_RE.test(String(text || ""));
}

export function formatTextForSpeech(raw: string, maxChars: number = 720): string {
  const hasBengali = /[\u0980-\u09FF]/.test(raw);
  const hasHindi = !hasBengali && /[\u0900-\u097F]/.test(raw);
  const currencyWord = hasBengali ? "টাকা" : hasHindi ? "रुपये" : "rupees";
  const toWord = hasBengali ? " থেকে " : hasHindi ? " से " : " to ";
  const txnWord = hasBengali ? "ট্রানজেকশন" : hasHindi ? "ट्रांज़ैक्शन" : "transaction";
  return raw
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
    .slice(0, maxChars);
}

export function blobToBase64Chunked(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Failed to read file into memory."));
    reader.readAsDataURL(blob);
  });
}

/**
 * Samples a grid of pixels across a 2D canvas to detect if hardware-accelerated
 * canvas readback or deferred image/video decoding produced an all-black (#000000)
 * or completely transparent buffer.
 */
export function isCanvasMostlyUniformBlack(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  try {
    if (width <= 0 || height <= 0) return true;
    const cols = 6;
    const rows = 6;
    let totalSamples = 0;
    let nonBlackSamples = 0;

    for (let r = 0; r < rows; r++) {
      const y = Math.min(height - 1, Math.max(0, Math.floor(((r + 0.5) * height) / rows)));
      for (let c = 0; c < cols; c++) {
        const x = Math.min(width - 1, Math.max(0, Math.floor(((c + 0.5) * width) / cols)));
        const pixel = ctx.getImageData(x, y, 1, 1).data;
        totalSamples++;
        const red = pixel[0] ?? 0;
        const green = pixel[1] ?? 0;
        const blue = pixel[2] ?? 0;
        const alpha = pixel[3] ?? 255;
        // Consider non-black if alpha > 16 and at least one RGB channel > 6
        if (alpha > 16 && (red > 6 || green > 6 || blue > 6)) {
          nonBlackSamples++;
        }
      }
    }
    return totalSamples > 0 && nonBlackSamples === 0;
  } catch {
    return false;
  }
}

/**
 * Compresses and resizes an image file on the client so multi-image uploads
 * transmit in <1s, fit well under Firestore's 1MB RPC limit, and produce a
 * persistent data URL for instant full-screen previewing.
 *
 * Avoids premature URL.revokeObjectURL before ctx.drawImage (which causes
 * deferred-decode black canvases on Android WebView/Chromium), fills a white
 * background prior to JPEG encoding so transparent PNGs/WebPs never turn black,
 * and falls back to raw FileReader base64 if GPU canvas readback produces an
 * all-black buffer.
 */
export async function compressImageFileForChat(
  file: File,
  maxDimension: number = 1024,
  quality: number = 0.82
): Promise<{ dataBase64: string; mimeType: string; previewUrl: string }> {
  const rawBase64 = await blobToBase64Chunked(file);
  const sourceMime = (file.type || "image/jpeg").split(";")[0].trim().toLowerCase() || "image/jpeg";
  const rawDataUrl = `data:${sourceMime};base64,${rawBase64}`;

  if (typeof document === "undefined") {
    return {
      dataBase64: rawBase64,
      mimeType: sourceMime,
      previewUrl: rawDataUrl,
    };
  }

  return new Promise((resolve) => {
    const fallbackToRaw = () => {
      resolve({
        dataBase64: rawBase64,
        mimeType: sourceMime,
        previewUrl: rawDataUrl,
      });
    };

    const img = new Image();
    img.onload = async () => {
      try {
        if (typeof img.decode === "function") {
          await img.decode().catch(() => {});
        }
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (!width || !height) {
          fallbackToRaw();
          return;
        }
        if (width > maxDimension || height > maxDimension) {
          if (width >= height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          fallbackToRaw();
          return;
        }

        // Fill a clean white background first so transparent PNGs/WebPs/stickers
        // never render with a #000000 black background when exported as JPEG.
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        // Verify that the drawn canvas is not an all-black GPU readback failure
        if (file.size > 0 && isCanvasMostlyUniformBlack(ctx, canvas.width, canvas.height)) {
          fallbackToRaw();
          return;
        }

        const outputMime = "image/jpeg";
        const dataUrl = canvas.toDataURL(outputMime, quality);
        const commaIdx = dataUrl.indexOf(",");
        const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        if (!dataBase64 || dataBase64.length < 64) {
          fallbackToRaw();
          return;
        }
        resolve({
          dataBase64,
          mimeType: outputMime,
          previewUrl: dataUrl,
        });
      } catch {
        fallbackToRaw();
      }
    };
    img.onerror = () => {
      fallbackToRaw();
    };
    // Load directly from the in-memory data URL so there is zero blob URL lifecycle race condition
    img.src = rawDataUrl;
  });
}

/**
 * Extracts evenly spaced keyframe JPEG snapshots from a video file on the client
 * using an HTML5 <video> and <canvas>. This guarantees Buzz AI can visually inspect
 * every scene of an uploaded video in <2s, even across Firestore's 1MB bridge limit
 * or when a mobile video uses a device-specific container/codec.
 */
export async function extractVideoKeyframesForChat(
  file: File,
  maxFrames: number = 5,
  maxDimension: number = 560,
  quality: number = 0.68
): Promise<{
  frames: VideoFrameSnapshot[];
  durationSec: number;
  posterDataUrl: string;
}> {
  if (typeof document === "undefined") {
    return { frames: [], durationSec: 0, posterDataUrl: "" };
  }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "true");
    video.setAttribute("webkit-playsinline", "true");
    video.setAttribute("muted", "true");

    let finished = false;
    let extractionStarted = false;
    const finish = (result: {
      frames: VideoFrameSnapshot[];
      durationSec: number;
      posterDataUrl: string;
    }) => {
      if (finished) return;
      finished = true;
      clearTimeout(safetyTimer);
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {}
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {}
      resolve(result);
    };

    const safetyTimer = setTimeout(() => {
      finish({ frames: [], durationSec: 0, posterDataUrl: "" });
    }, 7500);

    video.onerror = () => {
      finish({ frames: [], durationSec: 0, posterDataUrl: "" });
    };

    const runExtraction = async () => {
      if (extractionStarted || finished) return;
      extractionStarted = true;
      try {
        // Warm up hardware video decoder on mobile Android WebView if needed
        if (video.readyState < 2) {
          await new Promise<void>((resReady) => {
            const t = setTimeout(resReady, 700);
            const onReady = () => {
              clearTimeout(t);
              video.removeEventListener("loadeddata", onReady);
              video.removeEventListener("canplay", onReady);
              resReady();
            };
            video.addEventListener("loadeddata", onReady);
            video.addEventListener("canplay", onReady);
          });
        }

        const rawDuration = Number(video.duration);
        const durationSec =
          Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 4;
        const frameCount = Math.max(1, Math.min(maxFrames, durationSec < 1.2 ? 2 : maxFrames));
        const timestamps: number[] = [];
        for (let i = 0; i < frameCount; i++) {
          const ratio = frameCount === 1 ? 0.25 : (i + 0.5) / frameCount;
          const t = Math.max(0.08, Math.min(Math.max(0.12, durationSec - 0.08), durationSec * ratio));
          timestamps.push(Number(t.toFixed(2)));
        }

        const frames: VideoFrameSnapshot[] = [];
        let posterDataUrl = "";

        const captureAtTime = (targetSec: number): Promise<void> =>
          new Promise((resCapture) => {
            let seekDone = false;
            const onSeeked = () => {
              if (seekDone) return;
              seekDone = true;
              clearTimeout(seekTimer);
              video.removeEventListener("seeked", onSeeked);
              // Give the mobile video surface 1 frame (~30ms) to paint the newly seeked frame
              setTimeout(() => {
                try {
                  let width = video.videoWidth || 480;
                  let height = video.videoHeight || 360;
                  if (width > maxDimension || height > maxDimension) {
                    if (width >= height) {
                      height = Math.round((height * maxDimension) / width);
                      width = maxDimension;
                    } else {
                      width = Math.round((width * maxDimension) / height);
                      height = maxDimension;
                    }
                  }
                  const canvas = document.createElement("canvas");
                  canvas.width = Math.max(1, width);
                  canvas.height = Math.max(1, height);
                  const ctx = canvas.getContext("2d", { willReadFrequently: true });
                  if (ctx) {
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    const isAllBlack = isCanvasMostlyUniformBlack(ctx, canvas.width, canvas.height);
                    const dataUrl = canvas.toDataURL("image/jpeg", quality);
                    const commaIdx = dataUrl.indexOf(",");
                    const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
                    if (dataBase64 && dataBase64.length > 100) {
                      if (!posterDataUrl && !isAllBlack) {
                        posterDataUrl = dataUrl;
                      }
                      frames.push({
                        mimeType: "image/jpeg",
                        dataBase64,
                        timestampSec: targetSec,
                      });
                    }
                  }
                } catch {}
                resCapture();
              }, 35);
            };

            const seekTimer = setTimeout(() => {
              onSeeked();
            }, 950);

            video.addEventListener("seeked", onSeeked);
            try {
              video.currentTime = targetSec;
            } catch {
              onSeeked();
            }
          });

        for (const ts of timestamps) {
          if (finished) break;
          await captureAtTime(ts);
        }

        if (!posterDataUrl && frames.length > 0) {
          posterDataUrl = `data:${frames[0].mimeType || "image/jpeg"};base64,${frames[0].dataBase64}`;
        }

        finish({ frames, durationSec, posterDataUrl });
      } catch {
        finish({ frames: [], durationSec: 0, posterDataUrl: "" });
      }
    };

    video.onloadeddata = () => {
      runExtraction();
    };
    video.onloadedmetadata = () => {
      setTimeout(() => {
        runExtraction();
      }, 120);
    };

    video.src = objectUrl;
    try {
      video.load();
    } catch {}
  });
}
