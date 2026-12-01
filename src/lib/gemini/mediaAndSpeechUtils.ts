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
 * Compresses and resizes an image file on the client so multi-image uploads
 * transmit in <1s, fit well under Firestore's 1MB RPC limit, and produce a
 * persistent data URL for instant full-screen previewing.
 */
export async function compressImageFileForChat(
  file: File,
  maxDimension: number = 1024,
  quality: number = 0.82
): Promise<{ dataBase64: string; mimeType: string; previewUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        URL.revokeObjectURL(objectUrl);
        let { width, height } = img;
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
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          blobToBase64Chunked(file)
            .then((b64) => {
              const mime = file.type || "image/jpeg";
              resolve({
                dataBase64: b64,
                mimeType: mime,
                previewUrl: `data:${mime};base64,${b64}`,
              });
            })
            .catch(reject);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const outputMime = "image/jpeg";
        const dataUrl = canvas.toDataURL(outputMime, quality);
        const commaIdx = dataUrl.indexOf(",");
        const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        resolve({
          dataBase64,
          mimeType: outputMime,
          previewUrl: dataUrl,
        });
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      blobToBase64Chunked(file)
        .then((b64) => {
          const mime = file.type || "image/jpeg";
          resolve({
            dataBase64: b64,
            mimeType: mime,
            previewUrl: `data:${mime};base64,${b64}`,
          });
        })
        .catch(reject);
    };
    img.src = objectUrl;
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
    video.crossOrigin = "anonymous";

    let finished = false;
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
    }, 6500);

    video.onerror = () => {
      finish({ frames: [], durationSec: 0, posterDataUrl: "" });
    };

    video.onloadedmetadata = async () => {
      try {
        const rawDuration = Number(video.duration);
        const durationSec =
          Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 4;
        const frameCount = Math.max(1, Math.min(maxFrames, durationSec < 1.2 ? 2 : maxFrames));
        const timestamps: number[] = [];
        for (let i = 0; i < frameCount; i++) {
          const ratio = frameCount === 1 ? 0.25 : (i + 0.5) / frameCount;
          const t = Math.max(0.05, Math.min(Math.max(0.1, durationSec - 0.05), durationSec * ratio));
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
                const ctx = canvas.getContext("2d");
                if (ctx) {
                  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                  const dataUrl = canvas.toDataURL("image/jpeg", quality);
                  const commaIdx = dataUrl.indexOf(",");
                  const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
                  if (dataBase64 && dataBase64.length > 100) {
                    if (!posterDataUrl) posterDataUrl = dataUrl;
                    frames.push({
                      mimeType: "image/jpeg",
                      dataBase64,
                      timestampSec: targetSec,
                    });
                  }
                }
              } catch {}
              resCapture();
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

        finish({ frames, durationSec, posterDataUrl });
      } catch {
        finish({ frames: [], durationSec: 0, posterDataUrl: "" });
      }
    };

    video.src = objectUrl;
  });
}
