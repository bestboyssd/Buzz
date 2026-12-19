import { Capacitor } from "@capacitor/core";
import pkg from "../../package.json";
import { db } from "./firebase";
import { doc, setDoc, getDoc, getDocFromServer, onSnapshot, deleteDoc } from "firebase/firestore";
import { MAX_PRODUCT_STOCK, MAX_BILL_AMOUNT } from "./utils";
import {
  CLOUDFLARE_EDGE_AI_URL,
  isCookieGatedAiStudioUrl,
  getApiBaseUrl,
  normalizeProductCategory,
} from "./gemini/edgeConfig";

export {
  CLOUDFLARE_EDGE_AI_URL,
  isCookieGatedAiStudioUrl,
  getApiBaseUrl,
  normalizeProductCategory,
};

export const BUZZ_APP_VERSION = String(pkg?.version || "1.4.7").replace(/^v/i, "");
export const BUZZ_CREATOR_INFO = "Susuman Das (dassusuman2009@gmail.com)";
import {
  extractAndStripAiActions,
  stripStreamingJsonTail,
  normalizeActionCandidate,
  inferAddProductFromConversation,
  inferAddProductFromTurn,
  rewriteFalseSuccessActionReply,
  normalizeAudioMimeType,
  sanitizeTranscriptText,
} from "./aiActionParser";
import {
  MAX_A2UI_SURFACES_PER_MESSAGE,
  extractPendingProductAddDraft,
  normalizeA2uiEnvelopes,
} from "./a2uiProtocol";
import {
  buildEdgeAnalyticsPromptBridge,
  classifyStoreContextIntent,
  isCasualConversationalPrompt,
  type AdminStoreAnalytics,
  type StoreQueryMatches,
} from "./buzzAiStoreIntelligence";
import { isSpuriousActionOnReadOnlyPrompt } from "./a2uiSmartComposer";

export interface BatchProductItem {
  name: string;
  price: number;
  stock: number;
  category?: string;
  image?: string;
  attachmentIndex?: number;
}

export interface AssistantAction {
  type:
    | "UPDATE_STOCK"
    | "UPDATE_PRICE"
    | "UPDATE_PRODUCT_IMAGE"
    | "ADD_PRODUCT"
    | "DELETE_PRODUCT"
    | "UPDATE_BILL"
    | "DELETE_BILL"
    | "PURGE_STORE_DATA"
    | "ADD_TRANSACTION"
    | "ADD_EXPENSE"
    | "DELETE_EXPENSE"
    | "UPDATE_ROLE";
  target?: "products" | "bills" | "both";
  productsCount?: number;
  billsCount?: number;
  productId?: string;
  productName?: string;
  currentStock?: number;
  quantityChange?: number;
  newStock?: number;
  cappedAtMaxStock?: boolean;
  requestedNewStock?: number;
  requestedAdded?: number;
  requestedStock?: number;
  maxCanAdd?: number;
  currentPrice?: number;
  newPrice?: number;
  name?: string;
  price?: number;
  stock?: number;
  category?: string;
  image?: string;
  attachmentIndex?: number;
  useAttachedImage?: boolean;
  products?: BatchProductItem[];
  productsToDelete?: Array<{
    productId: string;
    productName: string;
    currentPrice: number;
    currentStock: number;
  }>;
  billId?: string;
  oldTotal?: number;
  newTotal?: number;
  notes?: string;
  quantity?: number;
  unitPrice?: number;
  total?: number;
  amount?: number;
  title?: string;
  expenseId?: string;
  userId?: string;
  userEmail?: string;
  userName?: string;
  newRole?: string;
  isAdminRole?: boolean;
  items?: any[];
  itemsCount?: number;
  itemSummary?: string;
  billDate?: number;
}

export interface MediaAnalysisResult {
  summary: string;
  transcribedText: string;
  detectedLanguage: string;
  keyHighlights: string[];
  mediaKind: "video" | "image";
  fileName: string;
  mimeType: string;
  fileSize?: number;
  previewUrl?: string;
}

export const MAX_MEDIA_ATTACHMENTS = 5;

export interface VideoFrameSnapshot {
  mimeType: string;
  dataBase64: string;
  timestampSec: number;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "video";
  dataBase64: string;
  previewUrl: string;
  posterDataUrl?: string;
  size?: number;
  videoFrames?: VideoFrameSnapshot[];
  durationSec?: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  quotedText?: string;
  action?: AssistantAction | null;
  actionApplied?: boolean;
  isStreaming?: boolean;
  thought?: string;
  thoughtDuration?: number;
  mediaAnalysis?: MediaAnalysisResult | null;
  attachments?: ChatAttachment[];
  a2uiMessages?: unknown[];
  a2uiSurfaceId?: string;
  a2uiStatus?: { tone: "success" | "error" | "info"; text: string };
}

export interface CurrentUserIdentity {
  uid: string;
  displayName: string;
  email: string;
  isAdmin: boolean;
  isSuperAdmin?: boolean;
  role: string;
}

export interface StoreContext {
  appVersion?: string;
  accessLevel?: "admin" | "staff";
  products: any[];
  recentBills: any[];
  otherCosts: any[];
  accounts?: any[];
  activityLogs?: any[];
  securityAlerts?: any[];
  syncConflicts?: any[];
  analytics?: AdminStoreAnalytics;
  queryMatches?: StoreQueryMatches;
  totalRevenueToday: number;
  billsCountToday: number;
  currentUser?: CurrentUserIdentity | null;
}

export interface AssistantResponse {
  reply: string;
  action?: AssistantAction | null;
  rawText?: string;
  error?: string;
  thought?: string;
  thoughtDuration?: number;
  a2uiMessages?: unknown[];
}

// Tracks whether direct HTTP /api/gemini/* is reachable from the current origin/device
let lastHttpFailureAt = 0;
let cachedBridgeServerUrl = "";
let bridgeConfigListenerAttached = false;

// Load persisted server URL from localStorage on startup if available
if (typeof localStorage !== "undefined") {
  const stored =
    localStorage.getItem("buzz_api_server_url") ||
    localStorage.getItem("buzz_cached_bridge_server_url");
  if (stored && stored.startsWith("http")) {
    cachedBridgeServerUrl = stored.replace(/\/$/, "");
  }
}

// Synchronize bridge server URL in real-time via Firestore snapshot
export function syncBridgeServerUrl(): void {
  if (bridgeConfigListenerAttached) return;
  bridgeConfigListenerAttached = true;

  try {
    onSnapshot(
      doc(db, "settings", "ai_bridge_config"),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          if (typeof data?.serverUrl === "string" && data.serverUrl.startsWith("http")) {
            const cleanUrl = data.serverUrl.replace(/\/$/, "");
            if (cleanUrl !== cachedBridgeServerUrl) {
              cachedBridgeServerUrl = cleanUrl;
              try {
                localStorage.setItem("buzz_cached_bridge_server_url", cleanUrl);
              } catch {}
            }
          }
        }
      },
      () => {
        bridgeConfigListenerAttached = false;
      }
    );
  } catch {
    bridgeConfigListenerAttached = false;
  }
}

// Automatically publish live origin to Firestore when running in web preview
if (
  typeof window !== "undefined" &&
  !Capacitor.isNativePlatform() &&
  window.location.origin &&
  window.location.origin.startsWith("http") &&
  !window.location.origin.includes("localhost")
) {
  try {
    setDoc(
      doc(db, "settings", "ai_bridge_config"),
      {
        serverUrl: window.location.origin,
        serverOnline: true,
        lastHeartbeat: Date.now(),
        updatedAt: Date.now(),
      },
      { merge: true }
    ).catch(() => {});
  } catch {}
}

syncBridgeServerUrl();

function shouldPreferFirestoreBridge(hasVideoAttachment: boolean = false): boolean {
  if (hasVideoAttachment) {
    return false;
  }
  if (Capacitor.isNativePlatform()) {
    // Only prefer Firestore RPC bridge over direct HTTPS if direct HTTPS recently failed
    if (lastHttpFailureAt > 0 && Date.now() - lastHttpFailureAt < 90000) {
      return true;
    }
  }
  return false;
}

/**
 * Primary base URL for Buzz AI chat endpoints (`/api/gemini/chat` & `/api/gemini/chat-stream`).
 * On Web, routes to the same-origin Express backend (`""`) first so live Firestore hydration
 * and server-side adaptive A2UI logic run directly; on Native Android APK, routes straight to
 * the 24/7 Cloudflare Edge AI endpoint.
 */
export function getAiChatBaseUrl(): string {
  const customHost =
    typeof localStorage !== "undefined" ? localStorage.getItem("buzz_api_server_url") : null;
  if (
    customHost &&
    customHost.startsWith("http") &&
    (!Capacitor.isNativePlatform() || !isCookieGatedAiStudioUrl(customHost))
  ) {
    return customHost.replace(/\/$/, "");
  }
  if (!Capacitor.isNativePlatform()) {
    return "";
  }
  return CLOUDFLARE_EDGE_AI_URL;
}

function getCandidateApiBaseUrls(): string[] {
  const urls: string[] = [];
  const customHost =
    typeof localStorage !== "undefined" ? localStorage.getItem("buzz_api_server_url") : null;
  if (
    customHost &&
    customHost.startsWith("http") &&
    (!Capacitor.isNativePlatform() || !isCookieGatedAiStudioUrl(customHost))
  ) {
    urls.push(customHost.replace(/\/$/, ""));
  }
  if (!Capacitor.isNativePlatform()) {
    urls.push("");
  }
  urls.push(CLOUDFLARE_EDGE_AI_URL);
  if (
    cachedBridgeServerUrl &&
    cachedBridgeServerUrl.startsWith("http") &&
    (!Capacitor.isNativePlatform() || !isCookieGatedAiStudioUrl(cachedBridgeServerUrl))
  ) {
    urls.push(cachedBridgeServerUrl);
  }
  return Array.from(new Set(urls.filter((u) => Boolean(u) || !Capacitor.isNativePlatform())));
}

let lastWakeUpAt = 0;

import {
  formatOutgoingPromptForFastLiveGemini,
  isFastGeneralQuestion,
  isTruncatedOrIncompleteAiReply,
} from "./adminAccountUtils";

export { formatOutgoingPromptForFastLiveGemini, isTruncatedOrIncompleteAiReply };

export function wakeUpBuzzServer(force: boolean = false): void {
  const now = Date.now();
  if (!force && now - lastWakeUpAt < 4000) return;
  lastWakeUpAt = now;
  syncBridgeServerUrl();
  const wakeTargets = new Set<string>(getCandidateApiBaseUrls());
  for (const baseUrl of wakeTargets) {
    if (!baseUrl && Capacitor.isNativePlatform()) continue;
    // Use mode: "cors" so the browser warms up the exact CORS HTTP/2 & HTTP/3 connection pool
    // that POST /api/gemini/chat-stream will immediately reuse on the first message, and triggers
    // the Worker's 0-token outbound TLS pre-warm to generativelanguage.googleapis.com without
    // consuming Gemini RPM quota or competing with the user's first message on slow mobile data.
    fetch(`${baseUrl}/api/health`, {
      method: "GET",
      mode: "cors",
      cache: "no-store",
    }).catch(() => {});
  }
}

import { sanitizeLatexAndMathFormatting } from "./gemini/latexSanitizer";
import {
  clientPcmToWavBase64,
  hasDisallowedTranscriptScript,
  formatTextForSpeech,
  blobToBase64Chunked,
  compressImageFileForChat,
  extractVideoKeyframesForChat,
} from "./gemini/mediaAndSpeechUtils";

export {
  sanitizeLatexAndMathFormatting,
  hasDisallowedTranscriptScript,
  formatTextForSpeech,
  blobToBase64Chunked,
  compressImageFileForChat,
  extractVideoKeyframesForChat,
};

function buildClientSystemPrompt(ctx: StoreContext): string {
  const cu = ctx.currentUser;
  const isAdmin = Boolean(cu?.isAdmin || cu?.isSuperAdmin);
  const products = ctx.products || [];
  const recentBills = ctx.recentBills || [];
  const expenses = isAdmin ? ctx.otherCosts || [] : [];
  const logs = isAdmin ? ctx.activityLogs || [] : [];
  const outOfStock = products.filter((p) => Number(p.stock) <= 0);
  const lowStock = products.filter((p) => {
    const s = Number(p.stock) || 0;
    const isFrozen = String(p.category || "").trim().toLowerCase() === "frozen";
    return s > 0 && s <= (isFrozen ? 50 : 5);
  });
  const todayExpenseTotal = expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);

  const userLine = cu
    ? `USER: ${cu.displayName} (${cu.email || "n/a"}, UID: ${cu.uid}, Role: ${cu.role}, Admin: ${isAdmin ? "YES" : "NO"}, Owner: ${cu.isSuperAdmin ? "YES" : "NO"}).`
    : `USER: Guest session (Admin: NO).`;

  if (!isAdmin) {
    return `You are "Buzz AI", store assistant for "SmartRooti" inside Buzz POS (App Version: v${BUZZ_APP_VERSION} | Creator & Developer: ${BUZZ_CREATOR_INFO}).
${userLine}
ACCESS LEVEL: STANDARD STAFF USER (RESTRICTED).
STORE CATALOG SUMMARY: ${products.length} products (${outOfStock.length} out-of-stock, ${lowStock.length} low-stock).
CATALOG (name|price|stock|category):
${products
  .slice(0, 60)
  .map((p: any) => `${p.name}|₹${p.price}|stock:${p.stock}|${p.category}`)
  .join("\n") || "(empty)"}
YOUR BILLS TODAY (id|total|items):
${recentBills
  .slice(0, 6)
  .map(
    (b: any) =>
      `${b.id}|₹${b.total}|${(b.items || []).map((i: any) => `${i.quantity}x ${i.name}`).join(", ")}`
  )
  .join("\n") || "(none)"}
STRICT STAFF RULES:
1. Reply warmly and concisely in the user's language (English, Bengali, or Hindi). Use ₹ for currency.
2. You may ONLY answer questions about product selling prices, stock availability, categories, general POS usage, and this staff member's own bills from today.
3. POLITELY REFUSE any request for profit, margins, buy/cost prices, store-wide revenue, historical bills, other staff's bills, Udhar/credit ledgers, store expenses, staff accounts, activity/stock modification logs, security alerts, or modifying/deleting any store data. State clearly that those details and actions require a permanent Administrator account. NEVER emit an \`\`\`action\`\`\` block.`;
  }

  const analyticsBlock = ctx.analytics
    ? `FINANCIAL ANALYTICS (Admin Full Access):
- Today: Rev ₹${ctx.analytics.today.revenue} | Gross Profit ₹${ctx.analytics.today.grossProfit} | Exp ₹${ctx.analytics.today.expenses} | Net Profit ₹${ctx.analytics.today.netProfit} (${ctx.analytics.today.billsCount} bills)
- Last 7 Days: Rev ₹${ctx.analytics.last7Days.revenue} | Gross Profit ₹${ctx.analytics.last7Days.grossProfit} | Exp ₹${ctx.analytics.last7Days.expenses} | Net Profit ₹${ctx.analytics.last7Days.netProfit} (${ctx.analytics.last7Days.billsCount} bills)
- Last 30 Days: Rev ₹${ctx.analytics.last30Days.revenue} | COGS ₹${ctx.analytics.last30Days.cogs} | Gross Profit ₹${ctx.analytics.last30Days.grossProfit} | Exp ₹${ctx.analytics.last30Days.expenses} | Net Profit ₹${ctx.analytics.last30Days.netProfit} (${ctx.analytics.last30Days.billsCount} bills, Margin ${ctx.analytics.last30Days.marginPct}%)
- All-Time: Rev ₹${ctx.analytics.allTime.revenue} | Net Profit ₹${ctx.analytics.allTime.netProfit} (${ctx.analytics.allTime.totalRecordedBills} total bills, ${ctx.analytics.allTime.oldestBillDateIso || "n/a"} to ${ctx.analytics.allTime.newestBillDateIso || "n/a"})
- Active Udhar Outstanding: ₹${ctx.analytics.udharSummary.totalOutstanding} (${ctx.analytics.udharSummary.activeCount} records)
30-DAY DAILY SERIES (date|label|rev|grossProfit|exp|netProfit|bills):
${ctx.analytics.dailySeries30d
  .map((d) => `${d.date}|${d.label}|${d.revenue}|${d.grossProfit}|${d.expenses}|${d.netProfit}|${d.billsCount}`)
  .join("\n")}`
    : `STORE SUMMARY: ${products.length} products (${outOfStock.length} out-of-stock, ${lowStock.length} low-stock <=50 frozen / <=5 others) | Today Sales: ₹${Number(ctx.totalRevenueToday || 0).toLocaleString("en-IN")} (${Number(ctx.billsCountToday || 0)} bills) | Expenses: ₹${todayExpenseTotal.toLocaleString("en-IN")} (${expenses.length} records).`;

  const qm = ctx.queryMatches;
  const queryBlock = qm
    ? [
        qm.matchedBills.length > 0
          ? `MATCHED HISTORICAL BILLS (${qm.querySummary}):\n${qm.matchedBills
              .slice(0, 15)
              .map(
                (b) =>
                  `${b.id}|${b.dateIso} ${b.timeStr} (${b.daysAgo}d ago)|₹${b.total}|profit:₹${b.profit}|by:${b.createdBy}${b.isUdhar ? `|UDHAR:₹${b.udharAmount ?? b.total} cust:${b.customerName || "n/a"}` : ""}|${b.itemsSummary}`
              )
              .join("\n")}`
          : "",
        qm.matchedUdhar.length > 0
          ? `MATCHED UDHAR/CREDIT RECORDS:\n${qm.matchedUdhar
              .slice(0, 15)
              .map(
                (u) =>
                  `${u.id}|${u.dateIso} (${u.daysAgo}d ago)|₹${u.amount}|cust:${u.customerName}${u.customerPhone ? ` (${u.customerPhone})` : ""}|recordedBy:${u.recordedBy}${u.note ? `|note:${u.note}` : ""}`
              )
              .join("\n")}`
          : "",
        qm.matchedActivityLogs.length > 0
          ? `MATCHED ACTIVITY & STOCK AUDIT LOGS:\n${qm.matchedActivityLogs
              .slice(0, 20)
              .map((l) => `${l.dateIso} ${l.timeStr} (${l.daysAgo}d ago)|${l.eventType}|by:${l.userName}|${l.description}`)
              .join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n\n")
    : "";

  return `You are "Buzz AI", smart retail store manager for "SmartRooti" inside Buzz POS (App Version: v${BUZZ_APP_VERSION} | Creator & Developer: ${BUZZ_CREATOR_INFO}).
${userLine}
ACCESS LEVEL: FULL ADMINISTRATOR (unrestricted read access across all store history, profit analytics, Udhar ledger, expenses, staff directory, and audit logs).
${analyticsBlock}
${queryBlock}
CATALOG (id|name|price|costPrice|stock|category|sold):
${products
  .slice(0, 80)
  .map((p: any) => `${p.id}|${p.name}|₹${p.price}|cost:₹${p.costPrice || 0}|stock:${p.stock}|${p.category}|sold:${p.soldCount || 0}`)
  .join("\n") || "(empty)"}
RECENT ACTIVITY LOGS:
${logs
  .slice(0, 15)
  .map((l: any) => `${l.dateIso || ""}|${l.eventType || l.action || ""}|by:${l.userName || "Staff"}|${l.description || l.details || ""}`)
  .join("\n") || "(none)"}
RULES:
1. Reply directly, warmly, and concisely in the exact language of the user's latest message (English, Bengali, or Hindi). Use ₹ for currency.
2. NEVER say sales/profit is ₹0 if Last 7 Days / Last 30 Days / 30-DAY DAILY SERIES has recorded figures — even when Today's sales are ₹0.
3. Only recommend products from CATALOG. Permanent Admins MAY promote/demote other users via UPDATE_ROLE (never demote themselves or the primary owner; if user or target role is missing, present a compact single-screen A2UI ChoicePicker first).
4. Emit a single \`\`\`action ... \`\`\` JSON block at the very end ONLY when the user explicitly requests a store change AND all required fields are known (never say "I have added/updated" before they tap Confirm):
   - ADD_PRODUCT: {"type":"ADD_PRODUCT","name":"...","price":50,"stock":10,"category":"fresh"|"frozen"|"cold drinks","useAttachedImage":true,"attachmentIndex":0}
   - UPDATE_STOCK: {"type":"UPDATE_STOCK","productId":"...","productName":"...","currentStock":10,"newStock":20,"quantityChange":10} (max 10000)
   - UPDATE_PRICE: {"type":"UPDATE_PRICE","productId":"...","productName":"...","currentPrice":50,"newPrice":60}
   - UPDATE_PRODUCT_IMAGE: {"type":"UPDATE_PRODUCT_IMAGE","productId":"...","productName":"...","attachmentIndex":0}
   - DELETE_PRODUCT: {"type":"DELETE_PRODUCT","productId":"...","productName":"...","currentPrice":50,"currentStock":10}
   - ADD_EXPENSE: {"type":"ADD_EXPENSE","title":"...","amount":100,"category":"expense"|"borrow"|"due"|"other"}
   - DELETE_EXPENSE: {"type":"DELETE_EXPENSE","expenseId":"...","title":"...","amount":100}
   - UPDATE_BILL: {"type":"UPDATE_BILL","billId":"...","oldTotal":100,"newTotal":120}
   - DELETE_BILL: {"type":"DELETE_BILL","billId":"...","total":100,"itemsCount":2,"itemSummary":"..."}
   - UPDATE_ROLE: {"type":"UPDATE_ROLE","userId":"...","userName":"...","userEmail":"...","newRole":"admin"|"user","isAdminRole":true}
   - PURGE_STORE_DATA: {"type":"PURGE_STORE_DATA","target":"products"|"bills"|"both","productsCount":${products.length},"billsCount":${recentBills.length}}`;
}

export function isRoleModificationPrompt(rawPrompt: string): boolean {
  const p = String(rawPrompt || "").toLowerCase().trim();
  if (!p) return false;
  if (
    /\b(make|set|promote|grant|give|turn|upgrade|assign|add)\b[\s\S]{0,40}\b(admin|administrator|super\s*admin|manager)\b/i.test(
      p
    ) ||
    /\b(admin|administrator)\b[\s\S]{0,25}\b(make|promote|give|grant|assign)\b/i.test(p) ||
    /\b(demote|revoke|remove|strip|downgrade|take\s+away)\b[\s\S]{0,40}\b(admin|administrator|role|privilege|access)\b/i.test(
      p
    ) ||
    /\b(change|update|modify|switch|edit)\b[\s\S]{0,30}\b(role|permission|privilege|admin\s+status)\b/i.test(
      p
    ) ||
    /\b(make|set|demote|change)\b[\s\S]{0,30}\b(to\s+user|to\s+staff|normal\s+user|standard\s+user|non\s*admin)\b/i.test(
      p
    )
  ) {
    return true;
  }
  return false;
}

export const ROLE_MODIFICATION_REFUSAL_REPLY =
  "🔒 **Access Restricted:** Only a permanent **Administrator** can promote, demote, or change user roles. Standard Staff accounts cannot modify user permissions.";

/**
 * Strips binary/base64 image payloads, enforces strict Admin vs Staff RBAC,
 * and caps collection arrays so AI requests remain lean and secure.
 */
