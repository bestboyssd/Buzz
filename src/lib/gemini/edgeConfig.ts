import { Capacitor } from "@capacitor/core";

// Permanent 24/7 Cloudflare Workers AI edge backend ($0 free tier, zero cold starts, CORS-enabled for native Android APK)
export const CLOUDFLARE_EDGE_AI_URL = "https://buzz-ai.dassusuman2009.workers.dev";

// AI Studio dev preview URLs (ais-dev-*.run.app) require an interactive Google browser cookie
// and return a 200 HTML "Cookie check" page to native Capacitor Android WebView fetch() calls.
export function isCookieGatedAiStudioUrl(url: string): boolean {
  return /^https?:\/\/ais-dev-[^/]+\.run\.app/i.test(String(url || "").trim());
}

// Determines the best API URL depending on web vs native Android Capacitor.
// Uses the 24/7 Cloudflare Edge AI endpoint directly on both Web and Native Android
// (unless a custom server URL is configured) to avoid an extra proxy hop and cold handshake on the first message.
export function getApiBaseUrl(): string {
  const customHost =
    typeof localStorage !== "undefined" ? localStorage.getItem("buzz_api_server_url") : null;
  if (
    customHost &&
    customHost.startsWith("http") &&
    (!Capacitor.isNativePlatform() || !isCookieGatedAiStudioUrl(customHost))
  ) {
    return customHost.replace(/\/$/, "");
  }
  return CLOUDFLARE_EDGE_AI_URL;
}

/**
 * Normalizes any product category into one of the 3 valid store categories:
 * "fresh" | "frozen" | "cold drinks" (never "General").
 */
export function normalizeProductCategory(
  rawCategory?: string,
  productName?: string
): "fresh" | "frozen" | "cold drinks" {
  const cat = String(rawCategory || "").toLowerCase().trim();
  if (
    cat === "cold drinks" ||
    cat === "cold drink" ||
    cat === "colddrinks" ||
    cat === "drinks" ||
    cat === "beverage" ||
    cat === "beverages"
  ) {
    return "cold drinks";
  }
  if (cat === "frozen") {
    return "frozen";
  }
  if (cat === "fresh") {
    return "fresh";
  }

  const combined = `${cat} ${String(productName || "").toLowerCase()}`;
  if (
    /\b(pepsi|coke|coca\s*cola|cola|sprite|fanta|thums\s*up|thumbs\s*up|limca|mirinda|7\s*up|seven\s*up|mountain\s*dew|dew|maaza|slice|frooti|appy|fizz|sting|red\s*bull|monster|gatorade|bisleri|kinley|aquafina|water|soda|juice|cold\s*drink|soft\s*drink|drink|drinks|beverage|lassi|chaas|buttermilk|milkshake|shake|kool|can|nimbooz|paper\s*boat|tropicana)\b/i.test(
      combined
    )
  ) {
    return "cold drinks";
  }
  if (
    /\b(frozen|ice\s*cream|icecream|popsicle|chocobar|choco\s*bar|cornetto|magnum|kulfi|cassata|sundae|kwality|vadilal|havmor|mccain|french\s*fries|fries|nuggets|smiley|frozen\s*peas|green\s*peas|sweet\s*corn|momos|sausage|salami)\b/i.test(
      combined
    )
  ) {
    return "frozen";
  }
  return "fresh";
}