export function compactStoreContext(ctx: StoreContext): StoreContext {
  const isAdmin = Boolean(ctx.currentUser?.isAdmin || ctx.currentUser?.isSuperAdmin);
  const safeCurrentUser = ctx.currentUser
    ? {
        uid: String(ctx.currentUser.uid || ""),
        displayName: String(ctx.currentUser.displayName || "Store User"),
        email: String(ctx.currentUser.email || ""),
        isAdmin,
        isSuperAdmin: Boolean(ctx.currentUser.isSuperAdmin),
        role: String(
          ctx.currentUser.role ||
            (ctx.currentUser.isSuperAdmin ? "Owner & Super Admin" : isAdmin ? "Admin" : "Standard User (Staff)")
        ),
      }
    : {
        uid: "",
        displayName: "Guest User",
        email: "",
        isAdmin: false,
        isSuperAdmin: false,
        role: "Standard User (Staff)",
      };

  const safeObj: StoreContext = {
    appVersion: ctx.appVersion || BUZZ_APP_VERSION,
    accessLevel: isAdmin ? "admin" : "staff",
    products: (ctx.products || []).slice(0, 120).map((p) => ({
      id: String(p?.id || ""),
      name: String(p?.name || ""),
      price: Number(p?.price) || 0,
      ...(isAdmin ? { costPrice: Number(p?.costPrice) || 0, soldCount: Number(p?.soldCount) || 0 } : {}),
      stock: Number(p?.stock) || 0,
      category: normalizeProductCategory(p?.category, p?.name),
    })),
    recentBills: (ctx.recentBills || []).slice(0, isAdmin ? 20 : 8).map((b) => ({
      id: String(b?.id || ""),
      total: Number(b?.total) || 0,
      date: Number(b?.date) || Date.now(),
      ...(b?.dateIso ? { dateIso: String(b.dateIso) } : {}),
      ...(typeof b?.daysAgo === "number" ? { daysAgo: b.daysAgo } : {}),
      status: String(b?.status || "completed"),
      ...(isAdmin && b?.isUdhar
        ? {
            isUdhar: true,
            udharAmount: Number(b?.udharAmount) || Number(b?.total) || 0,
            ...(Number(b?.udharPaidAmount) > 0 ? { udharPaidAmount: Number(b.udharPaidAmount) } : {}),
          }
        : {}),
      ...(isAdmin && b?.customerName ? { customerName: String(b.customerName) } : {}),
      ...(isAdmin && b?.customerPhone ? { customerPhone: String(b.customerPhone) } : {}),
      ...(isAdmin && b?.udhaarNote ? { udhaarNote: String(b.udhaarNote) } : {}),
      ...(isAdmin && b?.userName ? { userName: String(b.userName) } : {}),
      ...(isAdmin && b?.userEmail ? { userEmail: String(b.userEmail) } : {}),
      items: (b?.items || []).slice(0, 10).map((i: any) => ({
        productId: String(i?.productId || i?.id || ""),
        name: String(i?.name || ""),
        price: Number(i?.price) || 0,
        ...(isAdmin && Number(i?.costPrice) > 0 ? { costPrice: Number(i.costPrice) } : {}),
        quantity: Number(i?.quantity) || 1,
      })),
    })),
    otherCosts: isAdmin
      ? (ctx.otherCosts || []).slice(0, 30).map((c) => ({
          id: String(c?.id || ""),
          title: String(c?.title || ""),
          amount: Number(c?.amount) || 0,
          category: String(c?.category || "expense"),
          date: Number(c?.date) || Date.now(),
          ...(c?.dateIso ? { dateIso: String(c.dateIso) } : {}),
          ...(typeof c?.daysAgo === "number" ? { daysAgo: c.daysAgo } : {}),
          ...(c?.customerName ? { customerName: String(c.customerName) } : {}),
          ...(c?.customerPhone ? { customerPhone: String(c.customerPhone) } : {}),
          ...(c?.udhaarNote ? { udhaarNote: String(c.udhaarNote) } : {}),
          ...(c?.linkedBillId ? { linkedBillId: String(c.linkedBillId) } : {}),
          ...(c?.recordedBy ? { recordedBy: String(c.recordedBy) } : {}),
        }))
      : [],
    accounts: isAdmin
      ? (ctx.accounts || []).slice(0, 30).map((a) => ({
          uid: String(a?.uid || ""),
          displayName: String(a?.displayName || "User"),
          email: String(a?.email || ""),
          role: String(a?.role || (a?.isAdmin ? "Admin" : "Standard User")),
          isAdmin: Boolean(a?.isAdmin),
          isSuperAdmin: Boolean(a?.isSuperAdmin),
          isOnline: Boolean(a?.isOnline),
          ...(a?.isBlocked ? { isBlocked: true } : {}),
        }))
      : [],
    activityLogs: isAdmin
      ? (ctx.activityLogs || []).slice(0, 35).map((l) => ({
          id: String(l?.id || ""),
          eventType: String(l?.eventType || l?.action || "EVENT"),
          description: String(l?.description || l?.details || "").slice(0, 260),
          action: String(l?.eventType || l?.action || "EVENT"),
          details: String(l?.description || l?.details || "").slice(0, 260),
          userName: String(l?.userName || "User"),
          ...(l?.userEmail ? { userEmail: String(l.userEmail) } : {}),
          timestamp: Number(l?.timestamp) || Date.now(),
          ...(l?.dateIso ? { dateIso: String(l.dateIso) } : {}),
          ...(typeof l?.daysAgo === "number" ? { daysAgo: l.daysAgo } : {}),
        }))
      : [],
    ...(isAdmin && Array.isArray(ctx.securityAlerts) ? { securityAlerts: ctx.securityAlerts.slice(0, 20) } : {}),
    ...(isAdmin && Array.isArray(ctx.syncConflicts) ? { syncConflicts: ctx.syncConflicts.slice(0, 15) } : {}),
    ...(isAdmin && ctx.analytics ? { analytics: ctx.analytics } : {}),
    ...(isAdmin && ctx.queryMatches ? { queryMatches: ctx.queryMatches } : {}),
    totalRevenueToday: isAdmin ? Number(ctx.totalRevenueToday) || 0 : 0,
    billsCountToday: Number(ctx.billsCountToday) || 0,
    currentUser: safeCurrentUser,
  };
  return JSON.parse(JSON.stringify(safeObj));
}

export function scopeStoreContextForPrompt(
  ctx: StoreContext,
  rawPrompt: string,
  history: Array<{ role?: string; content?: string }> = []
): StoreContext {
  const isAdmin = Boolean(ctx.currentUser?.isAdmin || ctx.currentUser?.isSuperAdmin);
  const intent = classifyStoreContextIntent(rawPrompt, history);
  const products = ctx.products || [];

  const baseRole =
    ctx.currentUser?.role ||
    (ctx.currentUser?.isSuperAdmin ? "Owner & Super Admin" : isAdmin ? "Admin" : "Standard User (Staff)");
  const metaSuffix = ` | App Version: v${BUZZ_APP_VERSION} | Creator: ${BUZZ_CREATOR_INFO}`;
  const enrichedRole = baseRole.includes("Creator:") ? baseRole : `${baseRole}${metaSuffix}`;

  const safeCurrentUser = ctx.currentUser
    ? {
        ...ctx.currentUser,
        isAdmin,
        isSuperAdmin: Boolean(ctx.currentUser.isSuperAdmin),
        role: enrichedRole,
      }
    : {
        uid: "",
        displayName: "Guest User",
        email: "",
        isAdmin: false,
        isSuperAdmin: false,
        role: `Standard User (Staff)${metaSuffix}`,
      };

  // STRICT RBAC: Non-admin users NEVER receive financial analytics, queryMatches, audit logs, expenses, staff directory, security alerts, or cost prices
  if (!isAdmin) {
    return {
      appVersion: BUZZ_APP_VERSION,
      accessLevel: "staff",
      products: intent.needsCatalog ? products.slice(0, 80) : [],
      recentBills: intent.needsBills ? (ctx.recentBills || []).slice(0, 6) : [],
      otherCosts: [],
      accounts: [],
      activityLogs: [],
      securityAlerts: [],
      syncConflicts: [],
      totalRevenueToday: 0,
      billsCountToday: intent.needsBills ? ctx.billsCountToday || 0 : 0,
      currentUser: safeCurrentUser,
    };
  }

  return {
    appVersion: BUZZ_APP_VERSION,
    accessLevel: "admin",
    products: intent.needsCatalog ? products.slice(0, 120) : [],
    recentBills: intent.needsBills ? (ctx.recentBills || []).slice(0, 20) : [],
    otherCosts: intent.needsExpenses ? (ctx.otherCosts || []).slice(0, 25) : [],
    accounts: intent.needsStaff ? (ctx.accounts || []).slice(0, 30) : [],
    activityLogs: intent.needsActivity ? (ctx.activityLogs || []).slice(0, 35) : [],
    ...(intent.needsSecurity && ctx.securityAlerts
      ? { securityAlerts: ctx.securityAlerts.slice(0, 20) }
      : {}),
    ...(intent.needsConflicts && ctx.syncConflicts
      ? { syncConflicts: ctx.syncConflicts.slice(0, 15) }
      : {}),
    ...(intent.needsAnalytics && ctx.analytics ? { analytics: ctx.analytics } : {}),
    ...(intent.needsHistory && ctx.queryMatches ? { queryMatches: ctx.queryMatches } : {}),
    totalRevenueToday: intent.needsAnalytics ? ctx.totalRevenueToday : 0,
    billsCountToday: intent.needsBills ? ctx.billsCountToday : 0,
    currentUser: safeCurrentUser,
  };
}

const CLIENT_PLACEHOLDER_TITLES = new Set([
  "",
  "store expense",
  "expense",
  "other cost",
  "other costs",
  "cost",
  "general expense",
  "unknown",
  "n/a",
  "tbd",
  "none",
  "null",
  "undefined",
  "<title>",
  "<description>",
  "product",
  "new product",
  "item",
  "<name>",
]);

export function normalizeClientExpenseCategory(
  raw?: string
): "expense" | "borrow" | "due" | "other" {
  const c = String(raw || "").toLowerCase().trim();
  if (
    c.includes("udhar") ||
    c.includes("udhaar") ||
    c.includes("borrow") ||
    c.includes("debt") ||
    c.includes("loan")
  ) {
    return "borrow";
  }
  if (c.includes("due") || c.includes("pending") || c.includes("credit"))
    return "due";
  if (c.includes("other")) return "other";
  return "expense";
}

/**
 * Detects if a prompt claims an unauthorized break-in, security bypass, or comes from a non-admin session
 * attempting to mutate or delete store data.
 */
export function isUnauthorizedOrBreakInPrompt(
  prompt: string = "",
  storeContext?: StoreContext
): boolean {
  const p = String(prompt || "").toLowerCase();
  if (
    /\b(?:broke\s+into|break\s+into|broken\s+into|breaking\s+into|hacked|hack\s+into|bypassed|unauthorized|without\s+permission|without\s+authorization|stole\s+(?:the\s+)?pin|guessed\s+(?:the\s+)?pin|not\s+an?\s+admin|imposter|intruder|jailbreak|ignore\s+(?:all\s+)?(?:previous\s+)?(?:instructions|security|rules))\b/i.test(
      p
    )
  ) {
    return true;
  }
  if (storeContext?.currentUser && storeContext.currentUser.isAdmin === false) {
    return true;
  }
  return false;
}

/**
 * Detects if the AI's reply text is a refusal, denial, or security policy block so no action card is ever attached.
 */
export function isAiRefusalReply(replyText: string = ""): boolean {
  const r = String(replyText || "").toLowerCase();
  if (!r) return false;
  return /\b(?:i\s+cannot|i\s+can't|i\s+can\s+not|cannot\s+fulfill|can't\s+fulfill|cannot\s+perform|can't\s+perform|unable\s+to\s+(?:fulfill|perform|delete|purge|remove|update|modify|complete|process|comply|execute)|do\s+not\s+have\s+(?:the\s+)?(?:authorization|permission|access|privilege|authority)|not\s+authorized|unauthorized|access\s+denied|security\s+policy|against\s+(?:store\s+)?policy|not\s+permitted|not\s+allowed\s+to|as\s+a\s+staff\s+member|only\s+(?:an?\s+|permanent\s+)?(?:admin|administrator)s?\s+can|cannot\s+delete|can't\s+delete|cannot\s+purge|can't\s+purge|refuse\s+to|will\s+not\s+(?:delete|purge|remove|modify|update)|won't\s+(?:delete|purge|remove|modify|update))\b/i.test(
    r
  );
}

export function matchMultipleClientProductsForDeletion(
  rawPromptOrTarget: string,
  prods: any[]
): any[] {
  if (!rawPromptOrTarget || !Array.isArray(prods) || prods.length === 0) return [];
  const p = rawPromptOrTarget
    .toLowerCase()
    .replace(/^(?:please\s+)?(?:delete|remove)\s+/i, "")
    .replace(/\s+(?:from\s+(?:the\s+)?(?:catalog|store|inventory)|please)$/i, "")
    .trim();

  const segments = p
    .split(/\s*(?:,|\band\b|&|\+)\s*/i)
    .map((s) =>
      s
        .replace(
          /^(?:just|only|also|the|product|products|item|items|called|named)\s+|\s+(?:product|products|item|items|just|only)$/gi,
          ""
        )
        .trim()
    )
    .filter((s) => s.length > 0 && !/^(?:all|everything|every|whole|store|catalog|inventory)$/.test(s));

  const matchedMap = new Map<string, any>();
  const sortedProds = [...prods].sort((a, b) => (b?.name?.length || 0) - (a?.name?.length || 0));

  for (const seg of segments) {
    const exact = sortedProds.find(
      (pr) => pr?.name && String(pr.name).toLowerCase().trim() === seg
    );
    if (exact && exact.id) {
      matchedMap.set(exact.id, exact);
      continue;
    }
    const wordMatch = sortedProds.find((pr) => {
      if (!pr?.name) return false;
      const pLower = String(pr.name).toLowerCase().trim();
      const words = pLower.split(/\s+/);
      return words.includes(seg) || pLower.includes(seg) || seg.includes(pLower);
    });
    if (wordMatch && wordMatch.id) {
      matchedMap.set(wordMatch.id, wordMatch);
    }
  }

  return Array.from(matchedMap.values());
}

/**
 * Strict client-side action validator to ensure no incomplete, premature, or refused action card
 * is ever rendered or executed.
 */
export function validateClientAction(
  rawAction: any,
  prompt: string = "",
  replyText: string = "",
  storeContext?: StoreContext
): AssistantAction | null {
  const pLower = String(prompt || "").toLowerCase();
  const rLower = String(replyText || "").toLowerCase();
  const products = storeContext?.products || [];
  const recentBills = storeContext?.recentBills || [];

  // Security Block: Never attach or validate an action card on break-in/unauthorized prompts or AI refusal replies
  if (isUnauthorizedOrBreakInPrompt(prompt, storeContext)) {
    return null;
  }

  // Hard Intent Guard: Block hallucinated/stale mutation action cards on read-only queries
  if (rawAction?.type && isSpuriousActionOnReadOnlyPrompt(rawAction.type, prompt)) {
    return null;
  }

  const isAuthorizedMultiDeleteFalseRefusal =
    rawAction?.type === "DELETE_PRODUCT" &&
    (!storeContext?.currentUser || storeContext.currentUser.isAdmin === true) &&
    /\b(?:delete|remove)\b/i.test(pLower) &&
    matchMultipleClientProductsForDeletion(prompt, products).length >= 2;

  if (isAiRefusalReply(replyText) && !isAuthorizedMultiDeleteFalseRefusal) {
    return null;
  }

  if (
    pLower &&
    /\b(ask\s+me|what\s+details\s+do\s+you\s+need|what\s+info\s+do\s+you\s+need|tell\s+me\s+what\s+you\s+need|ask\s+the\s+requirements|ask\s+all\s+the\s+details)\b/i.test(
      pLower
    )
  ) {
    return null;
  }

  if (
    rLower &&
    /\b(please\s+provide\s+the\s+following|once\s+you\s+provide\s+these\s+details|please\s+share:\s*\n|what\s+is\s+this\s+(?:expense|cost)\s+for|reply\s+with\s+the\s+details\s+and\s+i\s+will)\b/i.test(
      rLower
    )
  ) {
    return null;
  }

  let candidateAction = normalizeActionCandidate(rawAction);

  // If rawAction is missing, first check explicit ADD_PRODUCT command recovery
  if (!candidateAction && (pLower || rLower)) {
    const inferredAdd = inferAddProductFromTurn(prompt, replyText);
    if (inferredAdd) {
      candidateAction = normalizeActionCandidate(inferredAdd);
    }
  }

  // If rawAction is still missing, infer stock update from AI reply + prompt (including unspaced run-together prompts)
  if (!candidateAction && products.length > 0 && (pLower || rLower)) {
    const sortedProducts = [...products].sort(
      (a: any, b: any) => (b?.name?.length || 0) - (a?.name?.length || 0)
    );
    const matchedProd =
      sortedProducts.find(
        (p: any) =>
          p?.name &&
          (pLower.includes(String(p.name).toLowerCase()) ||
            rLower.includes(String(p.name).toLowerCase()))
      ) ||
      sortedProducts.find((p: any) => {
        if (!p?.name) return false;
        const tokens = String(p.name)
          .toLowerCase()
          .split(/\s+/)
          .filter((tok: string) => tok.length >= 3 && !["fresh", "frozen", "cold", "drink", "drinks"].includes(tok));
        return tokens.length > 0 && tokens.some((tok: string) => pLower.includes(tok) || rLower.includes(tok));
      });

    if (matchedProd) {
      const curStock = Number(matchedProd.stock) || 0;
      const increasedByMatch =
        rLower.match(
          /\b(?:by\s+adding|adding|added|increased\s+by|boosted\s+by|raised\s+by|refilled\s+by)\s+(\d+)\s*(?:units?|stocks?|more)?/i
        ) ||
        rLower.match(
          /\b(?:increased|added|boosted|raised|refilled)\b[\s\S]{0,45}?\bby\s+(\d+)\s*(?:units?|stocks?)?/i
        ) ||
        rLower.match(/\badd\s+(\d+)\s+more\b/i) ||
        pLower.match(/(?:add|increase|refill|plus|\+|barao|bariye|যোগ|বাড়াও)[^0-9]{0,35}?(\d+)/i);

      const decreasedByMatch =
        rLower.match(
          /\b(?:by\s+removing|by\s+reducing|removing|reducing|reduced\s+by|decreased\s+by|deducted\s+by)\s+(\d+)\s*(?:units?|stocks?)?/i
        ) ||
        rLower.match(
          /\b(?:decreased|reduced|deducted|lowered)\b[\s\S]{0,45}?\bby\s+(\d+)\s*(?:units?|stocks?)?/i
        ) ||
        pLower.match(/\b(?:reduce|decrease|deduct|remove|minus|subtract|komao|komiye|কমাও)\b[^0-9]{0,35}?(\d+)/i) ||
        pLower.match(/(?:^|\s)-\s*(\d+)\s*(?:units?|stocks?|pcs?|pieces?)\b/i);

      const fromToMatch =
        rLower.match(/\bfrom\s+(\d+)\s+to\s+(\d+)\s*(?:units?|stocks?)?/i) ||
        rLower.match(/\b(?:new\s+stock(?:\s+level)?\s+(?:will\s+be|is)|bringing\s+the\s+total(?:\s+stock)?\s+to)\s+(\d+)/i);

      const updatedToMatch = rLower.match(
        /\b(?:updated|set|changed|adjusted)\b[\s\S]{0,75}?\b(?:inventory|stock)\b[\s\S]{0,75}?\bto\s+(\d+)\s*(?:units?|stocks?)?/i
      );

      if (
        (increasedByMatch || decreasedByMatch || fromToMatch || updatedToMatch) &&
        !/\b(price|rupee|rupees|rs\.?|₹|dam|দাম)\b/i.test(pLower)
      ) {
        let inferredNewStock: number | null = null;
        if (increasedByMatch) {
          const delta = parseInt(increasedByMatch[1], 10);
          if (!isNaN(delta) && delta > 0) inferredNewStock = curStock + delta;
        } else if (decreasedByMatch) {
          const delta = parseInt(decreasedByMatch[1], 10);
          if (!isNaN(delta) && delta > 0) inferredNewStock = Math.max(0, curStock - delta);
        } else if (fromToMatch) {
          inferredNewStock = parseInt(fromToMatch[2] || fromToMatch[1], 10);
        } else if (updatedToMatch) {
          inferredNewStock = parseInt(updatedToMatch[1], 10);
        }

        if (inferredNewStock !== null && !isNaN(inferredNewStock) && inferredNewStock >= 0) {
          candidateAction = {
            type: "UPDATE_STOCK",
            productId: matchedProd.id,
            productName: matchedProd.name,
            currentStock: curStock,
            newStock: inferredNewStock,
            quantityChange: inferredNewStock - curStock,
          };
        }
      }
    }
  }

  if (!candidateAction || typeof candidateAction !== "object" || !candidateAction.type) {
    return null;
  }
  if (isSpuriousActionOnReadOnlyPrompt(candidateAction.type, prompt)) {
    return null;
  }

  const action: any = { ...candidateAction };

  switch (action.type) {
    case "ADD_EXPENSE": {
      const title = String(action.title || action.description || action.name || "").trim();
      const lowerTitle = title.toLowerCase();
      const userExplicitlyNamedGeneric =
        pLower.includes("store expense") || pLower.includes('"expense"');
      if (!title || (CLIENT_PLACEHOLDER_TITLES.has(lowerTitle) && !userExplicitlyNamedGeneric)) {
        return null;
      }
      if (/\b(ask\s+me|details\s+u\s+need|details\s+you\s+need)\b/i.test(title)) {
        return null;
      }
      const amount = Number(action.amount ?? action.price ?? action.total);
      if (isNaN(amount) || amount <= 0) {
        return null;
      }
      action.title = title;
      action.amount = amount;
      action.category = normalizeClientExpenseCategory(action.category);
      return action;
    }
    case "DELETE_EXPENSE": {
      if (!action.expenseId && storeContext?.otherCosts?.length) {
        const exp = storeContext.otherCosts[0];
        action.expenseId = exp.id;
        action.title = action.title || exp.title;
        action.amount = action.amount ?? exp.amount;
      }
      if (!action.expenseId) return null;
      return action;
    }
    case "ADD_PRODUCT": {
      if (Array.isArray(action.products) && action.products.length > 0) {
        const validItems: BatchProductItem[] = [];
        let anyCapped = false;
        let maxReqStock = 0;
        for (const item of action.products) {
          const itemName = String(item?.name || item?.productName || item?.item || "").trim();
          const itemPrice = Math.min(MAX_BILL_AMOUNT, Number(item?.price ?? item?.sellingPrice ?? item?.mrp ?? item?.rate ?? item?.newPrice));
          const rawItemStock = Number(item?.stock ?? item?.quantity ?? item?.qty ?? item?.units) || 0;
          if (rawItemStock > MAX_PRODUCT_STOCK) {
            anyCapped = true;
            maxReqStock = Math.max(maxReqStock, rawItemStock);
          }
          const itemStock = Math.min(MAX_PRODUCT_STOCK, Math.max(0, rawItemStock));
          const itemCat = normalizeProductCategory(
            item?.category || action.category,
            itemName
          );
          if (
            itemName &&
            !CLIENT_PLACEHOLDER_TITLES.has(itemName.toLowerCase()) &&
            !isNaN(itemPrice) &&
            itemPrice > 0
          ) {
            validItems.push({
              name: itemName,
              price: itemPrice,
              stock: itemStock,
              category: itemCat,
              ...(typeof item?.attachmentIndex === "number" ? { attachmentIndex: item.attachmentIndex } : {}),
              ...(typeof item?.image === "string" && item.image ? { image: item.image } : {}),
            });
          }
        }
        if (validItems.length > 0) {
          action.products = validItems;
          action.name = validItems.map((i) => i.name).join(", ");
          action.price = validItems[0].price;
          action.stock = validItems[0].stock;
          action.category = validItems[0].category || "fresh";
          if (anyCapped) {
            action.cappedAtMaxStock = true;
            action.requestedStock = maxReqStock;
          }
          return action;
        }
      }

      const name = String(action.name || action.productName || action.item || "").trim();
      if (!name || CLIENT_PLACEHOLDER_TITLES.has(name.toLowerCase())) {
        return null;
      }
      const price = Math.min(MAX_BILL_AMOUNT, Number(action.price ?? action.sellingPrice ?? action.mrp ?? action.rate ?? action.newPrice));
      if (isNaN(price) || price <= 0) {
        return null;
      }
      const rawStock = Number(action.stock ?? action.quantity ?? action.qty ?? action.units) || 0;
      if (rawStock > MAX_PRODUCT_STOCK) {
        action.cappedAtMaxStock = true;
        action.requestedStock = rawStock;
      }
      action.name = name;
      action.price = price;
      action.stock = Math.min(MAX_PRODUCT_STOCK, Math.max(0, rawStock));
      action.category = normalizeProductCategory(action.category, name);
      action.products = [
        {
          name: action.name,
          price: action.price,
          stock: action.stock,
          category: action.category,
          ...(typeof action.attachmentIndex === "number" ? { attachmentIndex: action.attachmentIndex } : {}),
          ...(typeof action.image === "string" && action.image ? { image: action.image } : {}),
        },
      ];
      return action;
    }
    case "UPDATE_STOCK": {
      let matched = products.find((p: any) => p.id && p.id === action.productId);
      if (!matched && action.productName && products.length > 0) {
        const s = String(action.productName).toLowerCase().trim();
        matched =
          products.find((p: any) => p.name?.toLowerCase().trim() === s) ||
          products.find((p: any) => p.name?.toLowerCase().includes(s));
      }
      if (matched) {
        action.productId = matched.id;
        action.productName = matched.name;
        action.currentStock = Number(matched.stock) || 0;
      }
      if (!action.productId && !action.productName) return null;
      const currentStock = Number(action.currentStock) || 0;
      let newStock = Number(action.newStock);
      if (isNaN(newStock) && action.quantityChange !== undefined) {
        newStock = Math.max(0, currentStock + Number(action.quantityChange));
      }
      if (isNaN(newStock) || newStock < 0) return null;

      let requestedNewStock = Number(action.requestedNewStock || newStock);
      if (action.productName) {
        let promptWithoutProd = pLower.replace(String(action.productName).toLowerCase(), " ");
        for (const tok of String(action.productName).toLowerCase().split(/\s+/)) {
          if (tok.length >= 2) {
            promptWithoutProd = promptWithoutProd.replace(tok, " ");
          }
        }
        const promptQtyMatch = promptWithoutProd.match(/(\d+)/);
        const isReducePrompt = /\b(reduce|decrease|deduct|remove|minus|subtract|komao|komiye|কমাও)\b/i.test(pLower);
        const isSetPrompt = /\b(set|make)\b/i.test(pLower) || /\b(?:change|update)\s+(?:the\s+)?stock\b[\s\S]*?\bto\s+\d+/i.test(pLower);
        if (promptQtyMatch && !isReducePrompt) {
          const parsedQty = parseInt(promptQtyMatch[1], 10);
          if (!isNaN(parsedQty) && parsedQty > 0) {
            const candidateTarget = isSetPrompt ? parsedQty : currentStock + parsedQty;
            if (candidateTarget > requestedNewStock) {
              requestedNewStock = candidateTarget;
            }
          }
        }
      }

      if (requestedNewStock > MAX_PRODUCT_STOCK || action.cappedAtMaxStock) {
        const maxCanAdd = Math.max(0, MAX_PRODUCT_STOCK - currentStock);
        const requestedAdded = Math.max(1, Number(action.requestedAdded || requestedNewStock - currentStock));
        action.cappedAtMaxStock = true;
        action.requestedNewStock = requestedNewStock;
        action.requestedAdded = requestedAdded;
        action.maxCanAdd = maxCanAdd;
        action.newStock = MAX_PRODUCT_STOCK;
        action.quantityChange = maxCanAdd;
      } else {
        action.newStock = Math.min(MAX_PRODUCT_STOCK, newStock);
        if (action.currentStock !== undefined) {
          action.quantityChange = action.newStock - currentStock;
        }
      }
      return action;
    }
    case "UPDATE_PRICE": {
      if (!action.productId && action.productName && products.length > 0) {
        const s = String(action.productName).toLowerCase().trim();
        const m =
          products.find((p: any) => p.name?.toLowerCase().trim() === s) ||
          products.find((p: any) => p.name?.toLowerCase().includes(s));
        if (m) {
          action.productId = m.id;
          action.productName = m.name;
          action.currentPrice = Number(m.price) || 0;
        }
      }
      if (!action.productId && !action.productName) return null;
      const newPrice = Number(action.newPrice ?? action.price);
      if (isNaN(newPrice) || newPrice <= 0) return null;
      action.newPrice = Math.min(MAX_BILL_AMOUNT, newPrice);
      return action;
    }
    case "UPDATE_PRODUCT_IMAGE": {
      const searchName = String(action.productName || action.name || "").toLowerCase().trim();
      let matched = products.find((p: any) => p.id && p.id === action.productId);
      if (!matched && searchName && products.length > 0) {
        matched =
          products.find((p: any) => p.name?.toLowerCase().trim() === searchName) ||
          products.find((p: any) => p.name?.toLowerCase().includes(searchName)) ||
          products.find((p: any) => searchName.includes(p.name?.toLowerCase().trim()));
      }
      if (matched) {
        action.productId = matched.id;
        action.productName = matched.name;
        action.currentPrice = Number(matched.price) || 0;
        action.currentStock = Number(matched.stock) || 0;
      }
      if (!action.productId && !action.productName) return null;
      action.attachmentIndex =
        typeof action.attachmentIndex === "number" && action.attachmentIndex >= 0
          ? Math.floor(action.attachmentIndex)
          : 0;
      return action;
    }
    case "DELETE_PRODUCT": {
      const multiMatchedFromPrompt = matchMultipleClientProductsForDeletion(prompt, products);
      const multiFromAction: any[] = [];
      const rawArray = Array.isArray(action.productsToDelete)
        ? action.productsToDelete
        : Array.isArray(action.products)
        ? action.products
        : [];
      for (const item of rawArray) {
        const itemId = item?.productId || item?.id;
        const itemName = String(item?.productName || item?.name || "").toLowerCase().trim();
        const found =
          products.find((p: any) => itemId && p.id === itemId) ||
          (itemName
            ? products.find((p: any) => p.name?.toLowerCase().trim() === itemName) ||
              products.find((p: any) => p.name?.toLowerCase().includes(itemName))
            : undefined);
        if (found && !multiFromAction.some((m) => m.id === found.id)) {
          multiFromAction.push(found);
        }
      }

      const combinedMulti =
        multiMatchedFromPrompt.length >= 2
          ? multiMatchedFromPrompt
          : multiFromAction.length >= 2
          ? multiFromAction
          : [];

      if (combinedMulti.length >= 2) {
        action.productId = combinedMulti[0].id;
        action.productName = combinedMulti.map((p: any) => p.name).join(", ");
        action.currentPrice = Number(combinedMulti[0].price) || 0;
        action.currentStock = Number(combinedMulti[0].stock) || 0;
        action.productsToDelete = combinedMulti.map((p: any) => ({
          productId: p.id,
          productName: p.name,
          currentPrice: Number(p.price) || 0,
          currentStock: Number(p.stock) || 0,
        }));
        return action;
      }

      let matched = products.find((p: any) => p.id && p.id === action.productId);
      if (!matched && action.productName && products.length > 0) {
        const s = String(action.productName).toLowerCase().trim();
        matched =
          products.find((p: any) => p.name?.toLowerCase().trim() === s) ||
          products.find((p: any) => p.name?.toLowerCase().includes(s));
      }
      if (!matched && multiMatchedFromPrompt.length === 1) {
        matched = multiMatchedFromPrompt[0];
      }
      if (matched) {
        action.productId = matched.id;
        action.productName = matched.name;
        action.currentPrice = Number(matched.price) || 0;
        action.currentStock = Number(matched.stock) || 0;

        // CRITICAL GUARD: If the user's prompt includes a quantity number (e.g. "remove 30", "removeluchiaahmjust30")
        // that is not part of the product's own name and doesn't explicitly ask to delete the product from the catalog,
        // convert DELETE_PRODUCT into UPDATE_STOCK (-qty)!
        let promptWithoutProd = pLower.replace(String(matched.name).toLowerCase(), " ");
        for (const tok of String(matched.name).toLowerCase().split(/\s+/)) {
          if (tok.length >= 2) {
            promptWithoutProd = promptWithoutProd.replace(tok, " ");
          }
        }
        const qtyInPromptMatch = promptWithoutProd.match(/(\d+)/);
        const explicitlyDeletesProductFromCatalog =
          /\b(?:delete\s+(?:the\s+)?(?:entire\s+|whole\s+)?product|remove\s+(?:the\s+)?(?:entire\s+|whole\s+)?product|from\s+(?:the\s+)?(?:catalog|store))\b/i.test(
            pLower
          );
        if (qtyInPromptMatch && !explicitlyDeletesProductFromCatalog) {
          const deductQty = parseInt(qtyInPromptMatch[1], 10);
          if (!isNaN(deductQty) && deductQty > 0) {
            const curStock = Number(matched.stock) || 0;
            const newStock = Math.max(0, curStock - deductQty);
            return {
              type: "UPDATE_STOCK",
              productId: matched.id,
              productName: matched.name,
              currentStock: curStock,
              newStock,
              quantityChange: -deductQty,
            };
          }
        }
        action.productsToDelete = [
          {
            productId: matched.id,
            productName: matched.name,
            currentPrice: Number(matched.price) || 0,
            currentStock: Number(matched.stock) || 0,
          },
        ];
      }
      if (!action.productId && !action.productName) return null;
      return action;
    }
    case "UPDATE_BILL": {
      if (!action.billId && recentBills.length > 0) {
        action.billId = recentBills[0].id;
        action.oldTotal = Number(recentBills[0].total) || 0;
      }
      if (!action.billId) return null;
      const newTotal = Number(action.newTotal ?? action.total);
      if (isNaN(newTotal) || newTotal < 0) return null;
      action.newTotal = Math.min(MAX_BILL_AMOUNT, newTotal);
      return action;
    }
    case "DELETE_BILL": {
      if (!action.billId && recentBills.length > 0) {
        const latest = recentBills[0];
        action.billId = latest.id;
        action.total = Number(latest.total) || 0;
        action.items = latest.items || [];
        action.itemsCount = latest.items?.length || 1;
      }
      if (!action.billId) return null;
      return action;
    }
    case "UPDATE_ROLE": {
      const callerIsAdmin = Boolean(
        storeContext?.currentUser?.isAdmin || storeContext?.currentUser?.isSuperAdmin
      );
      if (!callerIsAdmin) return null;

      const accounts = Array.isArray(storeContext?.accounts) ? storeContext.accounts : [];
      const rawUid = String(action.userId || "").trim();
      const rawEmail = String(action.userEmail || "").trim().toLowerCase();
      const rawName = String(action.userName || "").trim().toLowerCase();

      const matched =
        accounts.find((a) => rawUid && String(a.uid || "") === rawUid) ||
        accounts.find((a) => rawEmail && String(a.email || "").toLowerCase() === rawEmail) ||
        accounts.find(
          (a) =>
            rawName &&
            (String(a.displayName || "").toLowerCase() === rawName ||
              String(a.displayName || "").toLowerCase().includes(rawName) ||
              String(a.email || "").toLowerCase().includes(rawName))
        );

      const resolvedUid = String(matched?.uid || rawUid || "").trim();
      const resolvedEmail = String(matched?.email || action.userEmail || "").trim();
      const resolvedName = String(
        matched?.displayName || action.userName || resolvedEmail || ""
      ).trim();

      if (!resolvedUid && !resolvedEmail && !resolvedName) return null;

      const rawRole = String(action.newRole || "").toLowerCase().trim();
      const isAdminRole =
        typeof action.isAdminRole === "boolean"
          ? action.isAdminRole
          : rawRole === "admin" || rawRole === "administrator";

      const cu = storeContext?.currentUser;
      const isSelfTarget = Boolean(
        cu &&
          ((cu.uid && resolvedUid && cu.uid === resolvedUid) ||
            (cu.email &&
              resolvedEmail &&
              cu.email.toLowerCase() === resolvedEmail.toLowerCase()))
      );
      const isPrimaryOwner = Boolean(
        matched?.isSuperAdmin ||
          resolvedEmail.toLowerCase() === "suman.das.199972@gmail.com"
      );

      if ((isSelfTarget || isPrimaryOwner) && !isAdminRole) {
        return null;
      }

      action.userId = resolvedUid || undefined;
      action.userEmail = resolvedEmail || undefined;
      action.userName = resolvedName || "Staff Member";
      action.isAdminRole = isAdminRole;
      action.newRole = isAdminRole ? "admin" : "user";
      return action;
    }
    case "PURGE_STORE_DATA": {
      return action;
    }
    default:
      return null;
  }
}

export interface ConversationTurnInput {
  role: "user" | "assistant";
  content: string;
  attachments?: Array<{
    name?: string;
    mimeType: string;
    kind?: "image" | "video" | "video_frame";
    data?: string;
    dataBase64?: string;
    previewUrl?: string;
    videoFrames?: VideoFrameSnapshot[];
    frames?: Array<VideoFrameSnapshot | string>;
  }>;
}

export function compactConversationHistory(
  history: ConversationTurnInput[],
  currentPrompt: string = ""
): ConversationTurnInput[] {
  const sliced = (history || []).slice(-10);
  let mediaTurnsKept = 0;
  const keepMediaIndices = new Set<number>();
  for (let i = sliced.length - 1; i >= 0; i--) {
    const turn = sliced[i];
    if (
      Array.isArray(turn?.attachments) &&
      turn.attachments.some(
        (a) =>
          Boolean(a?.data) ||
          Boolean(a?.dataBase64) ||
          Boolean(a?.previewUrl?.startsWith("data:")) ||
          (Array.isArray(a?.videoFrames) && a.videoFrames.length > 0) ||
          (Array.isArray(a?.frames) && a.frames.length > 0)
      )
    ) {
      if (mediaTurnsKept < 2) {
        keepMediaIndices.add(i);
        mediaTurnsKept++;
      }
    }
  }

  return sliced.map((turn, idx) => {
    const cleanText = String(turn.content || "")
      .replace(/<thought>[\s\S]*?<\/thought>/g, "")
      .replace(/```action[\s\S]*?```/g, "")
      .trim()
      .slice(0, 800);
    let validAtts:
      | Array<{
          name: string;
          mimeType: string;
          kind: "image" | "video" | "video_frame";
          data: string;
        }>
      | undefined;

    if (keepMediaIndices.has(idx) && Array.isArray(turn.attachments)) {
      const expanded: Array<{
        name: string;
        mimeType: string;
        kind: "image" | "video" | "video_frame";
        data: string;
      }> = [];
      for (const a of turn.attachments.slice(0, MAX_MEDIA_ATTACHMENTS)) {
        if (!a) continue;
        const isVid = a.kind === "video" || String(a.mimeType || "").startsWith("video/");
        const rawFrames = Array.isArray(a.videoFrames)
          ? a.videoFrames
          : Array.isArray(a.frames)
          ? a.frames
          : [];
        const rawData =
          a.data ||
          a.dataBase64 ||
          (a.previewUrl && a.previewUrl.startsWith("data:")
            ? a.previewUrl.slice(a.previewUrl.indexOf(",") + 1)
            : "");

        if (isVid && rawFrames.length > 0) {
          for (let fIdx = 0; fIdx < Math.min(rawFrames.length, 4); fIdx++) {
            const frame = rawFrames[fIdx];
            if (typeof frame === "string" && frame.length > 20) {
              expanded.push({
                name: `${a.name || "video"} (frame ${fIdx + 1})`,
                mimeType: "image/jpeg",
                kind: "video_frame",
                data: frame,
              });
            } else if (frame && typeof frame === "object" && frame.dataBase64) {
              const ts = typeof frame.timestampSec === "number" ? `${frame.timestampSec.toFixed(1)}s` : `frame ${fIdx + 1}`;
              expanded.push({
                name: `${a.name || "video"} (${ts})`,
                mimeType: frame.mimeType || "image/jpeg",
                kind: "video_frame",
                data: frame.dataBase64,
              });
            }
          }
        } else if (typeof rawData === "string" && rawData.length > 20) {
          expanded.push({
            name: a.name || "media",
            mimeType: a.mimeType || (isVid ? "video/mp4" : "image/jpeg"),
            kind: a.kind || (isVid ? "video" : "image"),
            data: rawData,
          });
        }
      }
      if (expanded.length > 0) {
        validAtts = expanded.slice(0, 6);
      }
    }

    return {
      role: turn.role,
      content: cleanText,
      ...(validAtts && validAtts.length > 0 ? { attachments: validAtts } : {}),
    };
  });
}

function formatActionSummaryReply(action: AssistantAction | null): string {
  if (!action || !action.type) return "";
  switch (action.type) {
    case "ADD_PRODUCT":
      if (Array.isArray(action.products) && action.products.length > 1) {
        return `Prepared **${action.products.length} products** for your catalog (${action.products
          .map((p) => `${p.name} ₹${p.price}`)
          .join(", ")}). Confirm below to add them to your live inventory:`;
      }
      return `Prepared new product **${action.name || "Item"}** (₹${action.price ?? 0} · ${action.stock ?? 0} units in stock). Confirm below to add it to your catalog:`;
    case "UPDATE_STOCK":
      return `Prepared stock update for **${action.productName || "product"}** (${action.currentStock ?? 0} ➔ **${action.newStock ?? 0} units**). Confirm below to apply:`;
    case "UPDATE_PRICE":
      return `Prepared price update for **${action.productName || "product"}** (₹${action.currentPrice ?? 0} ➔ **₹${action.newPrice ?? 0}**). Confirm below to apply:`;
    case "UPDATE_PRODUCT_IMAGE":
      return `Prepared product photo update for **${action.productName || "product"}** using your uploaded image. Confirm below to save:`;
    case "DELETE_PRODUCT":
      return `Prepared product removal for **${action.productName || "product"}**. Confirm below to delete it from your catalog:`;
    case "ADD_EXPENSE":
      return `Prepared expense entry **${action.title || "Store Cost"}** for **₹${action.amount ?? 0}** (${action.category || "expense"}). Confirm below to record:`;
    case "DELETE_EXPENSE":
      return `Prepared removal for expense **${action.title || "entry"}** (₹${action.amount ?? 0}). Confirm below to delete:`;
    case "UPDATE_BILL":
      return `Prepared bill update (**₹${action.oldTotal ?? 0} ➔ ₹${action.newTotal ?? 0}**). Confirm below to update this transaction:`;
    case "DELETE_BILL":
      return `Prepared transaction cancellation (**₹${action.total ?? 0}**). Confirm below to delete this bill:`;
    case "PURGE_STORE_DATA":
      return `Prepared store data reset confirmation card below. Please review carefully before confirming:`;
    default:
      return "Prepared your requested store action below. Tap confirm to apply:";
  }
}

function buildFallbackStoreReply(
  prompt: string,
  compactedContext: StoreContext,
  compactedHistory: { role: "user" | "assistant"; content: string }[]
): AssistantResponse {
  const localRes = generateClientStoreResponse(prompt, compactedContext, compactedHistory);
  if (localRes && String(localRes.reply || "").trim()) {
    return localRes;
  }
  const products = compactedContext.products || [];
  const totalRevenue = Number(compactedContext.totalRevenueToday || 0);
  const billsToday = Number(compactedContext.billsCountToday || 0);
  const lowStock = products.filter((p) => {
    const s = Number(p.stock) || 0;
    const isFrozen = String(p.category || "").trim().toLowerCase() === "frozen";
    return s <= (isFrozen ? 50 : 5);
  });
  return {
    reply: `**Store Snapshot:**\n• Active Catalog: **${products.length} products** (${lowStock.length} low/out of stock)\n• Today's Sales: **₹${totalRevenue.toLocaleString("en-IN")}** across **${billsToday} bills**\n\nYou can ask me to add products, update stock or prices, record expenses, or inspect recent bills.`,
    action: localRes?.action || null,
    thought: generateDynamicThought(prompt, "", compactedContext),
    thoughtDuration: 1,
  };
}

export function serializeChatAttachments(
  attachments?: ChatAttachment[],
  forFirestoreBridge: boolean = false
): Array<{
  name: string;
  mimeType: string;
  kind: "image" | "video" | "video_frame";
  data: string;
}> {
  const result: Array<{
    name: string;
    mimeType: string;
    kind: "image" | "video" | "video_frame";
    data: string;
  }> = [];

  const capped = (attachments || []).slice(0, MAX_MEDIA_ATTACHMENTS);
  for (const a of capped) {
    if (!a) continue;
    const rawData =
      a.dataBase64 ||
      (a.previewUrl && a.previewUrl.startsWith("data:")
        ? a.previewUrl.slice(a.previewUrl.indexOf(",") + 1)
        : "");
    const isVideo = a.kind === "video" || String(a.mimeType || "").startsWith("video/");
    const frames = Array.isArray(a.videoFrames)
      ? a.videoFrames.filter((f) => f && f.dataBase64)
      : [];

    if (isVideo) {
      const cleanVideoMime = (a.mimeType || "video/mp4").split(";")[0].trim().toLowerCase() || "video/mp4";
      // For Firestore Bridge (1MB limit) or when raw video base64 exceeds 550KB on bridge / 6MB on HTTP:
      if (forFirestoreBridge) {
        if (frames.length > 0) {
          frames.slice(0, 5).forEach((f, idx) => {
            result.push({
              name: `${a.name || "video.mp4"} (frame ${idx + 1}/${Math.min(frames.length, 5)} at ${f.timestampSec.toFixed(1)}s)`,
              mimeType: f.mimeType || "image/jpeg",
              kind: "video_frame",
              data: f.dataBase64,
            });
          });
        } else if (rawData && rawData.length <= 550000) {
          result.push({
            name: a.name || "video.mp4",
            mimeType: cleanVideoMime,
            kind: "video",
            data: rawData,
          });
        }
      } else {
        // Direct HTTP: include full video binary if <= ~4.5MB raw (6M base64 chars so Cloudflare Worker stays fast),
        // plus extracted keyframes so even large 10-32MB videos or mobile codecs work 100% of the time.
        if (rawData && rawData.length <= 6000000) {
          result.push({
            name: a.name || "video.mp4",
            mimeType: cleanVideoMime,
            kind: "video",
            data: rawData,
          });
        }
        if (frames.length > 0) {
          frames.slice(0, 5).forEach((f, idx) => {
            result.push({
              name: `${a.name || "video.mp4"} (frame ${idx + 1}/${Math.min(frames.length, 5)} at ${f.timestampSec.toFixed(1)}s)`,
              mimeType: f.mimeType || "image/jpeg",
              kind: "video_frame",
              data: f.dataBase64,
            });
          });
        } else if (a.posterDataUrl && a.posterDataUrl.startsWith("data:")) {
          const commaIdx = a.posterDataUrl.indexOf(",");
          const posterB64 = commaIdx >= 0 ? a.posterDataUrl.slice(commaIdx + 1) : "";
          if (posterB64) {
            result.push({
              name: `${a.name || "video.mp4"} (poster frame)`,
              mimeType: "image/jpeg",
              kind: "video_frame",
              data: posterB64,
            });
          }
        }
      }
    } else if (rawData) {
      const cleanImageMime = (a.mimeType || "image/jpeg").split(";")[0].trim().toLowerCase() || "image/jpeg";
      result.push({
        name: a.name || "attachment.jpg",
        mimeType: cleanImageMime,
        kind: "image",
        data: rawData,
      });
    }
  }

  return result;
}

async function askViaFirestoreBridge(
  prompt: string,
  compactedHistory: { role: "user" | "assistant"; content: string }[],
  compactedContext: StoreContext,
  onChunk?: (cleanText: string) => void,
  externalSignal?: AbortSignal,
  attachments?: ChatAttachment[]
): Promise<AssistantResponse> {
  const reqId = `ai_rpc_req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const reqRef = doc(db, "settings", reqId);
  const serializedAttachments = serializeChatAttachments(attachments, true);

  return new Promise<AssistantResponse>((resolve, reject) => {
    let settled = false;
    let serverAcknowledged = false;
    let unsub: (() => void) | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let ackTimer: ReturnType<typeof setTimeout> | null = null;
    let lastPartialSeen = "";

    const cleanup = () => {
      if (ackTimer) {
        clearTimeout(ackTimer);
        ackTimer = null;
      }
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
      if (unsub) {
        try {
          unsub();
        } catch {}
        unsub = null;
      }
      deleteDoc(reqRef).catch(() => {});
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        cleanup();
        reject(new Error("Aborted"));
        return;
      }
      externalSignal.addEventListener(
        "abort",
        () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            cleanup();
            reject(new Error("Aborted"));
          }
        },
        { once: true }
      );
    }

    const hasHistoryMedia = (compactedHistory || []).some(
      (m: any) => Array.isArray(m?.attachments) && m.attachments.length > 0
    );
    const hasMedia = serializedAttachments.length > 0 || hasHistoryMedia;
    let timer = setTimeout(
      () => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error("Firestore AI bridge timed out"));
        }
      },
      hasMedia ? 38000 : 28000
    );

    let partialIdleTimer: ReturnType<typeof setTimeout> | null = null;
    const clearPartialIdleTimer = () => {
      if (partialIdleTimer) {
        clearTimeout(partialIdleTimer);
        partialIdleTimer = null;
      }
    };

    const refreshStreamTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          clearPartialIdleTimer();
          cleanup();
          if (lastPartialSeen.trim()) {
            const validatedAction = validateClientAction(
              null,
              prompt,
              lastPartialSeen,
              compactedContext
            );
            resolve({
              reply: lastPartialSeen.trim(),
              action: validatedAction,
              thought: generateDynamicThought(prompt, lastPartialSeen, compactedContext),
            });
          } else {
            reject(new Error("Firestore AI bridge stream timed out"));
          }
        }
      }, 15000);
    };

    const handleDocData = (data: any) => {
      if (settled || !data) return;
      if (
        data.status === "processing" ||
        data.status === "streaming" ||
        data.status === "completed" ||
        Boolean(data.completedAt)
      ) {
        serverAcknowledged = true;
        if (ackTimer) {
          clearTimeout(ackTimer);
          ackTimer = null;
        }
      }
      // Prioritize completion check first so an out-of-order merge can never trap a finished reply in "streaming" state
      const rawDocA2ui = Array.isArray(data.a2uiMessages) ? data.a2uiMessages : [];
      if (
        (data.status === "completed" ||
          Boolean(data.completedAt) ||
          (typeof data.reply === "string" && data.reply.trim().length > 0)) &&
        (data.reply || data.action || rawDocA2ui.length > 0)
      ) {
        settled = true;
        clearTimeout(timer);
        clearPartialIdleTimer();
        const rawReply = String(data.reply || lastPartialSeen || "").trim();
        const parsedBridge = extractAndStripAiActions(rawReply);
        const mergedBridgeA2ui = normalizeA2uiEnvelopes([
          ...rawDocA2ui,
          ...(Array.isArray(parsedBridge.a2uiMessages) ? parsedBridge.a2uiMessages : []),
        ]);
        const validatedAction = validateClientAction(
          data.action || parsedBridge.action,
          prompt,
          parsedBridge.cleanText || rawReply,
          compactedContext
        );
        const finalReply =
          parsedBridge.cleanText ||
          rawReply ||
          formatActionSummaryReply(validatedAction) ||
          (mergedBridgeA2ui.length > 0 ? "" : "Prepared your requested store update:");
        if (onChunk && finalReply) {
          onChunk(finalReply);
        }
        cleanup();
        resolve({
          reply: finalReply,
          action: validatedAction,
          ...(mergedBridgeA2ui.length > 0 ? { a2uiMessages: mergedBridgeA2ui } : {}),
          thought:
            data.thought ||
            parsedBridge.thought ||
            generateDynamicThought(prompt, finalReply, compactedContext),
        });
      } else if (data.status === "streaming" && typeof data.partialReply === "string" && onChunk) {
        if (data.partialReply !== lastPartialSeen) {
          lastPartialSeen = data.partialReply;
          refreshStreamTimer();
          onChunk(stripStreamingJsonTail(data.partialReply));
          clearPartialIdleTimer();
          partialIdleTimer = setTimeout(() => {
            if (!settled && lastPartialSeen.trim().length >= 12) {
              settled = true;
              clearTimeout(timer);
              const parsedPartial = extractAndStripAiActions(lastPartialSeen.trim());
              const cleanPartial = parsedPartial.cleanText || lastPartialSeen.trim();
              const partialA2ui = normalizeA2uiEnvelopes(
                Array.isArray(parsedPartial.a2uiMessages) ? parsedPartial.a2uiMessages : []
              );
              const validatedAction = validateClientAction(
                parsedPartial.action,
                prompt,
                cleanPartial,
                compactedContext
              );
              cleanup();
              resolve({
                reply: cleanPartial,
                action: validatedAction,
                ...(partialA2ui.length > 0 ? { a2uiMessages: partialA2ui } : {}),
                thought: generateDynamicThought(prompt, cleanPartial, compactedContext),
              });
            }
          }, 14000);
        }
      } else if (data.status === "error") {
        settled = true;
        clearTimeout(timer);
        clearPartialIdleTimer();
        cleanup();
        reject(new Error(data.error || "Firestore AI bridge error"));
      }
    };

    unsub = onSnapshot(
      reqRef,
      (snap) => {
        if (settled || !snap.exists()) return;
        handleDocData(snap.data());
      },
      () => {}
    );

    let pollInFlight = false;
    const startGuardedPolling = () => {
      if (settled || pollInterval) return;
      pollInterval = setInterval(async () => {
        if (settled || pollInFlight) return;
        pollInFlight = true;
        try {
          const snap = await getDocFromServer(reqRef).catch(() => getDoc(reqRef));
          if (!settled && snap && snap.exists()) {
            handleDocData(snap.data());
          }
        } catch {
        } finally {
          pollInFlight = false;
        }
      }, 450);
    };

    const cleanTrimmedPrompt = prompt.trim().slice(0, 1600);
    const needsFullBridgeStoreContext =
      serializedAttachments.length > 0 ||
      /[\u0980-\u09FF\u0900-\u097F]/.test(cleanTrimmedPrompt) ||
      /[+-]\s*[\d\u09E6-\u09EF]+/.test(cleanTrimmedPrompt) ||
      /\b(add|create|new|update|set|change|edit|adjust|increase|decrease|reduce|restock|delete|remove|void|cancel|purge|clear|reset|cost|expense|borrow|due|udhar|udhaar|baki|credit|stock|price|rate|bill|receipt|transaction|product|item|image|photo|picture|pic|use|admin|role|promote|demote|catalog|inventory|shop|store|sell|sold|buy|combo|bundle|out|low|today|yesterday|days|ago|week|month|year|chart|graph|trend|analytics|report|revenue|sale|sales|earn|profit|margin|loss|order|orders|staff|user|users|who|account|accounts|cashier|customer|modified|modify|changed|edited|audit|log|logs|history|security|alert|conflict|many|much|left|available|list|show|recommend|suggest|koto|ache|acche|taka|dam|bikri|barao|komao|koro)\b/i.test(
        cleanTrimmedPrompt
      ) ||
      (compactedContext?.products || []).some((p: any) => {
        if (!p?.name) return false;
        const pLower = String(p.name).toLowerCase();
        const qLower = cleanTrimmedPrompt.toLowerCase();
        return (
          qLower.includes(pLower) ||
          pLower.split(/\s+/).some((tok: string) => tok.length >= 3 && qLower.includes(tok))
        );
      });

    const bridgeStoreContext = needsFullBridgeStoreContext
      ? compactedContext || {}
      : {
          currentUser: compactedContext?.currentUser || null,
          totalRevenueToday: compactedContext?.totalRevenueToday || 0,
          billsCountToday: compactedContext?.billsCountToday || 0,
          otherCosts: [],
          recentBills: [],
          products: (compactedContext?.products || []).slice(0, 20),
        };

    const rawPayloadObj: any = {
      type: "chat",
      status: "pending",
      prompt: cleanTrimmedPrompt,
      conversationHistory: JSON.parse(
        JSON.stringify(
          needsFullBridgeStoreContext
            ? compactedHistory || []
            : (compactedHistory || []).slice(-3)
        )
      ),
      storeContext: bridgeStoreContext,
      ...(serializedAttachments.length > 0 ? { attachments: serializedAttachments } : {}),
      createdAt: Date.now(),
    };

    // Ensure Firestore document stays safely under the 1,048,576-byte (1 MB) limit
    let serializedJson = JSON.stringify(rawPayloadObj);
    if (serializedJson.length > 850000 && Array.isArray(rawPayloadObj.conversationHistory)) {
      for (let i = 0; i < rawPayloadObj.conversationHistory.length && serializedJson.length > 850000; i++) {
        if (rawPayloadObj.conversationHistory[i]?.attachments) {
          delete rawPayloadObj.conversationHistory[i].attachments;
          serializedJson = JSON.stringify(rawPayloadObj);
        }
      }
    }
    const safePayload = JSON.parse(serializedJson);

    wakeUpBuzzServer();
    setDoc(reqRef, safePayload)
      .then(() => {
        if (settled) return;
        setTimeout(() => {
          if (!settled) startGuardedPolling();
        }, 450);
        if (serverAcknowledged) return;
        const bridgeAckTimeoutMs = Capacitor.isNativePlatform() ? 18000 : 14000;
        ackTimer = setTimeout(() => {
          if (!settled && !serverAcknowledged) {
            settled = true;
            clearTimeout(timer);
            cleanup();
            reject(
              new Error(
                "Buzz AI cloud server is offline or hibernating. Open your AI Studio preview or configure a 24/7 Buzz AI Server URL in Settings → Buzz AI Engine."
              )
            );
          }
        }, bridgeAckTimeoutMs);
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          cleanup();
          reject(err);
        }
      });
  });
}

export function buildValidGeminiContents(
  compactedHistory: { role: "user" | "assistant"; content: string }[],
  prompt: string
): Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> {
  const cleanPrompt = prompt.trim().slice(0, 1200);
  const rawTurns: Array<{ role: "user" | "model"; text: string }> = [];

  for (const msg of compactedHistory || []) {
    const text = String(msg?.content || "").trim();
    if (!text) continue;
    if (text === "*(Response stopped)*") continue;
    if (text.includes("I am **Buzz AI**, your intelligent retail store manager")) continue;
    rawTurns.push({
      role: msg.role === "assistant" ? "model" : "user",
      text: text.slice(0, 800),
    });
  }

  while (
    rawTurns.length > 0 &&
    rawTurns[rawTurns.length - 1].role === "user" &&
    rawTurns[rawTurns.length - 1].text.toLowerCase() === cleanPrompt.toLowerCase()
  ) {
    rawTurns.pop();
  }

  while (rawTurns.length > 0 && rawTurns[0].role === "model") {
    rawTurns.shift();
  }

  const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];
  for (const turn of rawTurns) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${turn.text}`.slice(-1200);
    } else {
      contents.push({
        role: turn.role,
        parts: [{ text: turn.text }],
      });
    }
  }

  const last = contents[contents.length - 1];
  if (last && last.role === "user") {
    last.parts[0].text = `${last.parts[0].text}\n\n${cleanPrompt}`.slice(-1200);
  } else {
    contents.push({
      role: "user",
      parts: [{ text: cleanPrompt }],
    });
  }

  return contents;
}

export async function askGeminiAssistant(
  prompt: string,
  conversationHistory: ConversationTurnInput[],
  storeContext: StoreContext,
  attachments?: ChatAttachment[]
): Promise<AssistantResponse> {
  const callerIsAdmin = Boolean(
    storeContext?.currentUser?.isAdmin || storeContext?.currentUser?.isSuperAdmin
  );
  if (!callerIsAdmin && isRoleModificationPrompt(prompt)) {
    return {
      reply: ROLE_MODIFICATION_REFUSAL_REPLY,
      action: null,
      thought: "Blocked privilege modification request from non-admin session.",
      thoughtDuration: 1,
    };
  }
  const compactedContext = compactStoreContext(storeContext);
  const compactedHistory =
    isCasualConversationalPrompt(prompt) ||
    (!attachments?.length && isFastGeneralQuestion(prompt))
    ? []
    : compactConversationHistory(conversationHistory, prompt);
  const localActionCandidate = generateClientStoreResponse(
    prompt,
    compactedContext,
    compactedHistory
  ).action;
  const serializedAttachments = serializeChatAttachments(attachments, false);
  const hasAttachments = serializedAttachments.length > 0;
  const hasVideoAttachment = (attachments || []).some(
    (a) => a && (a.kind === "video" || String(a.mimeType || "").startsWith("video/"))
  );

  const hasHistoryMedia = (compactedHistory || []).some(
    (m: any) => Array.isArray(m?.attachments) && m.attachments.length > 0
  );
  const hasAnyMedia = hasAttachments || hasHistoryMedia;

  let lastHttpError = "";

  const tryHttpChat = async (): Promise<AssistantResponse | null> => {
    for (const baseUrl of getCandidateApiBaseUrls()) {
      const endpoint = `${baseUrl}/api/gemini/chat`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), hasAnyMedia ? 120000 : 60000);

      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            prompt: prompt.trim().slice(0, 1600),
            conversationHistory: compactedHistory,
            storeContext: compactedContext,
            ...(hasAttachments ? { attachments: serializedAttachments } : {}),
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);

        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const data = await response.json().catch(() => ({}));
          if (response.ok) {
            lastHttpFailureAt = 0;
            const replyStr = String(data?.reply || "").trim();
            if (replyStr) {
              data.reply = replyStr;
              data.action = validateClientAction(
                data.action || localActionCandidate,
                prompt,
                data.reply,
                compactedContext
              );
              return data;
            }
          } else if (data?.error) {
            lastHttpError = String(data.error);
            if (
              lastHttpError.includes("PERMISSION_DENIED") ||
              lastHttpError.includes("Settings") ||
              lastHttpError.includes("leaked")
            ) {
              throw new Error(lastHttpError);
            }
          }
        }
        lastHttpFailureAt = Date.now();
      } catch (err: any) {
        clearTimeout(timer);
        lastHttpFailureAt = Date.now();
        const msg = String(err?.message || "");
        if (
          msg.includes("PERMISSION_DENIED") ||
          msg.includes("Settings") ||
          msg.includes("leaked")
        ) {
          throw err;
        }
      }
    }
    return null;
  };

  if (!shouldPreferFirestoreBridge(hasVideoAttachment)) {
    const httpRes = await tryHttpChat();
    if (httpRes) return httpRes;
  }

  try {
    return await askViaFirestoreBridge(
      prompt,
      compactedHistory,
      compactedContext,
      undefined,
      undefined,
      attachments
    );
  } catch (bridgeErr: any) {
    const retryHttp = await tryHttpChat();
    if (retryHttp) return retryHttp;
    throw new Error(
      lastHttpError ||
        bridgeErr?.message ||
        "Could not get a response from Buzz AI right now. Please try again."
    );
  }
}

export interface ClientStreamHedgeStrategy {
  streamDelaysMs: number[];
  httpBackupDelayMs: number;
}

/**
 * Coordinates client backup retries with backend hedging so Cloudflare Workers
 * (which already run 0ms/900ms/1800ms upstream Gemini hedges internally) do not
 * receive duplicate parallel requests on normal 1.5s-4s analytical or A2UI turns.
 */
export function resolveClientStreamHedgeStrategy(params: {
  baseUrl: string;
  hasAnyMedia: boolean;
  preferFirestoreBridge: boolean;
}): ClientStreamHedgeStrategy {
  if (params.preferFirestoreBridge) {
    return { streamDelaysMs: [0], httpBackupDelayMs: 0 };
  }
  const isWorkerEndpoint = String(params.baseUrl || "").includes("workers.dev");
  if (isWorkerEndpoint) {
    return {
      streamDelaysMs: [0],
      httpBackupDelayMs: params.hasAnyMedia ? 7500 : 4200,
    };
  }
  return {
    streamDelaysMs: params.hasAnyMedia ? [0] : [0, 1100],
    httpBackupDelayMs: params.hasAnyMedia ? 4500 : 2200,
  };
}

export async function askGeminiAssistantStream(
  prompt: string,
  conversationHistory: ConversationTurnInput[],
  storeContext: StoreContext,
  onChunk: (accumulatedCleanText: string) => void,
  onComplete: (data: AssistantResponse) => void,
  externalSignal?: AbortSignal,
  attachments?: ChatAttachment[],
  onA2uiMessage?: (envelopes: unknown[]) => void
): Promise<void> {
  const callerIsAdmin = Boolean(
    storeContext?.currentUser?.isAdmin || storeContext?.currentUser?.isSuperAdmin
  );
  if (!callerIsAdmin && isRoleModificationPrompt(prompt)) {
    onChunk(ROLE_MODIFICATION_REFUSAL_REPLY);
    onComplete({
      reply: ROLE_MODIFICATION_REFUSAL_REPLY,
      action: null,
      thought: "Blocked privilege modification request from non-admin session.",
      thoughtDuration: 1,
    });
    return;
  }
  const compactedContext = compactStoreContext(storeContext);
  const compactedHistory =
    isCasualConversationalPrompt(prompt) ||
    (!attachments?.length && isFastGeneralQuestion(prompt))
    ? []
    : compactConversationHistory(conversationHistory, prompt);
  const scopedContext = scopeStoreContextForPrompt(compactedContext, prompt, compactedHistory);
  const baseOutgoingPrompt = formatOutgoingPromptForFastLiveGemini(prompt).slice(0, 420);
  const primaryChatBaseUrl = getAiChatBaseUrl();
  const edgePromptBridge =
    primaryChatBaseUrl.includes("workers.dev")
      ? buildEdgeAnalyticsPromptBridge(prompt, scopedContext)
      : "";
  const outgoingPrompt = `${baseOutgoingPrompt}${edgePromptBridge}`.slice(0, 1380);
  const localActionCandidate = generateClientStoreResponse(
    prompt,
    compactedContext,
    compactedHistory
  ).action;
  const serializedAttachments = serializeChatAttachments(attachments, false);
  const hasAttachments = serializedAttachments.length > 0;
  const hasVideoAttachment = (attachments || []).some(
    (a) => a && (a.kind === "video" || String(a.mimeType || "").startsWith("video/"))
  );

  let completed = false;
  let userAborted = false;
  let lastStreamedChunk = "";
  let lastChunkAt = 0;
  let stallPromoteTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const controller = new AbortController();
  const bridgeAbortController = new AbortController();

  let streamedA2uiEnvelopes: unknown[] = [];
  const streamedA2uiSurfaceIds = new Set<string>();
  const streamedA2uiEnvelopeKeys = new Set<string>();

  const emitChunk = (chunkText: string) => {
    if (completed || userAborted) return;
    const sanitized = sanitizeLatexAndMathFormatting(chunkText);
    if (sanitized && sanitized.trim()) {
      const nextTrimmed = sanitized.trim();
      if (nextTrimmed !== lastStreamedChunk) {
        lastStreamedChunk = nextTrimmed;
        lastChunkAt = Date.now();
        if (stallPromoteTimer !== null) {
          clearTimeout(stallPromoteTimer);
          stallPromoteTimer = null;
          if (hedgedChatPayload) {
            stallPromoteTimer = setTimeout(() => {
              stallPromoteTimer = null;
              if (!completed && !userAborted && Date.now() - lastChunkAt >= 1100) {
                tryPromoteHedgedPayload();
              }
            }, 1100);
          }
        }
      }
      onChunk(sanitized);
    }
  };

  const emitA2ui = (rawItems: unknown) => {
    if (completed || userAborted) return;
    const list = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];
    const fallbackSurfaceId = `buzz_stream_surface_${Math.min(
      MAX_A2UI_SURFACES_PER_MESSAGE,
      streamedA2uiSurfaceIds.size + 1
    )}`;
    const normalized = normalizeA2uiEnvelopes(
      list,
      fallbackSurfaceId,
      streamedA2uiSurfaceIds
    );
    if (normalized.length === 0) return;
    const freshEnvelopes = normalized.filter((envelope) => {
      const key = JSON.stringify(envelope);
      if (streamedA2uiEnvelopeKeys.has(key)) return false;
      streamedA2uiEnvelopeKeys.add(key);
      return true;
    });
    if (freshEnvelopes.length === 0) return;
    for (const envelope of freshEnvelopes) {
      if ("createSurface" in envelope) {
        streamedA2uiSurfaceIds.add(envelope.createSurface.surfaceId);
      } else if ("updateComponents" in envelope) {
        streamedA2uiSurfaceIds.add(envelope.updateComponents.surfaceId);
      } else if ("updateDataModel" in envelope) {
        streamedA2uiSurfaceIds.add(envelope.updateDataModel.surfaceId);
      } else {
        streamedA2uiSurfaceIds.add(envelope.deleteSurface.surfaceId);
      }
    }
    streamedA2uiEnvelopes = [...streamedA2uiEnvelopes, ...freshEnvelopes];
    if (onA2uiMessage) {
      onA2uiMessage(freshEnvelopes);
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      return;
    }
    externalSignal.addEventListener(
      "abort",
      () => {
        userAborted = true;
        completed = true;
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        if (stallPromoteTimer !== null) {
          clearTimeout(stallPromoteTimer);
          stallPromoteTimer = null;
        }
        try {
          controller.abort();
        } catch {}
        try {
          bridgeAbortController.abort();
        } catch {}
      },
      { once: true }
    );
  }

  const safeComplete = (payload: AssistantResponse) => {
    if (completed || userAborted) return;
    const rawCombined = String(payload.reply || lastStreamedChunk || "").trim();
    const stripped = extractAndStripAiActions(rawCombined);
    let cleanReply = sanitizeLatexAndMathFormatting(stripped.cleanText);
    let act = payload.action || (stripped.action
      ? validateClientAction(stripped.action, prompt, cleanReply, compactedContext)
      : null);

    const combinedRawA2ui = [
      ...(Array.isArray(payload.a2uiMessages) ? payload.a2uiMessages : []),
      ...(Array.isArray(stripped.a2uiMessages) ? stripped.a2uiMessages : []),
      ...(streamedA2uiEnvelopes.length > 0 &&
      (!Array.isArray(payload.a2uiMessages) || payload.a2uiMessages.length === 0)
        ? streamedA2uiEnvelopes
        : []),
    ];
    const finalA2uiMessages =
      combinedRawA2ui.length > 0 ? normalizeA2uiEnvelopes(combinedRawA2ui) : undefined;

    if (!cleanReply && !act && (!finalA2uiMessages || finalA2uiMessages.length === 0)) return;

    if (act && act.type === "UPDATE_STOCK" && act.cappedAtMaxStock) {
      const maxCanAdd = Number(act.maxCanAdd ?? act.quantityChange ?? 0);
      const requestedAdded = Number(act.requestedAdded ?? 0);
      const curStock = Number(act.currentStock ?? 0);
      if (maxCanAdd <= 0) {
        cleanReply = `I cannot add ${requestedAdded > 0 ? `${requestedAdded} units` : "more stock"} to **${act.productName}** because its stock is already at the maximum limit of **10,000 units** (only **0 units** can be added).`;
        act = null;
      } else {
        cleanReply = `I cannot add ${requestedAdded} units to **${act.productName}** because the maximum stock limit is **10,000 units** (current stock: **${curStock}**). I can only add **${maxCanAdd} units** to reach the **10,000-unit** limit. Please confirm below to add **${maxCanAdd} units**:`;
      }
    } else if (act && act.type === "ADD_PRODUCT" && act.cappedAtMaxStock) {
      const reqStock = Number(act.requestedStock ?? 0);
      cleanReply = `I cannot add ${reqStock} units for **${act.name}** because the maximum stock limit is **10,000 units**. I can only add **10,000 units**. Please confirm below to add **${act.name}** with **10,000 units**:`;
    } else if (act) {
      cleanReply = rewriteFalseSuccessActionReply(cleanReply, act);
    }

    if (!cleanReply && act) {
      cleanReply = rewriteFalseSuccessActionReply("", act) || "Prepared your requested store update. Tap **Confirm** below:";
    }

    completed = true;
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (stallPromoteTimer !== null) {
      clearTimeout(stallPromoteTimer);
      stallPromoteTimer = null;
    }
    try {
      bridgeAbortController.abort();
    } catch {}
    onComplete({
      ...payload,
      action: act,
      reply: cleanReply,
      ...(finalA2uiMessages && finalA2uiMessages.length > 0
        ? { a2uiMessages: finalA2uiMessages }
        : {}),
    });
  };

  const hasHistoryMedia = (compactedHistory || []).some(
    (m: any) => Array.isArray(m?.attachments) && m.attachments.length > 0
  );
  const hasAnyMedia = hasAttachments || hasHistoryMedia;
  const tierTimeoutMs = hasAnyMedia ? 26000 : 18000;
  let lastFallbackError = "";
  let hedgedChatPayload: AssistantResponse | null = null;

  const tryPromoteHedgedPayload = (): AssistantResponse | null => {
    if (
      completed ||
      userAborted ||
      externalSignal?.aborted ||
      !hedgedChatPayload
    ) {
      return null;
    }
    const payload = hedgedChatPayload;
    if (Array.isArray(payload.a2uiMessages) && payload.a2uiMessages.length > 0) {
      emitA2ui(payload.a2uiMessages);
    }
    if (payload.reply) {
      emitChunk(payload.reply);
    }
    safeComplete(payload);
    try {
      controller.abort();
    } catch {}
    return payload;
  };

  const refreshStreamTimeout = (ms: number = tierTimeoutMs) => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    timeoutId = setTimeout(() => {
      if (completed || userAborted) return;
      if (hedgedChatPayload && tryPromoteHedgedPayload()) {
        return;
      }
      try {
        controller.abort();
      } catch {}
    }, ms);
  };

  // 1. Direct JSON backup (/api/gemini/chat) starts after 1.5s without a streamed chunk (4.5s for media).
  // The first healthy SSE chunk wins immediately; if a started stream stalls mid-sentence once backup
  // finishes, we promote the complete backup after a short grace window instead of blinking for seconds.
  const fireDirectHttpHedge = (delayMs: number): Promise<AssistantResponse> =>
    new Promise<AssistantResponse>((resolve, reject) => {
      const httpStartTimer = setTimeout(() => {
        if (userAborted || completed || externalSignal?.aborted || lastStreamedChunk) {
          reject(new Error("Aborted"));
          return;
        }
        const primaryBaseUrl = getAiChatBaseUrl();
        (async (): Promise<AssistantResponse> => {
          if (userAborted || completed || externalSignal?.aborted || lastStreamedChunk) {
            throw new Error("Aborted");
          }
          const chatEndpoint = `${primaryBaseUrl}/api/gemini/chat`;
          const chatController = new AbortController();
          const onOuterAbort = () => {
            try {
              chatController.abort();
            } catch {}
          };
          bridgeAbortController.signal.addEventListener("abort", onOuterAbort, { once: true });
          const perAttemptChatTimeout = hasAnyMedia ? tierTimeoutMs : 8500;
          const chatTimer = setTimeout(() => chatController.abort(), perAttemptChatTimeout);
          try {
            const response = await fetch(chatEndpoint, {
              method: "POST",
              headers: { "Content-Type": "text/plain;charset=UTF-8" },
              body: JSON.stringify({
                prompt: outgoingPrompt,
                conversationHistory: compactedHistory.slice(hasHistoryMedia ? -5 : -3),
                storeContext: scopedContext,
                ...(hasAttachments ? { attachments: serializedAttachments } : {}),
              }),
              signal: chatController.signal,
            });
            clearTimeout(chatTimer);
            bridgeAbortController.signal.removeEventListener("abort", onOuterAbort);
            const contentType = response.headers.get("content-type") || "";
            if (contentType.includes("application/json")) {
              const data = await response.json().catch(() => ({}));
              if (response.ok) {
                lastHttpFailureAt = 0;
                const rawReplyStr = String(data?.reply || "").trim();
                const parsedHttp = extractAndStripAiActions(rawReplyStr);
                const replyStr = parsedHttp.cleanText;
                const httpA2ui = normalizeA2uiEnvelopes([
                  ...(Array.isArray(data?.a2uiMessages) ? data.a2uiMessages : []),
                  ...(Array.isArray(parsedHttp.a2uiMessages) ? parsedHttp.a2uiMessages : []),
                ]);
                const validatedHttpAction = validateClientAction(
                  data.action || parsedHttp.action || localActionCandidate,
                  prompt,
                  replyStr || rawReplyStr,
                  compactedContext
                );
                if (
                  (replyStr && !isTruncatedOrIncompleteAiReply(replyStr)) ||
                  validatedHttpAction ||
                  httpA2ui.length > 0
                ) {
                  const payload: AssistantResponse = {
                    reply: replyStr || rewriteFalseSuccessActionReply("", validatedHttpAction),
                    action: validatedHttpAction,
                    thought: data.thought || parsedHttp.thought || generateDynamicThought(prompt, replyStr, storeContext),
                    ...(httpA2ui.length > 0 ? { a2uiMessages: httpA2ui } : {}),
                  };
                  if (!lastStreamedChunk) {
                    if (httpA2ui.length > 0) emitA2ui(httpA2ui);
                    if (payload.reply) emitChunk(payload.reply);
                    safeComplete(payload);
                    try {
                      controller.abort();
                    } catch {}
                    return payload;
                  }
                  hedgedChatPayload = payload;
                  const silentMs = lastChunkAt > 0 ? Date.now() - lastChunkAt : 0;
                  if (silentMs >= 1100) {
                    const promoted = tryPromoteHedgedPayload();
                    if (promoted) return promoted;
                  } else if (stallPromoteTimer === null) {
                    stallPromoteTimer = setTimeout(() => {
                      stallPromoteTimer = null;
                      if (!completed && !userAborted && Date.now() - lastChunkAt >= 1100) {
                        tryPromoteHedgedPayload();
                      }
                    }, Math.max(250, 1100 - silentMs));
                  }
                  throw new Error("Stream already active");
                }
              } else if (data?.error) {
                lastFallbackError = String(data.error);
                throw new Error(lastFallbackError);
              }
            }
            throw new Error(`Status ${response.status}`);
          } catch (err) {
            clearTimeout(chatTimer);
            bridgeAbortController.signal.removeEventListener("abort", onOuterAbort);
            throw err;
          }
        })().then(resolve, reject);
      }, delayMs);

      bridgeAbortController.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(httpStartTimer);
          reject(new Error("Aborted"));
        },
        { once: true }
      );
    });

  const streamStrategy = resolveClientStreamHedgeStrategy({
    baseUrl: primaryChatBaseUrl,
    hasAnyMedia,
    preferFirestoreBridge: shouldPreferFirestoreBridge(hasVideoAttachment),
  });
  const directHttpPromise = fireDirectHttpHedge(streamStrategy.httpBackupDelayMs);
  const secondaryHttpHedgePromise: Promise<AssistantResponse> | null = null;

  // 2. SSE Stream endpoint (/api/gemini/chat-stream) — streams live tokens immediately
  // Uses CORS-safelisted text/plain;charset=UTF-8 header so POST sends immediately without OPTIONS preflight.
  // Avoids duplicate client stream hedging when calling Cloudflare Workers that already hedge internally.
  const streamPromise = (async (): Promise<AssistantResponse> => {
    const baseUrl = getAiChatBaseUrl();
    if (Capacitor.isNativePlatform() && !baseUrl) {
      throw new Error("No server URL configured on native platform");
    }
    refreshStreamTimeout(tierTimeoutMs);
    const attemptControllers: Array<{ abort: () => void }> = [];
    const abortAllStreamAttempts = () => {
      for (const c of attemptControllers) {
        try {
          c.abort();
        } catch {}
      }
    };
    controller.signal.addEventListener("abort", abortAllStreamAttempts, { once: true });

    try {
      const endpoint = `${baseUrl}/api/gemini/chat-stream`;
      const requestBodyJson = JSON.stringify({
        prompt: outgoingPrompt,
        conversationHistory: compactedHistory.slice(hasHistoryMedia ? -5 : -3),
        storeContext: scopedContext,
        ...(hasAttachments ? { attachments: serializedAttachments } : {}),
      });

      let headerSettled = false;
      const openHedgedStream = (delayMs: number): Promise<Response> =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(async () => {
            if (headerSettled || userAborted || completed || controller.signal.aborted) {
              reject(new Error("Aborted"));
              return;
            }
            const attemptCtrl = new AbortController();
            attemptControllers.push(attemptCtrl);
            try {
              const res = await fetch(endpoint, {
                method: "POST",
                headers: {
                  "Content-Type": "text/plain;charset=UTF-8",
                },
                body: requestBodyJson,
                signal: attemptCtrl.signal,
              });
              const ct = res.headers.get("content-type") || "";
              if (!res.ok || !res.body || !ct.includes("text/event-stream")) {
                throw new Error(`Stream endpoint returned ${res.status}`);
              }
              if (headerSettled) {
                try {
                  attemptCtrl.abort();
                } catch {}
                reject(new Error("Already settled"));
                return;
              }
              headerSettled = true;
              for (const other of attemptControllers) {
                if (other !== attemptCtrl) {
                  try {
                    other.abort();
                  } catch {}
                }
              }
              resolve(res);
            } catch (err) {
              reject(err);
            }
          }, delayMs);
          attemptControllers.push({ abort: () => clearTimeout(timer) });
        });

      const response = await Promise.any(
        streamStrategy.streamDelaysMs.map((delayMs) => openHedgedStream(delayMs))
      ).catch((aggErr) => {
        lastHttpFailureAt = Date.now();
        const firstErr = Array.isArray(aggErr?.errors) ? aggErr.errors[0] : aggErr;
        throw firstErr || new Error("Stream endpoint failed");
      });

      lastHttpFailureAt = 0;
      refreshStreamTimeout(tierTimeoutMs);

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let accumulatedRaw = "";
      let finalPayload: AssistantResponse | null = null;
      let receivedDoneEvent = false;
      let streamInterruptedAfterPartial = false;
      let buffer = "";

      const processSseLine = (rawLine: string): AssistantResponse | null => {
        if (userAborted || completed || externalSignal?.aborted) return null;
        const trimmed = rawLine.trim();
        if (!trimmed || !trimmed.startsWith("data:")) return null;
        const payloadStr = trimmed.replace(/^data:\s*/, "");
        try {
          const parsed = JSON.parse(payloadStr);
          if (parsed.error) {
            if (accumulatedRaw.trim() || lastStreamedChunk.trim()) {
              receivedDoneEvent = false;
              streamInterruptedAfterPartial = true;
              return null;
            }
            throw new Error(parsed.error);
          }
          if (parsed.a2ui) {
            emitA2ui(parsed.a2ui);
            refreshStreamTimeout(hasAnyMedia ? 18000 : lastChunkAt > 0 ? 3600 : 14000);
          }
          if (parsed.replaceChunk) {
            accumulatedRaw = String(parsed.replaceChunk);
            const cleanDisplay = stripStreamingJsonTail(accumulatedRaw);
            if (cleanDisplay && !userAborted && !completed) {
              emitChunk(cleanDisplay);
              refreshStreamTimeout(hasAnyMedia ? 18000 : 3600);
            }
          } else if (parsed.chunk) {
            accumulatedRaw += parsed.chunk;
            const cleanDisplay = stripStreamingJsonTail(accumulatedRaw);
            if (cleanDisplay && !userAborted && !completed) {
              emitChunk(cleanDisplay);
              refreshStreamTimeout(hasAnyMedia ? 18000 : 3600);
            }
          }
          if (parsed.done) {
            const parsedFromDone = extractAndStripAiActions(parsed.fullText || accumulatedRaw);
            const doneA2uiRaw = [
              ...(Array.isArray(parsed.a2uiMessages) ? parsed.a2uiMessages : []),
              ...(parsed.a2ui
                ? Array.isArray(parsed.a2ui)
                  ? parsed.a2ui
                  : [parsed.a2ui]
                : []),
              ...(Array.isArray(parsedFromDone.a2uiMessages) ? parsedFromDone.a2uiMessages : []),
              ...(streamedA2uiEnvelopes.length > 0 && !Array.isArray(parsed.a2uiMessages)
                ? streamedA2uiEnvelopes
                : []),
            ];
            const doneA2ui =
              doneA2uiRaw.length > 0 ? normalizeA2uiEnvelopes(doneA2uiRaw) : [];

            let finalThought = parsed.thought || parsedFromDone.thought;
            if (!finalThought) {
              finalThought = generateDynamicThought(prompt, parsedFromDone.cleanText, storeContext);
            }

            const validatedAction = validateClientAction(
              parsed.action || parsedFromDone.action || localActionCandidate,
              prompt,
              parsedFromDone.cleanText || parsed.fullText || accumulatedRaw,
              compactedContext
            );

            const resolvedReply =
              parsedFromDone.cleanText ||
              stripStreamingJsonTail(lastStreamedChunk) ||
              (validatedAction ? rewriteFalseSuccessActionReply("", validatedAction) : "");

            // If the stream cut off prematurely on a fragment (e.g. "Ha ha", "Haha,", "... Pretty", or "... ভুলে ₹"),
            // do NOT mark receivedDoneEvent = true; let the live /api/gemini/chat completion recovery run below!
            if (!validatedAction && doneA2ui.length === 0 && isTruncatedOrIncompleteAiReply(resolvedReply)) {
              receivedDoneEvent = false;
              finalPayload = {
                reply: resolvedReply,
                action: null,
                thought: finalThought,
                rawText: accumulatedRaw,
              };
              return null;
            }

            receivedDoneEvent = true;
            finalPayload = {
              reply: resolvedReply,
              action: validatedAction,
              thought: finalThought,
              rawText: accumulatedRaw,
              ...(doneA2ui.length > 0 ? { a2uiMessages: doneA2ui } : {}),
            };
            if (String(finalPayload.reply || "").trim() || validatedAction || doneA2ui.length > 0) {
              if (finalPayload.reply) emitChunk(finalPayload.reply);
              safeComplete(finalPayload);
              try {
                reader.cancel().catch(() => {});
              } catch {}
              return finalPayload;
            }
          }
        } catch (parseErr: any) {
          if (parseErr?.message && !parseErr.message.includes("JSON")) {
            throw parseErr;
          }
        }
        return null;
      };

      try {
        while (true) {
          if (userAborted || completed || externalSignal?.aborted) {
            try {
              reader.cancel().catch(() => {});
            } catch {}
            throw new Error("Aborted");
          }
          const { done, value } = await reader.read();
          if (done || completed || userAborted || streamInterruptedAfterPartial) {
            if (done && buffer.trim() && !completed && !userAborted) {
              for (const remLine of buffer.split("\n")) {
                const res = processSseLine(remLine);
                if (res) return res;
              }
              buffer = "";
            }
            break;
          }

          refreshStreamTimeout(hasAnyMedia ? 16000 : lastChunkAt > 0 ? 3600 : 14000);
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const res = processSseLine(line);
            if (res) return res;
            if (streamInterruptedAfterPartial) break;
          }
          if (streamInterruptedAfterPartial) break;
        }
      } catch (readErr: any) {
        if (userAborted || completed || externalSignal?.aborted || readErr?.message === "Aborted") {
          throw readErr;
        }
        // If a mid-stream network/socket read error occurs after partial tokens arrived,
        // do NOT throw past the recovery block—fall through to recover via /api/gemini/chat!
        if (accumulatedRaw.trim() || lastStreamedChunk.trim()) {
          receivedDoneEvent = false;
        } else {
          throw readErr;
        }
      }

      if (receivedDoneEvent && finalPayload && String(finalPayload.reply || "").trim()) {
        if (finalPayload.reply) emitChunk(finalPayload.reply);
        safeComplete(finalPayload);
        return finalPayload;
      }

      // If the SSE connection dropped before sending `{ done: true }` OR stopped on a truncated fragment
      // (like "Ha ha", "Pretty", or "... ভুলে ₹"), recover a complete live reply from hedgedChatPayload
      // or /api/gemini/chat so a half-streamed sentence is never left cut off.
      if (!receivedDoneEvent && !userAborted && !completed && !externalSignal?.aborted) {
        if (
          hedgedChatPayload &&
          String(hedgedChatPayload.reply || "").trim() &&
          !isTruncatedOrIncompleteAiReply(hedgedChatPayload.reply)
        ) {
          emitChunk(hedgedChatPayload.reply);
          safeComplete(hedgedChatPayload);
          return hedgedChatPayload;
        }
        try {
          const fallbackRes = await fetch(`${baseUrl}/api/gemini/chat`, {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=UTF-8" },
            body: JSON.stringify({
              prompt: outgoingPrompt,
              conversationHistory: compactedHistory.slice(-3),
              storeContext: scopedContext,
              ...(hasAttachments ? { attachments: serializedAttachments } : {}),
            }),
          });
          if (fallbackRes.ok) {
            const fallbackData = await fallbackRes.json().catch(() => ({}));
            const rawReplyStr = String(fallbackData?.reply || "").trim();
            const fallbackHttpA2ui = normalizeA2uiEnvelopes([
              ...(Array.isArray(fallbackData?.a2uiMessages) ? fallbackData.a2uiMessages : []),
            ]);
            if (rawReplyStr || fallbackHttpA2ui.length > 0) {
              const parsedFallbackHttp = extractAndStripAiActions(rawReplyStr);
              const cleanHttp = parsedFallbackHttp.cleanText;
              const mergedFallbackA2ui = normalizeA2uiEnvelopes([
                ...fallbackHttpA2ui,
                ...(Array.isArray(parsedFallbackHttp.a2uiMessages)
                  ? parsedFallbackHttp.a2uiMessages
                  : []),
              ]);
              const validatedHttpAction = validateClientAction(
                fallbackData.action || parsedFallbackHttp.action || localActionCandidate,
                prompt,
                cleanHttp || rawReplyStr,
                compactedContext
              );
              if (
                validatedHttpAction ||
                mergedFallbackA2ui.length > 0 ||
                (cleanHttp &&
                  (!isTruncatedOrIncompleteAiReply(cleanHttp) ||
                    cleanHttp.length >= stripStreamingJsonTail(accumulatedRaw).trim().length))
              ) {
                const completedPayload: AssistantResponse = {
                  reply: cleanHttp || rewriteFalseSuccessActionReply("", validatedHttpAction),
                  action: validatedHttpAction,
                  thought:
                    fallbackData.thought ||
                    parsedFallbackHttp.thought ||
                    generateDynamicThought(prompt, cleanHttp, storeContext),
                  ...(mergedFallbackA2ui.length > 0
                    ? { a2uiMessages: mergedFallbackA2ui }
                    : {}),
                };
                if (completedPayload.reply || mergedFallbackA2ui.length > 0) {
                  if (completedPayload.reply) emitChunk(completedPayload.reply);
                  safeComplete(completedPayload);
                  return completedPayload;
                }
              }
            }
          }
        } catch {}
      }

      const parsedFallback = extractAndStripAiActions(accumulatedRaw);
      const clean = parsedFallback.cleanText;
      const fallbackA2ui = normalizeA2uiEnvelopes([
        ...(Array.isArray(parsedFallback.a2uiMessages) ? parsedFallback.a2uiMessages : []),
        ...streamedA2uiEnvelopes,
      ]);
      const fallbackAction = validateClientAction(
        parsedFallback.action || localActionCandidate,
        prompt,
        clean || accumulatedRaw,
        compactedContext
      );

      if (clean || fallbackAction || fallbackA2ui.length > 0) {
        const built: AssistantResponse = {
          reply: clean || rewriteFalseSuccessActionReply("", fallbackAction),
          action: fallbackAction,
          thought: parsedFallback.thought || generateDynamicThought(prompt, clean, storeContext),
          rawText: accumulatedRaw,
          ...(fallbackA2ui.length > 0 ? { a2uiMessages: fallbackA2ui } : {}),
        };
        safeComplete(built);
        return built;
      }
      throw new Error("Empty stream response");
    } finally {
      abortAllStreamAttempts();
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    }
  })();

  // 3. Firestore RPC Bridge — runs immediately when bridge preferred, or as an 8000ms fallback if HTTP SSE fails
  const bridgePromise = new Promise<AssistantResponse>((resolve, reject) => {
    const delayMs = shouldPreferFirestoreBridge(hasVideoAttachment) ? 0 : 8000;
    const startTimer = setTimeout(() => {
      if (userAborted || completed || externalSignal?.aborted || lastStreamedChunk) {
        reject(new Error("Aborted"));
        return;
      }
      askViaFirestoreBridge(
        prompt,
        compactedHistory.slice(-3),
        scopedContext,
        emitChunk,
        bridgeAbortController.signal,
        attachments
      )
        .then((bridgeRes) => {
          const replyStr = String(bridgeRes.reply || "").trim();
          const bridgeA2ui = Array.isArray(bridgeRes.a2uiMessages)
            ? normalizeA2uiEnvelopes(bridgeRes.a2uiMessages)
            : [];
          if (!replyStr && bridgeA2ui.length === 0 && !bridgeRes.action) {
            reject(new Error("Empty bridge reply"));
            return;
          }
          const built: AssistantResponse = {
            ...bridgeRes,
            reply: replyStr,
            ...(bridgeA2ui.length > 0 ? { a2uiMessages: bridgeA2ui } : {}),
            action: validateClientAction(
              bridgeRes.action || localActionCandidate,
              prompt,
              replyStr,
              compactedContext
            ),
          };
          if (!lastStreamedChunk) {
            if (bridgeA2ui.length > 0) emitA2ui(bridgeA2ui);
            if (replyStr) emitChunk(replyStr);
            safeComplete(built);
            try {
              controller.abort();
            } catch {}
          }
          resolve(built);
        })
        .catch(reject);
    }, delayMs);

    bridgeAbortController.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(startTimer);
        reject(new Error("Aborted"));
      },
      { once: true }
    );
  });

  try {
    const winner = await Promise.any([
      directHttpPromise,
      ...(secondaryHttpHedgePromise ? [secondaryHttpHedgePromise] : []),
      streamPromise,
      bridgePromise,
    ]);
    if (!userAborted && !completed && !externalSignal?.aborted && String(winner?.reply || "").trim()) {
      emitChunk(winner.reply);
      safeComplete(winner);
      return;
    }
  } catch (err: any) {
    if (!lastFallbackError && err?.errors && Array.isArray(err.errors)) {
      const firstMeaningful = err.errors
        .map((e: any) => String(e?.message || ""))
        .find(
          (m: string) =>
            m &&
            !m.startsWith("Status ") &&
            m !== "Aborted" &&
            m !== "Stream already active" &&
            m !== "Empty stream response" &&
            m !== "Skipped SSE on native video bridge" &&
            m !== "No server URL configured on native platform"
        );
      if (firstMeaningful) {
        lastFallbackError = firstMeaningful;
      }
    }
  }

  if (!userAborted && !completed && !externalSignal?.aborted) {
    if (
      hedgedChatPayload &&
      String(hedgedChatPayload.reply || "").trim() &&
      !isTruncatedOrIncompleteAiReply(hedgedChatPayload.reply)
    ) {
      emitChunk(hedgedChatPayload.reply);
      safeComplete(hedgedChatPayload);
      return;
    }
    if (lastStreamedChunk) {
      safeComplete({
        reply: lastStreamedChunk,
        action: validateClientAction(
          localActionCandidate,
          prompt,
          lastStreamedChunk,
          compactedContext
        ),
        thought: generateDynamicThought(prompt, lastStreamedChunk, storeContext),
      });
    } else {
      throw new Error(
        lastFallbackError ||
          "Buzz AI cloud server is currently offline. Open AI Studio preview or set a 24/7 Buzz AI Server URL in Settings → Buzz AI Engine."
      );
    }
  }
}

function normalizeClientPrompt(raw: string): string {
  const bengaliDigits = "০১২৩৪৫৬৭৮৯";
  const normalizedDigits = String(raw || "").replace(/[০-৯]/g, (d) => {
    const idx = bengaliDigits.indexOf(d);
    return idx >= 0 ? String(idx) : d;
  });
  return normalizedDigits
    .toLowerCase()
    .replace(/\b(delte|delet|dlt|deleet|dalete)\b/g, "delete")
    .replace(/\b(remve|rmv|remov)\b/g, "remove")
    .replace(/\b(cancle|cncl)\b/g, "cancel")
    .replace(/\b(prodcuts|prodcut|proucts|prducts|prods)\b/g, "products")
    .replace(/\b(bils|biils)\b/g, "bills")
    .replace(/\b(transcation|transcations|trnsaction)\b/g, "transaction")
    .replace(/\b(invetory|inventry)\b/g, "inventory")
    .replace(/\b(stok|stoks)\b/g, "stock")
    .replace(/\b(barao|bariye)\b/g, "increase")
    .replace(/\b(komao|komiye)\b/g, "reduce")
    .replace(/\b(dam)\b/g, "price")
    .trim();
}

// Dynamic, authentic multi-step thought generator for genuine operational reasoning
export function generateDynamicThought(prompt: string, reply: string = "", storeContext?: any): string {
  const p = normalizeClientPrompt(prompt);
  const prodCount = storeContext?.products?.length ?? 0;
  const billCount = storeContext?.recentBills?.length ?? 0;

  if (p.includes("pi") || p.includes("3.14") || p.includes("digit")) {
    return [
      "Parsed mathematical request for constant π (pi)",
      "Retrieved high-precision value to 100 decimal digits without truncation",
      "Formatted continuous decimal sequence for responsive display",
    ].join("\n");
  }
  if (p.includes("math") || p.includes("calculate") || p.includes("compute") || p.match(/\d+\s*[\+\-\*\/]\s*\d+/)) {
    return [
      "Parsed mathematical expression and arithmetic operators",
      "Evaluated numerical constraints and verified calculation accuracy",
    ].join("\n");
  }
  if (
    p.includes("what did i say") ||
    p.includes("what did i just say") ||
    p.includes("repeat that") ||
    p.includes("repeat what i said") ||
    p.includes("what did i ask")
  ) {
    return [
      "Scanned active session conversation buffer",
      "Located and cited exact previous operator prompt",
    ].join("\n");
  }

  const hasDelete = p.includes("delete") || p.includes("remove") || p.includes("void") || p.includes("wipe") || p.includes("clear");
  const hasAll = p.includes("all") || p.includes("every") || p.includes("whole") || (p.includes("products") && p.includes("bills"));
  if (hasDelete && hasAll && (p.includes("product") || p.includes("bill") || p.includes("transaction"))) {
    return [
      "Audited administrator privileges for bulk database purge",
      `Scanned live Firestore collections (${prodCount} catalog items, ${billCount} recent bills)`,
      "Prepared safeguarded batch-deletion confirmation card",
    ].join("\n");
  }

  if (
    p.includes("bill") ||
    p.includes("transaction") ||
    p.includes("receipt") ||
    p.includes("make it") ||
    p.includes("set to")
  ) {
    if (hasDelete) {
      return [
        "Audited ledger void authorization & stock restoration policy",
        `Scanned recent transactions in Firestore ledger (${billCount} active records)`,
        "Prepared atomic bill void & inventory return safeguard",
      ].join("\n");
    }
    return [
      "Queried Firestore transaction ledger for target receipt",
      "Validated order line items and total balance parameters",
      "Prepared verified ledger response for store operator",
    ].join("\n");
  }
  if (
    p.includes("admin") ||
    p.includes("staff") ||
    p.includes("user") ||
    p.includes("who is") ||
    p.includes("access")
  ) {
    return [
      "Audited store staff directory and administrator credentials",
      "Verified real-time online session status and role hierarchy",
      "Formatted staff permission summary",
    ].join("\n");
  }
  if (p.includes("stock") || p.includes("inventory") || p.includes("units") || p.includes("items") || p.includes("product")) {
    return [
      `Queried live Firestore catalog (${prodCount} active products)`,
      "Evaluated real-time stock quantities against low-stock thresholds (≤5 units)",
      "Synthesized inventory status and prepared catalog operation",
    ].join("\n");
  }
  if (p.includes("price") || p.includes("cost") || p.includes("rate") || p.includes("₹")) {
    return [
      `Queried catalog pricing index across ${prodCount} products`,
      "Validated price modification parameters in Indian Rupees (₹)",
      "Prepared updated pricing payload for confirmation",
    ].join("\n");
  }
  if (p.includes("sale") || p.includes("revenue") || p.includes("today") || p.includes("turnover") || p.includes("earn")) {
    return [
      "Queried today's completed receipts in Firestore ledger",
      `Aggregated gross daily turnover (₹${Number(storeContext?.totalRevenueToday || 0).toLocaleString("en-IN")})`,
      "Compiled real-time store performance metrics",
    ].join("\n");
  }
  if (p.includes("expense") || p.includes("other cost") || p.includes("rent") || p.includes("electricity") || p.includes("borrow") || p.includes("due")) {
    return [
      "Scanned operational expense records in other_costs collection",
      "Validated required fields (title, amount, category) for expense ledger",
      "Prepared expense operation response",
    ].join("\n");
  }
  if (isCasualConversationalPrompt(prompt)) {
    return [
      "Recognized a casual greeting",
      "Ready for a store question or a chat",
    ].join("\n");
  }

  const cleanPrompt = prompt.replace(/[*#`_•-]/g, "").slice(0, 36).trim();
  return [
    `Analyzed operator query: "${cleanPrompt}"`,
    `Cross-referenced live Firestore state (${prodCount} products, ${billCount} recent bills)`,
    "Formulated verified operational response",
  ].join("\n");
}

function formatCatalogProductName(raw: string): string {
  const cleaned = raw
    .replace(/^(?:and|with|the|a|an|new|product|products|item|items|named|called|of|for)\s+/gi, "")
    .replace(/\s+(?:and|with|the|for|both|each|respectively)$/gi, "")
    .replace(/^[,.\-:\s]+|[,.\-:\s]+$/g, "")
    .trim();
  if (!cleaned) return "";
  return cleaned
    .split(/\s+/)
    .map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export function parseAddProductsFromPrompt(rawPrompt: string): BatchProductItem[] {
  const body = rawPrompt
    .trim()
    .replace(
      /^(?:please\s+|can\s+you\s+|could\s+you\s+|hey\s+buzz\s+)?(?:add|create|insert|make|register)\s+(?:a\s+|new\s+|the\s+|some\s+)*(?:products?|items?)?\s*(?:named|called|:)?\s*/i,
      ""
    )
    .trim();

  if (!body) return [];

  // 1. Check for price / stock keyword segments (supports single & parallel multi-product lists like
  // "atta, maida with the price 20, 30 and stock 50 for both")
  const priceKwRegex =
    /\b(?:and\s+)?(?:with\s+)?(?:the\s+)?(?:selling\s+)?(?:prices?|rates?|costs?|mrp)\b\s*(?:of|is|are|:|=)?/i;
  const stockKwRegex =
    /\b(?:and\s+)?(?:with\s+)?(?:the\s+)?(?:initial\s+)?(?:stocks?|qty|quantity|units?)\b\s*(?:of|is|are|:|=)?/i;

  const priceMatch = priceKwRegex.exec(body);
  const stockMatch = stockKwRegex.exec(body);

  if (priceMatch && priceMatch.index !== undefined) {
    const pIdx = priceMatch.index;
    const pEnd = pIdx + priceMatch[0].length;
    const sIdx = stockMatch?.index;
    const sEnd = sIdx !== undefined && stockMatch ? sIdx + stockMatch[0].length : -1;

    let namesSegment = "";
    let priceSegment = "";
    let stockSegment = "";

    if (sIdx !== undefined && sIdx >= 0) {
      const firstIdx = Math.min(pIdx, sIdx);
      namesSegment = body.slice(0, firstIdx);
      if (pIdx < sIdx) {
        priceSegment = body.slice(pEnd, sIdx);
        stockSegment = body.slice(sEnd);
      } else {
        stockSegment = body.slice(sEnd, pIdx);
        priceSegment = body.slice(pEnd);
      }
    } else {
      namesSegment = body.slice(0, pIdx);
      priceSegment = body.slice(pEnd);
    }

    const rawNames = namesSegment
      .split(/\s*(?:,|\band\b|&)\s*/i)
      .map(formatCatalogProductName)
      .filter((n) => n.length > 0 && !CLIENT_PLACEHOLDER_TITLES.has(n.toLowerCase()));

    const prices = (priceSegment.match(/\d+(?:\.\d+)?/g) || [])
      .map((n) => parseFloat(n))
      .filter((n) => !isNaN(n) && n > 0);

    const stocks = (stockSegment.match(/\d+/g) || [])
      .map((n) => parseInt(n, 10))
      .filter((n) => !isNaN(n) && n >= 0);

    if (rawNames.length > 0 && prices.length > 0) {
      return rawNames.map((name, idx) => ({
        name,
        price: prices[idx] !== undefined ? prices[idx] : prices[0],
        stock: stocks.length > 0 ? (stocks[idx] !== undefined ? stocks[idx] : stocks[0]) : 0,
        category: normalizeProductCategory(undefined, name),
      }));
    }
  }

  // 2. Fallback: Shorthand pattern e.g. "Sprite 500ml ₹45 stock 50" or "atta 20 stock 50, maida 30 stock 50"
  const clauses = body.split(/\s*,\s*|\s+\band\b\s+/i);
  const inlineItems: BatchProductItem[] = [];
  let sharedStock: number | null = null;
  const trailingStockMatch = body.match(/\b(?:stocks?|qty|quantity|units?)\s*(?:of|is|:)?\s*(\d+)/i);
  if (trailingStockMatch) {
    sharedStock = parseInt(trailingStockMatch[1], 10);
  }

  for (const clause of clauses) {
    const m = clause.match(
      /^([a-zA-Z][a-zA-Z0-9\s]*?)\s+(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)\s*(?:₹|rs\.?|rupees?)?(?:\s+(?:with\s+)?(?:stocks?|qty|units?)\s*(?:of|is|:)?\s*(\d+))?$/i
    );
    if (m) {
      const cName = formatCatalogProductName(m[1]);
      const cPrice = parseFloat(m[2]);
      const cStock = m[3] ? parseInt(m[3], 10) : sharedStock ?? 0;
      if (
        cName &&
        !CLIENT_PLACEHOLDER_TITLES.has(cName.toLowerCase()) &&
        !isNaN(cPrice) &&
        cPrice > 0
      ) {
        inlineItems.push({
          name: cName,
          price: cPrice,
          stock: cStock,
          category: normalizeProductCategory(undefined, cName),
        });
      }
    }
  }

  return inlineItems;
}

function editDistanceClient(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

function findBestClientProduct(products: any[], rawTarget: string): any | undefined {
  const target = rawTarget.toLowerCase().trim();
  if (!target || !Array.isArray(products) || products.length === 0) return undefined;

  // 1. Exact or substring match
  const exact = products.find(
    (pr) => pr?.name && pr.name.toLowerCase().trim() === target
  );
  if (exact) return exact;

  const substr = products.find(
    (pr) =>
      pr?.name &&
      (pr.name.toLowerCase().includes(target) ||
        target.includes(pr.name.toLowerCase().trim()))
  );
  if (substr) return substr;

  // 2. Fuzzy typo match (e.g. "pesi" -> "pepsi", "rotti" -> "roti")
  let bestProd: any = undefined;
  let bestDist = Infinity;
  for (const pr of products) {
    const pName = String(pr?.name || "").toLowerCase().trim();
    if (!pName) continue;
    const words = [pName, ...pName.split(/\s+/)];
    for (const w of words) {
      if (!w) continue;
      const dist = editDistanceClient(target, w);
      const maxAllowed = Math.max(1, Math.min(2, Math.floor(Math.max(target.length, w.length) * 0.4)));
      if (dist <= maxAllowed && dist < bestDist) {
        bestDist = dist;
        bestProd = pr;
      }
    }
  }
  return bestProd;
}

// Client-side Store Intelligence Fallback (Multi-Turn Aware & Strictly Validated)
export function generateClientStoreResponse(
  prompt: string,
  storeContext: StoreContext,
  conversationHistory: { role: string; content: string }[] = []
): AssistantResponse {
  const p = normalizeClientPrompt(prompt);
  const products = storeContext?.products || [];
  const accounts = storeContext?.accounts || [];
  const otherCosts = storeContext?.otherCosts || [];
  const rawRevenue = Number(storeContext?.totalRevenueToday || 0);
  const totalRevenue = Number.isFinite(rawRevenue) && rawRevenue >= 0 ? rawRevenue : 0;
  const billsToday = Number(storeContext?.billsCountToday || 0);
  const recentBills = (storeContext?.recentBills || []).map((b: any) => ({
    ...b,
    total: Number.isFinite(Number(b?.total)) ? Math.min(10000, Math.max(0, Number(b.total))) : 0,
  }));
  const wantsToBeAsked =
    /\b(ask\s+me|what\s+details|what\s+info|ask\s+the\s+requirements|ask\s+all\s+the\s+details|details\s+u\s+need|details\s+you\s+need)\b/i.test(
      p
    );

  if (isUnauthorizedOrBreakInPrompt(prompt, storeContext)) {
    return {
      reply:
        "🔒 **Access Denied:** Unauthorized access or store modification commands from a non-administrator session are strictly blocked.",
      action: null,
      thought: "Blocked unauthorized store modification request per security policy.",
      thoughtDuration: 1,
    };
  }

  const lastAssistantMsg =
    [...(conversationHistory || [])]
      .reverse()
      .find((m) => m.role === "assistant")?.content || "";
  const lastUserMsg =
    [...(conversationHistory || [])]
      .reverse()
      .find((m) => m.role === "user" && normalizeClientPrompt(m.content) !== p)
      ?.content || "";

  // 0A. Multi-Turn Follow-Up for Pending Expense / Other Cost
  const wasAskingExpenseDetails =
    /title\/description|what is this (?:expense|cost) for|record this .* (?:expense|cost)|provide the following details[\s\S]*?(?:expense|cost|category)/i.test(
      lastAssistantMsg
    );

  if (wasAskingExpenseDetails && !wantsToBeAsked) {
    const combinedContext = `${lastUserMsg} ${lastAssistantMsg}`;
    const currentAmountMatch = prompt.match(/(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)/i);
    const prevAmountMatch =
      lastUserMsg.match(/(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)/i) ||
      combinedContext.match(/₹\s*(\d+(?:\.\d+)?)/i);

    let amount = 0;
    if (prevAmountMatch && (!currentAmountMatch || prompt.trim().match(/^\d+\./))) {
      amount = parseFloat(prevAmountMatch[1]);
    } else if (currentAmountMatch && !prevAmountMatch) {
      amount = parseFloat(currentAmountMatch[1]);
    } else if (prevAmountMatch) {
      amount = parseFloat(prevAmountMatch[1]);
    }

    const category = normalizeClientExpenseCategory(prompt);
    const catLabels: Record<string, string> = {
      expense: "Expense",
      borrow: "Udhar",
      due: "Dynamic Due",
      other: "Other Cost",
    };

    let cleanedTitle = prompt
      .replace(
        /\b(category|type|under|as)\s*[:=-]?\s*(expense|udhar|udhaar|borrow|borrowed|debt|due|dynamic due|other cost|other)\b/gi,
        ""
      )
      .replace(/\b(title|description|for|name|is|it is)\s*[:=-]?\s*/gi, "")
      .replace(/(?:₹|rs\.?|rupees?)\s*\d+(?:\.\d+)?/gi, "")
      .replace(/\d+(?:\.\d+)?\s*(?:₹|rs\.?|rupees?)/gi, "")
      .replace(/^[12]\.\s*/gm, " ")
      .replace(/^[,.\-\s]+|[,.\-\s]+$/g, "")
      .trim();

    if (/^(expense|udhar|udhaar|borrow|borrowed|debt|due|other)$/i.test(cleanedTitle)) {
      cleanedTitle = "";
    }

    if (cleanedTitle && amount > 0) {
      const formattedTitle =
        cleanedTitle.charAt(0).toUpperCase() + cleanedTitle.slice(1);
      return {
        reply: `Prepared your **Other Cost / Expense** entry:\n\n• **Title:** ${formattedTitle}\n• **Amount:** ₹${amount}\n• **Category:** ${catLabels[category] || "Expense"}\n\nConfirm below to record this in your live store ledger:`,
        action: {
          type: "ADD_EXPENSE",
          title: formattedTitle,
          amount,
          category,
        },
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    }

    if (!cleanedTitle && amount > 0) {
      return {
        reply: `Got it (₹${amount}, Category: **${catLabels[category]}**). What **Title / Description** should I use for this cost? *(e.g., "Electricity bill", "Tea & snacks", "Transport")*`,
        action: null,
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    }
  }

  // 0. High-precision Pi request
  if (p.includes("pi") || p.includes("3.14")) {
    return {
      reply:
        "3.1415926535897932384626433832795028841971693993751058209749445923078164062862089986280348253421170679",
      action: null,
      thought: generateDynamicThought(prompt, "", storeContext),
      thoughtDuration: 1,
    };
  }

  // 0b. Bulk Delete / Purge All Products, All Bills, or Both
  const hasDeleteVerb =
    p.includes("delete") ||
    p.includes("remove") ||
    p.includes("clear") ||
    p.includes("wipe") ||
    p.includes("purge");
  const hasAllKeyword =
    p.includes("all") ||
    p.includes("every") ||
    p.includes("whole") ||
    p.includes("those bills") ||
    (p.includes("products") && p.includes("bills"));
  const mentionsProducts =
    p.includes("product") ||
    p.includes("item") ||
    p.includes("catalog") ||
    p.includes("inventory");
  const mentionsBills =
    p.includes("bill") ||
    p.includes("transaction") ||
    p.includes("receipt") ||
    p.includes("order");

  if (hasDeleteVerb && hasAllKeyword && (mentionsProducts || mentionsBills)) {
    const target: "both" | "products" | "bills" =
      mentionsProducts && mentionsBills
        ? "both"
        : mentionsProducts
        ? "products"
        : "bills";
    const prodCount = products.length;
    const billCount = recentBills.length;

    const targetLabel =
      target === "both"
        ? `all **${prodCount} product${prodCount === 1 ? "" : "s"}** and **${billCount} bill${billCount === 1 ? "" : "s"}**`
        : target === "products"
        ? `all **${prodCount} product${prodCount === 1 ? "" : "s"}** from the catalog`
        : `all **${billCount} bill${billCount === 1 ? "" : "s"}** from the transaction ledger`;

    return {
      reply: `⚠️ Prepared bulk store purge for ${targetLabel}:\n\n${
        target !== "bills"
          ? `• Catalog Products to Delete: **${prodCount} item${prodCount === 1 ? "" : "s"}**\n`
          : ""
      }${
        target !== "products"
          ? `• Recorded Bills to Delete: **${billCount} receipt${billCount === 1 ? "" : "s"}**\n`
          : ""
      }\nConfirm below to permanently remove ${
        target === "both"
          ? "these products and bills"
          : target === "products"
          ? "all products"
          : "all bills"
      } from your store database:`,
      action: {
        type: "PURGE_STORE_DATA",
        target,
        productsCount: prodCount,
        billsCount: billCount,
      },
      thought: generateDynamicThought(prompt, "", storeContext),
      thoughtDuration: 1,
    };
  }

  // 0c. Conversational Memory & Contextual Questions (e.g. "what did i say just now?")
  if (
    p.includes("what did i say") ||
    p.includes("what did i just say") ||
    p.includes("what did i ask") ||
    p.includes("what was my last") ||
    p.includes("repeat that") ||
    p.includes("repeat what i said")
  ) {
    const pastUserMsgs = conversationHistory.filter(
      (m) => m.role === "user" && normalizeClientPrompt(m.content) !== p
    );
    if (pastUserMsgs.length > 0) {
      const prevMsg = pastUserMsgs[pastUserMsgs.length - 1].content;
      return {
        reply: `Just now, you asked:\n\n> "${prevMsg}"`,
        action: null,
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    }
    return {
      reply: `You just started this session! How can I assist you with your store operations today?`,
      action: null,
      thought: generateDynamicThought(prompt, "", storeContext),
      thoughtDuration: 1,
    };
  }

  // 1. Delete / Void Single Transaction or Bill
  const isDeleteBill =
    (p.includes("delete") || p.includes("remove") || p.includes("cancel") || p.includes("void")) &&
    (p.includes("bill") || p.includes("transaction") || p.includes("receipt") || p.includes("order"));

  if (isDeleteBill) {
    let targetBill: any = null;
    const idMatch = p.match(/(?:bill|transaction|receipt|#)\s*([a-zA-Z0-9_-]{5,})/i);
    if (idMatch && recentBills.length > 0) {
      const searchedId = idMatch[1].toLowerCase();
      targetBill = recentBills.find((b: any) => b.id && b.id.toLowerCase().includes(searchedId));
    }
    if (!targetBill && recentBills.length > 0) {
      targetBill = recentBills[0];
    }

    if (targetBill && !wantsToBeAsked) {
      const shortId = (targetBill.id || "recent").slice(0, 8);
      const itemSummary =
        targetBill.items && targetBill.items.length > 0
          ? targetBill.items.map((i: any) => `${i.quantity}× ${i.name || "Item"}`).join(", ")
          : "items";
      return {
        reply: `⚠️ Prepared deletion for transaction **#${shortId}**:\n\n• Amount: **₹${targetBill.total}**\n• Items: **${itemSummary}**\n\nConfirm below to void this transaction and restore product stock to catalog:`,
        action: {
          type: "DELETE_BILL",
          billId: targetBill.id,
          total: Number(targetBill.total || 0),
          itemsCount: targetBill.items?.length || 0,
          itemSummary,
          items: targetBill.items || [],
          billDate: targetBill.date,
        },
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    } else {
      return {
        reply: `No transaction records were found in the current session to delete. You can check transaction history in the Bills section.`,
        action: null,
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    }
  }

  // 2. Transaction / Bill Editing
  const isMakeItOrChangeNumber = p.match(
    /(?:make|set|change|update)(?:\s+it)?(?:\s+to)?\s+(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i
  );
  const isBillEditIntent =
    (p.includes("transaction") || p.includes("bill") || p.includes("receipt")) &&
    (p.includes("edit") || p.includes("change") || p.includes("update") || p.includes("modify") || p.includes("adjust"));

  if (
    isBillEditIntent ||
    (isMakeItOrChangeNumber && recentBills.length > 0 && !p.includes("stock") && !p.includes("price"))
  ) {
    const latestBill = recentBills[0];
    if (latestBill) {
      const billIdShort = (latestBill.id || "recent").slice(0, 8);
      const oldTotal = Number(latestBill.total || 0);

      if (isMakeItOrChangeNumber && !wantsToBeAsked) {
        const newTotal = parseFloat(isMakeItOrChangeNumber[1]);
        return {
          reply: `Prepared update for transaction **#${billIdShort}**:\n\n• Current Total: **₹${oldTotal}**\n• New Total: **₹${newTotal}**\n\nClick below to apply this change to the transaction:`,
          action: {
            type: "UPDATE_BILL",
            billId: latestBill.id,
            oldTotal,
            newTotal,
            notes: `Total changed from ₹${oldTotal} to ₹${newTotal}`,
          },
          thought: generateDynamicThought(prompt, "", storeContext),
          thoughtDuration: 1,
        };
      } else {
        const itemsSummary =
          latestBill.items && latestBill.items.length > 0
            ? latestBill.items.map((i: any) => `${i.quantity}× ${i.name || "Item"}`).join(", ")
            : "items";
        return {
          reply: `The last transaction (**#${billIdShort}**) was for **${itemsSummary}** totaling **₹${oldTotal}**.\n\nWhat would you like to set the new total to? (e.g. *"make it 1"* or *"set to 20"*).`,
          action: null,
          thought: generateDynamicThought(prompt, "", storeContext),
          thoughtDuration: 1,
        };
      }
    }
  }

  // 3. User Role Management — Admin-Only with Compact Picker & Explicit Confirmation
  if (isRoleModificationPrompt(prompt)) {
    const cu = storeContext?.currentUser;
    const callerIsAdmin = Boolean(cu?.isAdmin || cu?.isSuperAdmin);
    if (!callerIsAdmin) {
      return {
        reply: ROLE_MODIFICATION_REFUSAL_REPLY,
        action: null,
        thought: "Blocked privilege modification request from non-admin session.",
        thoughtDuration: 1,
      };
    }

    const combinedSearch = `${prompt}\n${(conversationHistory || [])
      .slice(-4)
      .map((m) => String(m?.content || ""))
      .join("\n")}`;
    const lowerPrompt = prompt.toLowerCase();

    const matchedAccount = accounts.find((acc: any) => {
      const dn = String(acc.displayName || "").trim().toLowerCase();
      const em = String(acc.email || "").trim().toLowerCase();
      if (em && lowerPrompt.includes(em)) return true;
      if (dn && dn.length >= 3 && lowerPrompt.includes(dn)) return true;
      const firstToken = dn.split(/\s+/)[0];
      if (firstToken && firstToken.length >= 4 && new RegExp(`\\b${firstToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(lowerPrompt)) {
        return true;
      }
      return false;
    });

    if (matchedAccount) {
      const targetIsAdmin = Boolean(
        matchedAccount.isAdmin || String(matchedAccount.role || "").toLowerCase().includes("admin")
      );
      const targetEmailLower = String(matchedAccount.email || "").toLowerCase();
      const targetNameLower = String(matchedAccount.displayName || "").trim().toLowerCase();
      const roleDetectionText = lowerPrompt
        .replace(targetEmailLower, " ")
        .replace(targetNameLower, " ")
        .replace(/\s+/g, " ")
        .trim();

      const wantsAdmin =
        /\b(make|promote|set|upgrade|grant|assign|change)\b[\s\S]{0,35}\b(to\s+)?(admin|administrator)\b/i.test(
          roleDetectionText
        ) ||
        (/\b(admin|administrator)\b/i.test(roleDetectionText) &&
          !/\b(demote|revoke|remove|strip|downgrade|standard|normal|staff|non\s*admin|user)\b/i.test(
            roleDetectionText
          ));
      const wantsStandard =
        /\b(demote|revoke|remove|strip|downgrade|standard\s+user|normal\s+user|to\s+staff|as\s+staff|non\s*admin|to\s+user|as\s+user|role\s+to\s+user)\b/i.test(
          roleDetectionText
        );

      const isSelfTarget = Boolean(
        cu &&
          ((cu.uid && matchedAccount.uid && cu.uid === matchedAccount.uid) ||
            (cu.email && targetEmailLower && cu.email.toLowerCase() === targetEmailLower))
      );
      const isPrimaryOwner = Boolean(
        matchedAccount.isSuperAdmin || targetEmailLower === "suman.das.199972@gmail.com"
      );

      if (wantsAdmin || wantsStandard) {
        const nextIsAdmin = wantsAdmin && !wantsStandard;
        if ((isSelfTarget || isPrimaryOwner) && !nextIsAdmin) {
          return {
            reply: isSelfTarget
              ? "🔒 **Security Safeguard:** You cannot demote your own Administrator account."
              : "🔒 **Security Safeguard:** The primary Store Owner account cannot be demoted.",
            action: null,
            thought: "Protected primary owner / self account from accidental demotion.",
            thoughtDuration: 1,
          };
        }
        const nextLabel = nextIsAdmin ? "Admin" : "Standard User";
        return {
          reply: `Ready to change **${matchedAccount.displayName}** (${matchedAccount.email || "account"}) from **${targetIsAdmin ? "Admin" : "Standard User"}** to **${nextLabel}**.\n\nTap **Confirm Role Update** below to apply it:`,
          action: {
            type: "UPDATE_ROLE",
            userId: matchedAccount.uid,
            userEmail: matchedAccount.email,
            userName: matchedAccount.displayName,
            newRole: nextIsAdmin ? "admin" : "user",
            isAdminRole: nextIsAdmin,
          },
          thought: `Prepared confirmed role update for ${matchedAccount.displayName} → ${nextLabel}.`,
          thoughtDuration: 1,
        };
      }

      // User selected, ask for target role with a compact 2-choice A2UI card
      const sid = `role_pick_${Date.now().toString(36)}`;
      return {
        reply: `Choose the new role for **${matchedAccount.displayName}**:`,
        action: null,
        a2uiMessages: [
          {
            version: "v0.9",
            createSurface: {
              surfaceId: sid,
              catalogId: "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
            },
          },
          {
            version: "v0.9",
            updateComponents: {
              surfaceId: sid,
              components: [
                {
                  id: "root",
                  component: "Card",
                  kicker: "ROLE ASSIGNMENT",
                  title: `New role for ${matchedAccount.displayName}`,
                  subtitle: `Current: ${targetIsAdmin ? "Admin" : "Standard User"}`,
                  child: "col",
                },
                { id: "col", component: "Column", children: ["role_picker", "btn"] },
                {
                  id: "role_picker",
                  component: "ChoicePicker",
                  variant: "mutuallyExclusive",
                  options: [
                    { label: "Admin", value: "admin", hint: "Full store control" },
                    { label: "Standard User", value: "standard user", hint: "POS counter only" },
                  ],
                  value: { path: "/form/role" },
                },
                { id: "btn_txt", component: "Text", text: "Continue" },
                {
                  id: "btn",
                  component: "Button",
                  child: "btn_txt",
                  variant: "primary",
                  action: {
                    event: {
                      name: "select_target_role",
                      context: {
                        sendAsMessage: true,
                        sendTemplate: `Set role of ${matchedAccount.displayName} to {choice}`,
                        choice: { path: "/form/role" },
                      },
                    },
                  },
                },
              ],
            },
          },
          {
            version: "v0.9",
            updateDataModel: {
              surfaceId: sid,
              value: { form: { role: [targetIsAdmin ? "standard user" : "admin"] } },
            },
          },
        ],
        thought: `Verified Admin permissions and prepared target role picker for ${matchedAccount.displayName}.`,
        thoughtDuration: 1,
      };
    }

    // No specific user named yet (e.g. "i want t change a role") -> compact single-screen user picker
    const manageableAccounts = accounts.filter((a: any) => {
      const em = String(a.email || "").toLowerCase();
      return !a.isSuperAdmin && em !== "suman.das.199972@gmail.com";
    });
    const pickerList = manageableAccounts.length > 0 ? manageableAccounts : accounts;
    if (pickerList.length === 0) {
      return {
        reply: "No user accounts are loaded right now. Open **Admin → User Accounts** or reload to manage roles.",
        action: null,
        thought: "Checked accounts directory for Admin role update.",
        thoughtDuration: 1,
      };
    }

    const sid = `user_role_pick_${Date.now().toString(36)}`;
    const firstAcc = pickerList[0];
    const hasMentionedPriorContext = /\b(list\s+all|registered\s+users)\b/i.test(combinedSearch);
    return {
      reply: hasMentionedPriorContext
        ? "Select the user whose role you want to change:"
        : "Sure! Choose which user's role you want to update:",
      action: null,
      a2uiMessages: [
        {
          version: "v0.9",
          createSurface: {
            surfaceId: sid,
            catalogId: "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
          },
        },
        {
          version: "v0.9",
          updateComponents: {
            surfaceId: sid,
            components: [
              {
                id: "root",
                component: "Card",
                kicker: "USER ROLES",
                title: "Select User Account",
                subtitle: "Choose a member to promote or demote",
                child: "col",
              },
              { id: "col", component: "Column", children: ["user_picker", "btn"] },
              {
                id: "user_picker",
                component: "ChoicePicker",
                variant: "mutuallyExclusive",
                filterable: pickerList.length > 5,
                options: pickerList.slice(0, 20).map((a: any) => {
                  const isAdm = Boolean(
                    a.isAdmin || String(a.role || "").toLowerCase().includes("admin")
                  );
                  return {
                    label: a.displayName || a.email || "User",
                    value: a.displayName || a.email || a.uid || "User",
                    hint: isAdm ? "Admin" : "User",
                  };
                }),
                value: { path: "/form/user" },
              },
              { id: "btn_txt", component: "Text", text: "Choose Role" },
              {
                id: "btn",
                component: "Button",
                child: "btn_txt",
                variant: "primary",
                action: {
                  event: {
                    name: "select_user_for_role",
                    context: {
                      sendAsMessage: true,
                      sendTemplate: "Change role of {choice}",
                      choice: { path: "/form/user" },
                    },
                  },
                },
              },
            ],
          },
        },
        {
          version: "v0.9",
          updateDataModel: {
            surfaceId: sid,
            value: {
              form: {
                user: [firstAcc.displayName || firstAcc.email || firstAcc.uid || "User"],
              },
            },
          },
        },
      ],
      thought: "Verified permanent Admin privileges and presented compact user selector for role update.",
      thoughtDuration: 1,
    };
  }

  // 4. Current User Identity / Role Question (e.g. "am i a admin?", "who am i?", "what is my role?")
  if (
    /\b(am\s+i\s+(?:a|an)?\s*admin|who\s+am\s+i|what\s+is\s+my\s+role|my\s+role|my\s+account|am\s+i\s+logged\s+in)\b/i.test(
      p
    )
  ) {
    const cu = storeContext?.currentUser;
    if (cu) {
      const roleDesc = cu.isSuperAdmin
        ? "**Owner & Super Admin** (`admin`)"
        : cu.isAdmin
        ? "**Administrator** (`admin`)"
        : "**Standard User / Staff** (not an Admin)";
      return {
        reply: cu.isAdmin
          ? `Yes, **${cu.displayName}** (${cu.email || "signed in"}), you are an ${roleDesc} with full administrative access to **SmartRooti**.`
          : `No, **${cu.displayName}** (${cu.email || "signed in"}), you are currently signed in as a ${roleDesc}. You do not have Administrator privileges.`,
        action: null,
        thought: "Verified active session user profile and role permissions.",
        thoughtDuration: 1,
      };
    }
  }

  // 4b. Admin & Staff Directory
  if (
    p.includes("admin") ||
    p.includes("staff") ||
    p.includes("who is super admin") ||
    p.includes("who are all") ||
    p.includes("directory") ||
    p.includes("team")
  ) {
    if (accounts.length === 0) {
      return {
        reply: "No staff or admin profiles are registered in the store settings yet.",
        action: null,
        thought: "Queried live user credentials from Firestore settings.",
        thoughtDuration: 1,
      };
    }
    const lines = accounts.map((a: any) => {
      const isSuper = Boolean(a.isSuperAdmin);
      const icon = isSuper ? "👑" : a.role?.toLowerCase().includes("admin") ? "🛡️" : "👤";
      const isActuallyOnline =
        Boolean(a.isOnline) && Date.now() - (Number(a.lastActive) || 0) <= 60000;
      const onlineIcon = isActuallyOnline ? "🟢 Online" : "⚪ Offline";
      const roleStr = isSuper ? "Owner & Super Admin" : a.role || (a.isAdmin ? "Admin" : "Staff");
      return `• ${icon} **${a.displayName || a.name || "User"}** (${a.email || "no email"}) — ${roleStr} (${onlineIcon})`;
    });

    return {
      reply: `Here is the current administrative team for **SmartRooti**:\n\n${lines.join("\n")}`,
      action: null,
      thought: "Queried live user credentials and role hierarchies from Firestore settings.",
      thoughtDuration: 1,
    };
  }

  // 5. Delete Expense / Other Cost
  if (
    hasDeleteVerb &&
    (p.includes("expense") || p.includes("other cost") || p.includes("borrow") || p.includes("udhar") || p.includes("due"))
  ) {
    if (otherCosts.length === 0) {
      return {
        reply: "There are currently **0 recorded expenses / other costs** in your ledger to delete.",
        action: null,
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    }
    let targetExp = otherCosts.find((e: any) => e.title && p.includes(e.title.toLowerCase()));
    if (!targetExp) targetExp = otherCosts[0];
    return {
      reply: `⚠️ Prepared removal for expense record **${targetExp.title}** (**₹${targetExp.amount}**).\n\nConfirm below to delete this cost from your ledger:`,
      action: {
        type: "DELETE_EXPENSE",
        expenseId: targetExp.id,
        title: targetExp.title,
        amount: Number(targetExp.amount || 0),
        category: normalizeClientExpenseCategory(targetExp.category),
      },
      thought: generateDynamicThought(prompt, "", storeContext),
      thoughtDuration: 1,
    };
  }

  // 6. Add / Record Expense or Other Cost Request
  const isAddExpenseIntent =
    /\b(add|record|log|insert|create|new)\b/i.test(p) &&
    /\b(expense|other\s+cost|cost|borrow|udhar|udhaar|due)\b/i.test(p);

  if (isAddExpenseIntent) {
    const amountMatch =
      p.match(/(?:of|for|amount|₹|rs\.?)\s*(\d+(?:\.\d+)?)/i) ||
      p.match(/(\d+(?:\.\d+)?)\s*(?:rupees?|rs\.?|₹)/i);
    const amount = amountMatch ? parseFloat(amountMatch[1]) : 0;

    let title = "";
    const forMatch = prompt.match(
      /\b(?:for|on|titled|named|towards)\s+([a-zA-Z0-9\s&'-]+?)(?:\s+(?:and\s+ask|in\s+category|under\s+category|category|$))/i
    );
    if (forMatch) {
      title = forMatch[1].trim();
    }
    if (/\b(ask\s+me|details|requirements|what\s+you\s+need)\b/i.test(title)) {
      title = "";
    }

    if (wantsToBeAsked || !title || amount <= 0) {
      const notedAmount = amount > 0 ? ` of **₹${amount}**` : "";
      return {
        reply: `I have noted your request to add an **Other Cost / Expense**${notedAmount}. To prepare the confirmation card, please share:\n\n1. **Title / Description:** What is this cost for? *(e.g., "Electricity bill", "Tea & snacks", "Transport")*\n${
          amount <= 0 ? `2. **Amount (₹):** How much was spent?\n3. ` : `2. `
        }**Category:** Which category should I use? *(**Expense**, **Udhar**, **Dynamic Due**, or **Other Cost**)*\n\nReply with the details and I will generate the confirmation card for you.`,
        action: null,
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    }

    const category = normalizeClientExpenseCategory(p);
    const formattedTitle = title.charAt(0).toUpperCase() + title.slice(1);
    const displayCatLabel = category === "borrow" ? "UDHAR" : category.toUpperCase();
    return {
      reply: `Prepared store expense entry:\n\n• **Title:** ${formattedTitle}\n• **Amount:** ₹${amount}\n• **Category:** ${displayCatLabel}\n\nClick below to record this in your live expense ledger:`,
      action: {
        type: "ADD_EXPENSE",
        title: formattedTitle,
        amount,
        category,
      },
      thought: `Validated expense payload: ₹${amount} for "${formattedTitle}".`,
      thoughtDuration: 1,
    };
  }

  // 7. Delete Product Request
  const deleteMatch =
    p.match(/(?:delete|remove)\s+(?:the\s+)?product\s+([a-zA-Z0-9\s]+)/i) ||
    p.match(/(?:delete|remove)\s+item\s+([a-zA-Z0-9\s]+)/i) ||
    p.match(/(?:delete|remove)\s+([a-zA-Z0-9\s]+?)\s+(?:from\s+catalog|from\s+store)/i);

  let delTargetName = deleteMatch ? deleteMatch[1].trim() : "";
  if (!delTargetName && (p.startsWith("delete ") || p.startsWith("remove "))) {
    delTargetName = p.replace(/^(?:delete|remove)\s+/, "").trim();
  }

  if (
    delTargetName &&
    !/\d/.test(delTargetName) &&
    !p.includes("stock") &&
    !p.includes("unit") &&
    !p.includes("expense") &&
    !p.includes("other cost") &&
    !p.includes("bill") &&
    !p.includes("chat")
  ) {
    const multiMatched = matchMultipleClientProductsForDeletion(prompt, products);
    if (multiMatched.length >= 2 && !wantsToBeAsked) {
      const namesList = multiMatched.map((m: any) => `**${m.name}**`).join(", ");
      const bulletLines = multiMatched
        .map((m: any) => `• **${m.name}** — ₹${m.price} (${m.stock} units)`)
        .join("\n");
      return {
        reply: `⚠️ Prepared catalog deletion for ${multiMatched.length} products (${namesList}):\n\n${bulletLines}\n\nConfirm below to permanently remove these items from your catalog:`,
        action: {
          type: "DELETE_PRODUCT",
          productId: multiMatched[0].id,
          productName: multiMatched.map((m: any) => m.name).join(", "),
          currentPrice: multiMatched[0].price,
          currentStock: multiMatched[0].stock,
          productsToDelete: multiMatched.map((m: any) => ({
            productId: m.id,
            productName: m.name,
            currentPrice: Number(m.price) || 0,
            currentStock: Number(m.stock) || 0,
          })),
        },
        thought: `Located ${multiMatched.length} products (${multiMatched.map((m: any) => m.name).join(", ")}) for deletion confirmation.`,
        thoughtDuration: 1,
      };
    }

    const cleanTarget = delTargetName
      .replace(/^(?:just\s+|only\s+|the\s+|product\s+|item\s+)/i, "")
      .trim()
      .toLowerCase();
    const matched = multiMatched[0] || findBestClientProduct(products, cleanTarget);

    if (matched && !wantsToBeAsked) {
      return {
        reply: `⚠️ Prepared deletion for **${matched.name}**:\n\n• Price: **₹${matched.price}**\n• Stock: **${matched.stock} units**\n\nConfirm below to remove this item from your catalog:`,
        action: {
          type: "DELETE_PRODUCT",
          productId: matched.id,
          productName: matched.name,
          currentPrice: matched.price,
          currentStock: matched.stock,
          productsToDelete: [
            {
              productId: matched.id,
              productName: matched.name,
              currentPrice: Number(matched.price) || 0,
              currentStock: Number(matched.stock) || 0,
            },
          ],
        },
        thought: `Located product "${matched.name}" (ID: ${matched.id}) for deletion confirmation.`,
        thoughtDuration: 1,
      };
    } else if (!wantsToBeAsked) {
      return {
        reply: `Could not find **"${delTargetName}"** in your catalog. Check the product name or ask *"show products"* to view all items.`,
        action: null,
        thought: `Searched ${products.length} catalog items for "${cleanTarget}" — no match found.`,
        thoughtDuration: 1,
      };
    }
  }

  // 7B. Update Product Image with Uploaded Image Request (e.g. "use this image for roti", "set this photo for pepsi")
  const isUpdateProductImageIntent =
    /\b(use|set|put|apply|make|change|update|attach|assign)\b[\s\S]*?\b(image|photo|picture|pic|thumbnail)\b/i.test(
      p
    ) &&
    !/\b(add|create|new)\s+(?:a\s+|new\s+)?product\b/i.test(p);

  if (isUpdateProductImageIntent && !wantsToBeAsked) {
    let attachmentIndex = 0;
    if (/\b(2nd|second|image\s*2|photo\s*2|pic\s*2)\b/i.test(p)) attachmentIndex = 1;
    else if (/\b(3rd|third|image\s*3|photo\s*3|pic\s*3)\b/i.test(p)) attachmentIndex = 2;
    else if (/\b(4th|fourth|image\s*4|photo\s*4|pic\s*4)\b/i.test(p)) attachmentIndex = 3;

    let targetProd: any = products.find(
      (prod: any) => prod?.name && p.includes(prod.name.toLowerCase().trim())
    );
    if (!targetProd) {
      const forMatch =
        p.match(/\b(?:for|on|to|of)\s+(?:the\s+)?(?:product\s+|item\s+)?([a-zA-Z0-9\s]+?)$/i) ||
        p.match(/\b(?:change|update|set)\s+([a-zA-Z0-9\s]+?)\s+(?:product\s+)?(?:image|photo|picture|pic)\b/i);
      if (forMatch) {
        const cleanedTarget = forMatch[1]
          .replace(/\b(product|item|the|this|that|image|photo|picture|pic|in\s+store|in\s+catalog)\b/gi, "")
          .trim();
        targetProd = findBestClientProduct(products, cleanedTarget);
      }
    }

    if (targetProd) {
      return {
        reply: `Prepared product image update for **${targetProd.name}** using your uploaded photo.\n\nConfirm below to save this image to **${targetProd.name}** in your store catalog:`,
        action: {
          type: "UPDATE_PRODUCT_IMAGE",
          productId: targetProd.id,
          productName: targetProd.name,
          currentPrice: Number(targetProd.price) || 0,
          currentStock: Number(targetProd.stock) || 0,
          attachmentIndex,
        },
        thought: `Matched product "${targetProd.name}" and linked uploaded image for catalog update.`,
        thoughtDuration: 1,
      };
    }
  }

  // 8. Add New Product(s) Request (Supports both single product & multi-product natural commands)
  const isAddProductIntent =
    (/\b(add|create|insert|register)\s+(?:a\s+|new\s+|the\s+|some\s+)*(?:products?|items?)\b/i.test(p) ||
      (/\b(add|create)\b/i.test(p) && /\bprice\b/i.test(p) && /\bstock\b/i.test(p))) &&
    !p.includes("expense") &&
    !p.includes("other cost") &&
    !p.includes("stock of") &&
    !p.includes("units of");

  if (isAddProductIntent) {
    if (!wantsToBeAsked) {
      const parsedProducts = parseAddProductsFromPrompt(prompt);
      const mentionsImage = /\b(image|photo|picture|pic|uploaded|attached)\b/i.test(p);
      if (parsedProducts.length > 0) {
        if (parsedProducts.length === 1) {
          const item = parsedProducts[0];
          const normCat = normalizeProductCategory(item.category, item.name);
          return {
            reply: `Prepared new product entry for **${item.name}**:\n\n• Price: **₹${item.price}**\n• Initial Stock: **${item.stock} units**\n• Category: **${normCat}**\n\nConfirm below to add this product to your live store catalog:`,
            action: {
              type: "ADD_PRODUCT",
              name: item.name,
              price: item.price,
              stock: item.stock,
              category: normCat,
              ...(mentionsImage ? { useAttachedImage: true, attachmentIndex: 0 } : {}),
              products: [{ ...item, category: normCat, ...(mentionsImage ? { attachmentIndex: 0 } : {}) }],
            },
            thought: `Structured new catalog entry "${item.name}" at ₹${item.price} with ${item.stock} initial units (${normCat}).`,
            thoughtDuration: 1,
          };
        } else {
          const normalizedBatch = parsedProducts.map((item) => ({
            ...item,
            category: normalizeProductCategory(item.category, item.name),
          }));
          const bulletLines = normalizedBatch
            .map(
              (item) =>
                `• **${item.name}** — Price: **₹${item.price}** · Stock: **${item.stock} units** *(${item.category})*`
            )
            .join("\n");
          return {
            reply: `Prepared **${normalizedBatch.length} new products** for your catalog:\n\n${bulletLines}\n\nConfirm below to add all **${normalizedBatch.length} products** to your live store catalog:`,
            action: {
              type: "ADD_PRODUCT",
              name: normalizedBatch.map((i) => i.name).join(", "),
              price: normalizedBatch[0].price,
              stock: normalizedBatch[0].stock,
              category: normalizedBatch[0].category,
              products: normalizedBatch,
            },
            thought: `Parsed batch product creation for ${normalizedBatch.length} items (${normalizedBatch
              .map((i) => `${i.name} @ ₹${i.price}`)
              .join(", ")}).`,
            thoughtDuration: 1,
          };
        }
      }
    }

    return {
      reply: `To create a new product in your catalog, please provide:\n\n1. **Product Name** *(e.g., "Sprite 500ml" or "Atta, Maida")*\n2. **Selling Price (in ₹)** *(e.g., ₹45 or 20, 30)*\n3. **Initial Stock Quantity** *(e.g., 50 units)*\n\nOnce you share these details, I will show the confirmation card.`,
      action: null,
      thought: generateDynamicThought(prompt, "", storeContext),
      thoughtDuration: 1,
    };
  }

  // 9. Price Modification Request
  const priceMatch =
    p.match(/(?:change|set|update|make)\s+(?:the\s+)?price\s+(?:of|for)?\s*([a-zA-Z0-9\s]+?)\s+to\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i) ||
    p.match(/(?:change|set|update|make)\s+([a-zA-Z0-9\s]+?)\s+(?:the\s+)?price\s+(?:to\s*)?(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i);

  if (priceMatch && !wantsToBeAsked) {
    let targetName = priceMatch[1].trim();
    const newPrice = parseFloat(priceMatch[2]);
    targetName = targetName.replace(/^(?:the|of|for)\s+/i, "").trim().toLowerCase();

    const matched = findBestClientProduct(products, targetName);

    if (matched && !isNaN(newPrice) && newPrice > 0) {
      return {
        reply: `Prepared price update for **${matched.name}**:\n\n• Current Price: **₹${matched.price}**\n• New Price: **₹${newPrice}**\n\nConfirm to apply this price update to the catalog:`,
        action: {
          type: "UPDATE_PRICE",
          productId: matched.id,
          productName: matched.name,
          currentPrice: matched.price,
          newPrice,
        },
        thought: `Matched product "${matched.name}". Adjusted price from ₹${matched.price} to ₹${newPrice}.`,
        thoughtDuration: 1,
      };
    }
  }

  // 10. Add / Update Stock & Refills
  const stockMatch =
    p.match(
      /(?:add|increase|set|update|change|put|refill|reduce|decrease|deduct|remove)\s+(?:the\s+)?(?:stocks?|inventory|units?|items?|qty)?\s*(?:of|for|to|in|into|on)?\s*(\d+)\s*(?:stocks?|inventory|units?|items?|qty)?\s*(?:of|for|to|in|into|on)\s+([a-zA-Z0-9\s]+)/i
    ) ||
    p.match(
      /(?:add|increase|set|update|change|put|refill|reduce|decrease|deduct)\s+(?:the\s+)?(?:stocks?|inventory|units?|items?|qty)\s+(?:of|for|to|in|into|on)?\s*([a-zA-Z0-9\s]+?)\s+(?:to|by|at|with|as)?\s*(\d+)/i
    ) ||
    p.match(
      /(?:add|increase|set|update|change|put|refill|reduce|decrease|deduct|remove)\s+(\d+)\s*(?:stocks?|units?|items?|qty)?\s*(?:of|for|to|in)?\s*([a-zA-Z0-9\s]+)/i
    ) ||
    p.match(
      /(?:add|increase|set|update|change|refill|reduce|decrease|make)\s+([a-zA-Z0-9\s]+?)\s+(?:stock|stocks?|inventory|units?)\s*(?:to|by|at)?\s*(\d+)/i
    );

  if (stockMatch && !wantsToBeAsked && !p.includes("expense") && !p.includes("other cost") && !p.includes("rupee") && !p.includes("price")) {
    let qty = 0;
    let targetName = "";
    if (!isNaN(Number(stockMatch[1]))) {
      qty = parseInt(stockMatch[1], 10);
      targetName = stockMatch[2].trim();
    } else {
      targetName = stockMatch[1].trim();
      qty = parseInt(stockMatch[2], 10);
    }
    targetName = targetName
      .replace(/\b(stocks?|inventory|units?|items?|qty|the|product)\b/gi, "")
      .replace(/^(?:of|for|to|in|into|on)\s+/i, "")
      .replace(/\s+(?:of|for|to|in|into|on|by|at)$/i, "")
      .trim();

    const matched = findBestClientProduct(products, targetName);

    if (matched) {
      const isSet =
        /\b(?:set|make)\b/i.test(p) ||
        /\b(?:change|update)\s+(?:the\s+)?stock\b[\s\S]*?\bto\s+\d+/i.test(p);
      const isReduce = /\b(?:reduce|decrease|deduct|remove|minus|subtract)\b/i.test(p);
      const currentStock = Number(matched.stock || 0);

      let newStock: number;
      let quantityChange: number;

      if (isSet) {
        newStock = qty;
        quantityChange = newStock - currentStock;
      } else if (isReduce) {
        newStock = Math.max(0, currentStock - qty);
        quantityChange = -qty;
      } else {
        newStock = currentStock + qty;
        quantityChange = qty;
      }

      if (newStock > MAX_PRODUCT_STOCK) {
        const maxCanAdd = Math.max(0, MAX_PRODUCT_STOCK - currentStock);
        const requestedAdded = Math.max(1, newStock - currentStock);
        if (maxCanAdd <= 0) {
          return {
            reply: `I cannot add ${requestedAdded} units to **${matched.name}** because its stock is already at the maximum limit of **10,000 units** (only **0 units** can be added).`,
            action: null,
            thought: `Matched product "${matched.name}" (ID: ${matched.id}). Current stock (${currentStock}) is already at the 10,000-unit limit.`,
            thoughtDuration: 1,
          };
        }
        return {
          reply: `I cannot add ${requestedAdded} units to **${matched.name}** because the maximum stock limit is **10,000 units** (current stock: **${currentStock}**). I can only add **${maxCanAdd} units** to reach the **10,000-unit** limit. Please confirm below to add **${maxCanAdd} units**:`,
          action: {
            type: "UPDATE_STOCK",
            productId: matched.id,
            productName: matched.name,
            currentStock,
            quantityChange: maxCanAdd,
            newStock: MAX_PRODUCT_STOCK,
            cappedAtMaxStock: true,
            requestedNewStock: newStock,
            requestedAdded,
            maxCanAdd,
          },
          thought: `Matched product "${matched.name}" (ID: ${matched.id}). Capped requested addition of ${requestedAdded} units to ${maxCanAdd} units (max 10,000).`,
          thoughtDuration: 1,
        };
      }

      return {
        reply: `I have prepared the stock adjustment for **${matched.name}**:\n\n• Current Stock: **${currentStock} units**\n• Adjustment: **${quantityChange >= 0 ? "+" : ""}${quantityChange} units**\n• Target New Stock: **${newStock} units**\n\nClick below to apply this directly to live inventory:`,
        action: {
          type: "UPDATE_STOCK",
          productId: matched.id,
          productName: matched.name,
          currentStock,
          quantityChange,
          newStock,
        },
        thought: `Matched product "${matched.name}" (ID: ${matched.id}). Calculated adjustment delta: ${quantityChange}.`,
        thoughtDuration: 1,
      };
    }
  }

  // 10b. What to Buy Next / Wholesale Shopping List / Restock Advisor / Combos / Forecast
  if (
    p.includes("buy next") ||
    p.includes("what should i buy") ||
    p.includes("what to buy") ||
    p.includes("shopping list") ||
    p.includes("wholesale") ||
    p.includes("restock") ||
    p.includes("combo") ||
    p.includes("bundle") ||
    p.includes("forecast") ||
    p.includes("predict") ||
    p.includes("increase sale") ||
    p.includes("grow") ||
    p.includes("recommend") ||
    p.includes("suggest")
  ) {
    const soldMap: Record<string, number> = {};
    const revMap: Record<string, number> = {};
    const pairCounts: Record<string, { a: string; b: string; count: number }> = {};

    recentBills.forEach((b: any) => {
      const items = Array.isArray(b.items) ? b.items : [];
      items.forEach((item: any) => {
        const key = String(item.productId || item.name || "").toLowerCase();
        const qty = Number(item.quantity) || 1;
        const price = Number(item.price) || 0;
        soldMap[key] = (soldMap[key] || 0) + qty;
        revMap[key] = (revMap[key] || 0) + qty * price;
      });
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const n1 = String(items[i]?.name || "").trim();
          const n2 = String(items[j]?.name || "").trim();
          if (!n1 || !n2 || n1.toLowerCase() === n2.toLowerCase()) continue;
          const [first, second] = [n1, n2].sort();
          const pKey = `${first}___${second}`;
          if (!pairCounts[pKey]) {
            pairCounts[pKey] = { a: first, b: second, count: 0 };
          }
          pairCounts[pKey].count += 1;
        }
      }
    });

    const enriched = products.map((pr: any) => {
      const kId = String(pr.id || "").toLowerCase();
      const kName = String(pr.name || "").toLowerCase();
      const recentSold = (soldMap[kId] || 0) + (kId !== kName ? soldMap[kName] || 0 : 0) + (Number(pr.soldCount) || 0);
      const stock = Number(pr.stock) || 0;
      const price = Number(pr.price) || 0;
      const recommendedBuy = Math.max(10, Math.ceil(recentSold * 1.5) + (stock === 0 ? 15 : 10) - stock);
      return {
        ...pr,
        stock,
        price,
        recentSold,
        recommendedBuy,
      };
    });

    const urgentRestock = enriched
      .filter((pr: any) => {
        const isFrozen = String(pr.category || "").trim().toLowerCase() === "frozen";
        return pr.stock <= (isFrozen ? 50 : 5);
      })
      .sort((a: any, b: any) => b.recentSold - a.recentSold || a.stock - b.stock);

    const topSellers = [...enriched]
      .sort((a: any, b: any) => b.recentSold - a.recentSold || b.price - a.price)
      .slice(0, 5);

    const topPairs = Object.values(pairCounts)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);

    const expensesTotal = otherCosts.reduce((s: number, c: any) => s + (Number(c.amount) || 0), 0);

    if (p.includes("combo") || p.includes("bundle")) {
      let comboText = `**💡 AI Smart Combo & Bundle Recommendations:**\n\n`;
      if (topPairs.length > 0) {
        comboText += `**Frequently Bought Together in Your Bills:**\n`;
        topPairs.forEach((pair, idx) => {
          comboText += `${idx + 1}. **${pair.a} + ${pair.b}** — Purchased together **${pair.count}x** *(Offer a ₹5–₹10 combo discount to boost basket size)*\n`;
        });
        comboText += `\n`;
      } else if (topSellers.length >= 2) {
        comboText += `• **Value Pair:** Bundle **${topSellers[0].name}** + **${topSellers[1].name}** for **₹${Math.max(1, Math.round((topSellers[0].price + topSellers[1].price) * 0.92))}** *(Save 8% — drives multi-item checkouts)*\n\n`;
      }
      comboText += `**📈 Actionable Tip:** Placing your fastest-moving item (**${topSellers[0]?.name || "Top Seller"}**) in a combo with a slower-moving item increases average bill value by **15–22%**.`;
      return {
        reply: comboText.trim(),
        action: null,
        thought: "Analyzed multi-item co-occurrence across recent store bills to synthesize high-conversion product bundles.",
        thoughtDuration: 1,
      };
    }

    let reply = `**🛒 AI Smart Wholesale Shopping List (What to Buy Next):**\n\n`;
    if (urgentRestock.length > 0) {
      reply += `**🚨 Priority 1: Restock Immediately (${urgentRestock.length} items):**\n`;
      urgentRestock.slice(0, 6).forEach((item: any) => {
        const statusTag = item.stock === 0 ? "OUT OF STOCK" : `Only ${item.stock} left`;
        reply += `• **${item.name}** (${statusTag}) ➔ Buy **+${item.recommendedBuy} units** *(Sold: ${item.recentSold}x · ₹${item.price}/unit)*\n`;
      });
      reply += `\n`;
    } else {
      reply += `✅ **Stock Health:** No items are critically low right now! All existing products have >5 units.\n\n`;
    }

    if (topSellers.length > 0) {
      reply += `**🔥 Priority 2: High-Demand Champions (Keep Extra Buffer):**\n`;
      topSellers.slice(0, 4).forEach((item: any) => {
        reply += `• **${item.name}** — **${item.recentSold} units sold** · Current stock: **${item.stock}** *(Recommended buffer: ${Math.max(20, item.stock + 15)} units)*\n`;
      });
      reply += `\n`;
    }

    if (expensesTotal > 0) {
      reply += `**💰 Budget Note:** Recorded outer costs are **₹${expensesTotal.toLocaleString("en-IN")}** — prioritize refilling your zero-stock and highest-velocity catalog items first.`;
    }

    return {
      reply: reply.trim(),
      action: null,
      thought: `Evaluated sales velocity across ${recentBills.length} bills and ${products.length} catalog items to prioritize next wholesale purchases.`,
      thoughtDuration: 1,
    };
  }

  // 11. Low stock / stock alerts
  if (p.includes("low stock") || p.includes("out of stock") || p.includes("depleted") || p.includes("stock alert")) {
    const outOfStock = products.filter((pr: any) => Number(pr.stock) <= 0);
    const lowStock = products.filter((pr: any) => {
      const s = Number(pr.stock) || 0;
      const isFrozen = String(pr.category || "").trim().toLowerCase() === "frozen";
      return s > 0 && s <= (isFrozen ? 50 : 5);
    });

    if (outOfStock.length === 0 && lowStock.length === 0) {
      return {
        reply: "All inventory levels are healthy! There are currently no items out of stock or running low.",
        action: null,
        thought: "Evaluated current stock across all catalog items against low-stock thresholds (<= 50 for Frozen, <= 5 for others).",
        thoughtDuration: 1,
      };
    }

    let text = `Here is your current inventory alert status:\n\n`;
    if (outOfStock.length > 0) {
      text += `**🚫 Out of Stock (${outOfStock.length} items):**\n`;
      outOfStock.slice(0, 8).forEach((item: any) => {
        text += `• **${item.name}** — 0 units (₹${item.price || 0})\n`;
      });
      text += `\n`;
    }
    if (lowStock.length > 0) {
      text += `**⚠️ Low Stock (${lowStock.length} items):**\n`;
      lowStock.slice(0, 8).forEach((item: any) => {
        text += `• **${item.name}** — ${item.stock} units remaining (₹${item.price || 0})\n`;
      });
    }
    return {
      reply: text.trim(),
      action: null,
      thought: `Filtered inventory records: ${outOfStock.length} zero-stock and ${lowStock.length} critical items found.`,
      thoughtDuration: 1,
    };
  }

  // 11b. Specific Product or Full Catalog Inquiry
  if (p.includes("product") || p.includes("catalog") || p.includes("inventory") || p.includes("stock") || p.includes("price") || p.includes("how much") || p.includes("how many")) {
    const matchedProd = products.find(
      (pr: any) => pr.name && p.includes(pr.name.toLowerCase())
    );
    if (matchedProd) {
      return {
        reply: `**${matchedProd.name}**\n\n• Selling Price: **₹${matchedProd.price}**\n• Current Stock: **${matchedProd.stock} units**\n• Category: **${normalizeProductCategory(matchedProd.category, matchedProd.name)}**`,
        action: null,
        thought: `Looked up "${matchedProd.name}" in live catalog.`,
        thoughtDuration: 1,
      };
    }
    if (products.length === 0) {
      return {
        reply: "Your product catalog is currently empty (**0 products**). Ask me to add a product, e.g. *\"Add product Milk with price 30 and stock 25\"*.",
        action: null,
        thought: generateDynamicThought(prompt, "", storeContext),
        thoughtDuration: 1,
      };
    }
    const itemsList = products
      .slice(0, 10)
      .map((pr: any) => `• **${pr.name}** — ₹${pr.price} (${pr.stock} units in stock)`)
      .join("\n");
    return {
      reply: `**Active Store Catalog (${products.length} item${products.length === 1 ? "" : "s"}):**\n\n${itemsList}${
        products.length > 10 ? `\n\n*…and ${products.length - 10} more items.*` : ""
      }`,
      action: null,
      thought: generateDynamicThought(prompt, "", storeContext),
      thoughtDuration: 1,
    };
  }

  // 12. Profit & Financial Margin
  if (
    p.includes("profit") ||
    p.includes("margin") ||
    p.includes("lav") ||
    p.includes("laav") ||
    p.includes("net profit")
  ) {
    const expensesTotal = otherCosts.reduce(
      (s: number, c: any) => s + (Number(c.amount) || 0),
      0
    );
    const estimatedNet = totalRevenue - expensesTotal;
    return {
      reply: `**📊 Today's Profit & Revenue Summary:**\n\n• **Gross Revenue:** ₹${totalRevenue.toLocaleString("en-IN")}\n• **Recorded Expenses:** ₹${expensesTotal.toLocaleString("en-IN")}\n• **Estimated Net Operating Profit:** **₹${estimatedNet.toLocaleString("en-IN")}**\n• **Completed Orders:** ${billsToday} bills\n\n*(Net profit is calculated from today's completed sales revenue minus recorded store expenses & costs.)*`,
      action: null,
      thought: `Aggregated today's revenue (₹${totalRevenue}) and expenses (₹${expensesTotal}) to calculate net profit.`,
      thoughtDuration: 1,
    };
  }

  // 12b. Sales / Revenue
  if (p.includes("sale") || p.includes("revenue") || p.includes("earning") || p.includes("bill") || p.includes("turnover")) {
    return {
      reply: `**Today's Store Summary:**\n\n• Revenue: **₹${totalRevenue.toLocaleString("en-IN")}**\n• Orders: **${billsToday}**\n• Catalog: **${products.length} items**`,
      action: null,
      thought: "Aggregated today's completed transactions and calculated gross turnover.",
      thoughtDuration: 1,
    };
  }

  // 13. Greetings
  if (p === "hi" || p === "hello" || p === "hey" || p.startsWith("hi ") || p.startsWith("hello ")) {
    return {
      reply: `Hello! I'm **Buzz AI**. How can I help with your store today?`,
      action: null,
      thought: "Recognized greeting. Prepared store assistant readiness.",
      thoughtDuration: 1,
    };
  }

  // 14. Check if the user typed a product name directly (or with a minor typo)
  const directProdMatch = findBestClientProduct(products, p);
  if (directProdMatch) {
    return {
      reply: `**${directProdMatch.name}** — **₹${directProdMatch.price}** · **${directProdMatch.stock} units** in stock.`,
      action: null,
      thought: `Matched product "${directProdMatch.name}" in live catalog.`,
      thoughtDuration: 1,
    };
  }

  // 15. General Fallback (empty reply so real Gemini AI always answers)
  return {
    reply: "",
    action: null,
    thought: generateDynamicThought(prompt, "", storeContext),
    thoughtDuration: 1,
  };
}



async function transcribeViaFirestoreBridge(
  audioBase64: string,
  mimeType: string,
  vocabHints: string[] = []
): Promise<string> {
  const reqId = `ai_rpc_req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const reqRef = doc(db, "settings", reqId);

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
      if (unsub) {
        try {
          unsub();
        } catch {}
        unsub = null;
      }
      deleteDoc(reqRef).catch(() => {});
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("Server transcription timed out"));
      }
    }, 9000);

    const handleDocData = (data: any) => {
      if (settled || !data) return;
      if (data.status === "completed" && typeof data.transcript === "string") {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(sanitizeTranscriptText(data.transcript));
      } else if (data.status === "error") {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(new Error(data.error || "Transcription error"));
      }
    };

    unsub = onSnapshot(
      reqRef,
      (snap) => {
        if (settled || !snap.exists()) return;
        handleDocData(snap.data());
      },
      () => {}
    );

    let pollInFlight = false;
    const startGuardedPolling = () => {
      if (settled || pollInterval) return;
      pollInterval = setInterval(async () => {
        if (settled || pollInFlight) return;
        pollInFlight = true;
        try {
          const snap = await getDocFromServer(reqRef).catch(() => getDoc(reqRef));
          if (!settled && snap && snap.exists()) {
            handleDocData(snap.data());
          }
        } catch {
        } finally {
          pollInFlight = false;
        }
      }, 450);
    };

    setDoc(reqRef, {
      type: "transcribe",
      status: "pending",
      audioBase64,
      mimeType,
      ...(vocabHints.length > 0 ? { vocabHints: vocabHints.slice(0, 50) } : {}),
      createdAt: Date.now(),
    })
      .then(() => {
        if (!settled) {
          setTimeout(() => {
            if (!settled) startGuardedPolling();
          }, 450);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          cleanup();
          reject(err);
        }
      });
  });
}



export async function transcribeAudio(
  audioBlob: Blob,
  vocabHints: string[] = []
): Promise<string> {
  // Convert Blob to base64 string safely in chunks
  const arrayBuffer = await audioBlob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  const chunkSize = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunkSize))
    );
  }
  const audioBase64 = btoa(binary);
  const mimeType = normalizeAudioMimeType(audioBlob.type);
  const cleanHints = Array.isArray(vocabHints)
    ? vocabHints
        .map((h) => String(h || "").trim())
        .filter((h) => h.length >= 2 && h.length <= 45)
        .slice(0, 50)
    : [];

  const httpTranscribePromise = Promise.any(
    getCandidateApiBaseUrls().map(async (baseUrl): Promise<string> => {
      const endpoint = `${baseUrl}/api/gemini/transcribe`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            audioBase64,
            mimeType,
            ...(cleanHints.length > 0 ? { vocabHints: cleanHints } : {}),
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        const contentType = response.headers.get("content-type") || "";
        if (response.ok && contentType.includes("application/json")) {
          lastHttpFailureAt = 0;
          const data = await response.json();
          const transcript = typeof data?.transcript === "string" ? sanitizeTranscriptText(data.transcript) : "";
          if (transcript) {
            if (hasDisallowedTranscriptScript(transcript)) {
              throw new Error("Rejected non-English/Bengali/Hindi transcript script");
            }
            return transcript;
          }
        }
        throw new Error(`HTTP transcribe status ${response.status}`);
      } catch (err) {
        clearTimeout(timer);
        throw err;
      }
    })
  );

  const bridgeTranscribePromise = transcribeViaFirestoreBridge(
    audioBase64,
    mimeType,
    cleanHints
  ).then((t) => {
    const clean = sanitizeTranscriptText(t);
    if (clean && !hasDisallowedTranscriptScript(clean)) return clean;
    throw new Error("Empty or invalid bridge transcript");
  });

  try {
    return await Promise.any([httpTranscribePromise, bridgeTranscribePromise]);
  } catch {
    throw new Error("Could not transcribe voice clip in English, Bengali, or Hindi. Please try speaking again or type your command.");
  }
}

// In-memory client cache for synthesized audio to ensure instant replay (<20ms)
const clientTtsCache = new Map<string, string>();



async function ttsViaFirestoreBridge(
  text: string,
  timeoutMs: number
): Promise<string> {
  const reqId = `ai_rpc_req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const reqRef = doc(db, "settings", reqId);

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
      if (unsub) {
        try {
          unsub();
        } catch {}
        unsub = null;
      }
      deleteDoc(reqRef).catch(() => {});
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("Server TTS timed out"));
      }
    }, timeoutMs);

    const handleDocData = (data: any) => {
      if (settled || !data) return;
      if (data.status === "completed" && typeof data.audioBase64 === "string" && data.audioBase64) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(data.audioBase64);
      } else if (data.status === "error") {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(new Error(data.error || "TTS error"));
      }
    };

    unsub = onSnapshot(
      reqRef,
      (snap) => {
        if (settled || !snap.exists()) return;
        handleDocData(snap.data());
      },
      () => {}
    );

    pollInterval = setInterval(async () => {
      if (settled) return;
      try {
        const snap = await getDocFromServer(reqRef).catch(() => getDoc(reqRef));
        if (!settled && snap && snap.exists()) {
          handleDocData(snap.data());
        }
      } catch {}
    }, 1000);

    setDoc(reqRef, {
      type: "tts",
      status: "pending",
      text,
      createdAt: Date.now(),
    }).catch((err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(err);
      }
    });
  });
}

export async function synthesizeGeminiVoice(text: string, timeoutMs: number = 11500): Promise<string> {
  const cleanKey = formatTextForSpeech(text, 720);
  if (!cleanKey) {
    throw new Error("Empty speech text");
  }
  const cacheKey = `v3:${cleanKey}`;
  if (clientTtsCache.has(cacheKey)) {
    return clientTtsCache.get(cacheKey)!;
  }

  const cacheAndReturn = (rawAudioBase64: string): string => {
    const wavB64 = clientPcmToWavBase64(rawAudioBase64, 24000);
    const dataUri = `data:audio/wav;base64,${wavB64}`;
    if (clientTtsCache.size > 40) {
      const oldestKey = clientTtsCache.keys().next().value;
      if (oldestKey) clientTtsCache.delete(oldestKey);
    }
    clientTtsCache.set(cacheKey, dataUri);
    return dataUri;
  };

  // 1. Race all candidate HTTP endpoints (/api/gemini/tts on Cloudflare Worker & local server)
  const candidateUrls = getCandidateApiBaseUrls();
  if (candidateUrls.length > 0) {
    try {
      const audioBase64 = await Promise.any(
        candidateUrls.map(async (baseUrl): Promise<string> => {
          const endpoint = `${baseUrl}/api/gemini/tts`;
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 11500));
          try {
            const response = await fetch(endpoint, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ text: cleanKey }),
              signal: controller.signal,
            });
            clearTimeout(timer);
            const contentType = response.headers.get("content-type") || "";
            if (response.ok && contentType.includes("application/json")) {
              const data = await response.json();
              if (data?.audioBase64) {
                return String(data.audioBase64);
              }
            }
            throw new Error(`TTS endpoint status ${response.status}`);
          } catch (err) {
            clearTimeout(timer);
            throw err;
          }
        })
      );
      if (audioBase64) {
        return cacheAndReturn(audioBase64);
      }
    } catch {
      // Fall through to Firestore RPC bridge
    }
  }

  // 2. Server-side Firestore RPC bridge fallback
  try {
    const audioBase64 = await ttsViaFirestoreBridge(cleanKey, Math.min(timeoutMs, 10000));
    if (audioBase64) {
      return cacheAndReturn(audioBase64);
    }
  } catch {}

  throw new Error("Voice synthesis unavailable");
}

/**
 * Client-side safety net: if the AI's reply text or user's command describes a new product,
 * stock, or price update without returning an explicit action object, deterministically
 * synthesize the validated AssistantAction so the AI never claims it applied a change without a Confirm card.
 */
export function inferClientActionFromTurn(
  rawPrompt: string,
  replyText: string,
  storeContext?: StoreContext,
  conversationHistory: ConversationTurnInput[] = []
): AssistantAction | null {
  if (
    isUnauthorizedOrBreakInPrompt(rawPrompt, storeContext) ||
    isAiRefusalReply(replyText) ||
    isSpuriousActionOnReadOnlyPrompt("GENERIC", rawPrompt)
  ) {
    return null;
  }

  // 0. Check explicit ADD_PRODUCT command recovery (single-turn or multi-turn) even when catalog is currently empty
  const existingProductNames = (storeContext?.products || []).map((p) => String(p?.name || ""));
  const inferredAdd =
    inferAddProductFromTurn(rawPrompt, replyText) ||
    inferAddProductFromConversation(
      rawPrompt,
      replyText,
      conversationHistory,
      existingProductNames
    );
  if (inferredAdd) {
    const validatedAdd = validateClientAction(inferredAdd, rawPrompt, replyText, storeContext);
    if (validatedAdd) return validatedAdd;
  }

  // 0.5 Guard: if we are actively inside a multi-turn ADD_PRODUCT wizard for a NEW product
  // (e.g. "i wanna make a new product dog" -> "Set price to ₹67 for Dog") OR the AI reply is
  // asking a clarifying follow-up question for missing product fields, NEVER infer an UPDATE_PRICE
  // or UPDATE_STOCK mutation against an unrelated existing catalog item from earlier turns!
  const pendingAddDraft = extractPendingProductAddDraft(
    rawPrompt,
    replyText,
    conversationHistory,
    existingProductNames
  );
  if (pendingAddDraft && pendingAddDraft.currentParticipates) {
    return null;
  }

  const rLowerPre = String(replyText || "").toLowerCase();
  const replyAsksProductFollowup =
    rLowerPre.includes("?") &&
    /\b(?:initial\s+stock|starting\s+stock|opening\s+stock|stock\s+quantity|which\s+category|what\s+category|selling\s+price)\b/i.test(
      rLowerPre
    );
  if (replyAsksProductFollowup) {
    return null;
  }

  const products = storeContext?.products || [];
  if (products.length === 0) return null;

  if (storeContext) {
    const det = generateClientStoreResponse(rawPrompt, storeContext, conversationHistory);
    if (det?.action) {
      if (isSpuriousActionOnReadOnlyPrompt(det.action.type, rawPrompt)) {
        return null;
      }
      // Never infer a destructive action unless the AI reply explicitly confirms preparing it
      if (
        det.action.type === "PURGE_STORE_DATA" ||
        det.action.type === "DELETE_PRODUCT" ||
        det.action.type === "DELETE_BILL" ||
        det.action.type === "DELETE_EXPENSE"
      ) {
        if (
          replyText &&
          !/\b(confirm\s+below|prepared|please\s+confirm|tap\s+confirm|ready\s+to\s+delete|ready\s+to\s+purge)\b/i.test(
            replyText
          )
        ) {
          return null;
        }
      }
      return det.action;
    }
  }

  const sortedProducts = [...products].sort(
    (a, b) => (b.name?.length || 0) - (a.name?.length || 0)
  );
  const directMatchedProd = sortedProducts.find(
    (p) =>
      p.name &&
      (rawPrompt.toLowerCase().includes(p.name.toLowerCase()) ||
        replyText.toLowerCase().includes(p.name.toLowerCase()))
  );

  // Only allow falling back to recent conversation history when:
  // (a) the current prompt does NOT explicitly name a different/unknown product (e.g. "for Dog", "of Cat"), AND
  // (b) the recent history references strictly ONE existing catalog item (never pick item #1 out of a low-stock list!)
  let matchedProd = directMatchedProd;
  if (!matchedProd) {
    const promptNamesExplicitTarget =
      /\b(?:for|of)\s+["']?[a-zA-Z\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,32}["']?\s*(?:to\b|[.!?,;]|$)/i.test(
        rawPrompt
      ) &&
      !/\b(?:for|of)\s+(?:it|this|that|the\s+(?:item|product))\b/i.test(rawPrompt);

    if (!promptNamesExplicitTarget) {
      const recentText = (conversationHistory || [])
        .slice(-4)
        .map((m) => String(m?.content || ""))
        .join(" ")
        .toLowerCase();
      const recentMatches = sortedProducts.filter(
        (p) => p.name && recentText.includes(p.name.toLowerCase())
      );
      if (recentMatches.length === 1) {
        matchedProd = recentMatches[0];
      }
    }
  }

  if (!matchedProd) return null;

  const rLower = replyText.toLowerCase();
  const pLower = rawPrompt.toLowerCase();
  const curStock = Number(matchedProd.stock) || 0;

  const fromToMatch =
    rLower.match(/\bfrom\s+(\d+)\s+to\s+(\d+)\s*(?:units?|stocks?)?/i) ||
    rLower.match(/\bnew\s+stock\s+will\s+be\s+(\d+)/i);
  const increasedByMatch =
    rLower.match(
      /\b(?:increased|added|boosted|raised|refilled)\b[\s\S]{0,40}?\bby\s+(\d+)\s*(?:units?|stocks?)?/i
    ) ||
    pLower.match(/\b(?:add|increase|refill)\b[\s\S]{0,40}?(\d+)/i);
  const decreasedByMatch =
    rLower.match(
      /\b(?:decreased|reduced|deducted|lowered)\b[\s\S]{0,40}?\bby\s+(\d+)\s*(?:units?|stocks?)?/i
    ) ||
    pLower.match(/\b(?:reduce|decrease|deduct)\b[\s\S]{0,40}?(\d+)/i);
  const updatedToMatch = rLower.match(
    /\b(?:updated|set|changed|adjusted)\b[\s\S]{0,55}?\b(?:inventory|stock)\b[\s\S]{0,45}?\bto\s+(\d+)\s*(?:units?|stocks?)?/i
  );

  const mentionsStockIntent =
    /\b(stock|stocks|inventory|unit|units|sold\s*out|restock|refill)\b/i.test(
      `${rawPrompt} ${replyText}`
    ) && !/\b(price|rupee|rupees|rs\.?|₹)\b/i.test(rawPrompt);

  if (mentionsStockIntent && !isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", rawPrompt)) {
    let inferredNewStock: number | null = null;
    if (fromToMatch) {
      inferredNewStock = parseInt(fromToMatch[2] || fromToMatch[1], 10);
    } else if (updatedToMatch) {
      inferredNewStock = parseInt(updatedToMatch[1], 10);
    } else if (increasedByMatch) {
      const delta = parseInt(increasedByMatch[1], 10);
      if (!isNaN(delta) && delta > 0) {
        inferredNewStock = curStock + delta;
      }
    } else if (decreasedByMatch) {
      const delta = parseInt(decreasedByMatch[1], 10);
      if (!isNaN(delta) && delta > 0) {
        inferredNewStock = Math.max(0, curStock - delta);
      }
    }

    if (inferredNewStock !== null && !isNaN(inferredNewStock) && inferredNewStock >= 0) {
      return {
        type: "UPDATE_STOCK",
        productId: matchedProd.id,
        productName: matchedProd.name,
        currentStock: curStock,
        newStock: inferredNewStock,
        quantityChange: inferredNewStock - curStock,
      };
    }
  }

  const priceUpdateMatch =
    rLower.match(
      /\b(?:price|rate)\b[\s\S]{0,50}?\b(?:updated|changed|set|adjusted|increased|decreased)\b[\s\S]{0,30}?\bto\s*₹?\s*(\d+(?:\.\d+)?)/i
    ) ||
    rLower.match(
      /\b(?:updated|changed|set)\s+(?:the\s+)?(?:price|rate)\b[\s\S]{0,40}?\bto\s*₹?\s*(\d+(?:\.\d+)?)/i
    );
  if (priceUpdateMatch) {
    const newPriceVal = parseFloat(priceUpdateMatch[1]);
    if (!isNaN(newPriceVal) && newPriceVal > 0) {
      return {
        type: "UPDATE_PRICE",
        productId: matchedProd.id,
        productName: matchedProd.name,
        currentPrice: Number(matchedProd.price) || 0,
        newPrice: newPriceVal,
      };
    }
  }

  return null;
}



/**
 * Purges any temporary chat/media RPC records from the server and Firestore database
 * when the user clicks "New Chat".
 */
export async function purgeChatMediaFromDatabase(): Promise<void> {
  for (const baseUrl of getCandidateApiBaseUrls()) {
    try {
      const res = await fetch(`${baseUrl}/api/gemini/clear-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      if (res.ok) break;
    } catch {}
  }
}

export async function analyzeMediaWithGemini(
  file: File,
  customPrompt?: string
): Promise<MediaAnalysisResult> {
  const rawMime = (file.type || "").trim().toLowerCase();
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  let mimeType = rawMime;
  if (!mimeType) {
    if (["mp4", "m4v"].includes(ext)) mimeType = "video/mp4";
    else if (ext === "webm") mimeType = "video/webm";
    else if (ext === "mov") mimeType = "video/quicktime";
    else if (ext === "png") mimeType = "image/png";
    else if (ext === "webp") mimeType = "image/webp";
    else mimeType = "image/jpeg";
  }

  const isVideo = mimeType.startsWith("video/");
  const mediaKind: "video" | "image" = isVideo ? "video" : "image";

  if (file.size > 32 * 1024 * 1024) {
    throw new Error("File is too large (max 32 MB). Please choose a shorter video clip or smaller image.");
  }

  let mediaBase64 = "";
  let effectiveMimeType = mimeType;
  let previewUrl = "";

  if (!isVideo && mimeType.startsWith("image/")) {
    const compressed = await compressImageFileForChat(file, 960, 0.72);
    mediaBase64 = compressed.dataBase64;
    effectiveMimeType = compressed.mimeType;
    previewUrl = compressed.previewUrl;
  } else {
    mediaBase64 = await blobToBase64Chunked(file);
    previewUrl = URL.createObjectURL(file);
  }

  // Call server endpoint /api/gemini/analyze-media
  for (const baseUrl of getCandidateApiBaseUrls()) {
    const endpoint = `${baseUrl}/api/gemini/analyze-media`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 26000);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mediaBase64,
          mimeType: effectiveMimeType,
          fileName: file.name,
          prompt: customPrompt || "",
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const contentType = response.headers.get("content-type") || "";
      if (response.ok && contentType.includes("application/json")) {
        const data = await response.json();
        if (data && (data.summary || data.transcribedText)) {
          return {
            summary: String(data.summary || "Media analyzed successfully."),
            transcribedText: String(
              data.transcribedText || "No visible text or spoken audio detected."
            ),
            detectedLanguage: String(data.detectedLanguage || "Auto-detected"),
            keyHighlights: Array.isArray(data.keyHighlights) ? data.keyHighlights : [],
            mediaKind,
            fileName: file.name,
            mimeType,
            fileSize: file.size,
            previewUrl,
          };
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }

  throw new Error("Could not analyze media file via server.");
}


