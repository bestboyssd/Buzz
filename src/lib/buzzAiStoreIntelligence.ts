/**
 * Buzz AI Role-Aware Store Intelligence, Historical Search & Financial Analytics Engine
 *
 * Pure, deterministic module (zero Firebase SDK imports) shared across:
 *  - Client (`AdminAIAssistant.tsx` / `geminiApi.ts`)
 *  - Express Server (`server.ts`)
 *  - Unit Tests (`src/lib/buzzAiStoreIntelligence.test.ts`)
 *
 * Security & RBAC Invariant:
 *  - Admins (`isAdmin === true` or `isSuperAdmin === true`): receive full 30-day & 12-month
 *    profit/revenue analytics, complete historical query matches (bills from 30+ days ago,
 *    Udhar/credit records with staff/customer attribution, stock modification & audit logs,
 *    expenses, security alerts, sync conflicts), and product buy prices/margins.
 *  - Standard Users (`isAdmin !== true`): receive ONLY selling catalog (no buy/cost prices),
 *    and ONLY their own bills from today (stripped of costPrice/profit). All financial
 *    analytics, historical bills, other cashiers' bills, Udhar ledgers, expenses, staff
 *    directories, audit logs, security alerts, and sync conflicts are strictly stripped
 *    before leaving the trust boundary.
 */

import { getBillUdharBreakdown } from "./receiptHelpers";
import { resolve30DayChartAnchorDate } from "./adminAccountUtils";

export interface DailyAnalyticsPoint {
  date: string; // YYYY-MM-DD
  label: string; // e.g. "Nov 15"
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
  billsCount: number;
  udharAdded: number;
}

export interface MonthlyAnalyticsPoint {
  monthKey: string; // YYYY-MM
  label: string; // e.g. "Nov 2026"
  revenue: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
  billsCount: number;
}

export interface PeriodSummary {
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
  billsCount: number;
  marginPct: number;
}

export interface TopProductStat {
  id: string;
  name: string;
  category: string;
  unitsSold: number;
  revenue: number;
  profit: number;
  stock: number;
  price: number;
  costPrice: number;
}

export interface CategoryBreakdownStat {
  category: string;
  revenue: number;
  profit: number;
  unitsSold: number;
  productCount: number;
  stockUnits: number;
}

export interface CashierStat {
  name: string;
  email: string;
  billsCount: number;
  revenue: number;
  profit: number;
}

export interface UdharLedgerSummary {
  totalOutstanding: number;
  activeCount: number;
  records: Array<{
    id: string;
    source: "bill" | "other_cost";
    category?: string;
    dateIso: string;
    timeStr?: string;
    timestamp?: number;
    daysAgo: number;
    amount: number;
    billTotal?: number;
    paidAmount?: number;
    customerName: string;
    customerPhone?: string;
    note?: string;
    recordedBy: string;
    recordedByEmail?: string;
    itemsSummary?: string;
  }>;
}

export interface AdminStoreAnalytics {
  anchorDateIso: string;
  today: PeriodSummary;
  last7Days: PeriodSummary;
  last30Days: PeriodSummary;
  allTime: PeriodSummary & {
    oldestBillDateIso?: string;
    newestBillDateIso?: string;
    totalRecordedBills: number;
  };
  dailySeries30d: DailyAnalyticsPoint[];
  monthlySeries12m: MonthlyAnalyticsPoint[];
  topProducts30d: TopProductStat[];
  categoryBreakdown30d: CategoryBreakdownStat[];
  cashierBreakdown30d: CashierStat[];
  udharSummary: UdharLedgerSummary;
  productsWithCostCount: number;
  totalProductsCount: number;
}

export interface HistoricalBillMatch {
  id: string;
  dateIso: string;
  timeStr: string;
  daysAgo: number;
  total: number;
  collectedAmount: number;
  profit: number;
  status: string;
  isUdhar: boolean;
  udharAmount?: number;
  udharPaidAmount?: number;
  customerName?: string;
  customerPhone?: string;
  udhaarNote?: string;
  createdBy: string;
  createdByEmail?: string;
  itemsSummary: string;
}

export interface HistoricalActivityMatch {
  id: string;
  dateIso: string;
  timeStr: string;
  daysAgo: number;
  eventType: string;
  description: string;
  userName: string;
  userEmail?: string;
}

export interface HistoricalExpenseMatch {
  id: string;
  dateIso: string;
  daysAgo: number;
  title: string;
  amount: number;
  category: string;
  customerName?: string;
  customerPhone?: string;
  note?: string;
  linkedBillId?: string;
  recordedBy: string;
  recordedByEmail?: string;
}

export interface StoreQueryMatches {
  querySummary: string;
  requestedDaysAgo?: number;
  requestedWindowDays?: number;
  requestedAmount?: number;
  matchedBills: HistoricalBillMatch[];
  matchedUdhar: UdharLedgerSummary["records"];
  matchedActivityLogs: HistoricalActivityMatch[];
  matchedExpenses: HistoricalExpenseMatch[];
  matchedSecurityAlerts: Array<{
    id: string;
    dateIso: string;
    daysAgo: number;
    userName: string;
  }>;
  matchedSyncConflicts: Array<{
    id: string;
    billId: string;
    dateIso: string;
    daysAgo: number;
    total: number;
    userName: string;
    reason: string;
    status: string;
  }>;
}

export interface RoleAwareContextInput {
  products: any[];
  bills: any[];
  otherCosts: any[];
  accounts: any[];
  activityLogs: any[];
  securityAlerts?: any[];
  syncConflicts?: any[];
  currentUser: {
    uid: string;
    displayName: string;
    email: string;
    isAdmin: boolean;
    isSuperAdmin?: boolean;
    role: string;
  } | null;
  prompt?: string;
  history?: Array<{ role?: string; content?: string }>;
  nowMs?: number;
  savedBuyPrices?: Record<string, number>;
}

export interface StoreContextIntent {
  needsCatalog: boolean;
  needsBills: boolean;
  needsExpenses: boolean;
  needsStaff: boolean;
  needsActivity: boolean;
  needsSecurity: boolean;
  needsConflicts: boolean;
  needsAnalytics: boolean;
  needsHistory: boolean;
  needsStoreData: boolean;
}

const EMPTY_STORE_CONTEXT_INTENT: StoreContextIntent = {
  needsCatalog: false,
  needsBills: false,
  needsExpenses: false,
  needsStaff: false,
  needsActivity: false,
  needsSecurity: false,
  needsConflicts: false,
  needsAnalytics: false,
  needsHistory: false,
  needsStoreData: false,
};

export function isCasualConversationalPrompt(rawPrompt: string): boolean {
  const prompt = String(rawPrompt || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[\s"'`([{]+|[\s"'`.,!?;:…।॥)\]}]+$/g, "")
    .trim();
  if (!prompt || prompt.length > 72) return false;

  return /^(?:hi+|hey+|hello+|hullo+|yo+|sup|what'?s up|wassup|how are you|how's it going|are you there|tell me a joke|who are you|what can you do|namaste|nomoskar|good morning|good afternoon|good evening|gm|ge|হাই|হ্যালো|নমস্কার|নমস্কারম|কেমন আছো|কেমন আছেন|কি খবর|কী খবর|তুমি কেমন|নমস্কার|नमस्ते|नमस्कार|हाय|हैलो|कैसे हो|कैसे हैं|क्या हाल है|तुम कैसे हो|धन्यवाद|thanks?|thank you|thx|ধন্যবাদ|ধন্যবাদ আপনাকে)(?:\s+(?:there|buzz|buddy|friend|সবাই|আপনি|भाई|दोस्त))?$/iu.test(
    prompt
  );
}

export function classifyStoreContextIntent(
  rawPrompt: string,
  history: Array<{ role?: string; content?: string }> = []
): StoreContextIntent {
  if (isCasualConversationalPrompt(rawPrompt)) return { ...EMPTY_STORE_CONTEXT_INTENT };

  const prompt = String(rawPrompt || "").trim();
  const promptLooksLikeFollowup =
    prompt.length <= 72 &&
    /^(?:yes|yeah|yep|yup|ok|okay|sure|go ahead|do it|confirm|confirmed|apply|apply it|that one|this one|the first|the second|the third|first one|second one|third one|next|last one|again|show (?:it|them|those|that|more|details)|tell me more|explain (?:it|that|those|them)|which (?:one|product|item|option)|what about (?:it|that|those|them)|how about (?:it|that|those|them)|\d+(?:\.\d+)?|₹\s*\d+(?:\.\d+)?|rs\.?\s*\d+(?:\.\d+)?|make it(?:\s+\S+){0,5}|set it(?:\s+to)?(?:\s+\S+){0,5}|and\s+\S+(?:\s+\S+){0,5}|what about\s+\S+(?:\s+\S+){0,5}|how about\s+\S+(?:\s+\S+){0,5}|পছন্দ|হ্যাঁ|ঠিক আছে|করো|করুন|এটাই|এটা|তাহলে|আরও|হ্যাঁ করো|हाँ|ठीक है|करो|कीजिए|यही|इसे|फिर|और)\s*[.!?।॥,₹\d\s]*$/iu.test(
      prompt
    );
  const inheritedUserText = promptLooksLikeFollowup
    ? history
        .filter((turn) => turn?.role === "user" && turn?.content)
        .slice(-2)
        .map((turn) => String(turn.content))
        .join(" ")
    : "";
  const searchText = `${prompt} ${inheritedUserText}`.trim();
  if (!searchText) return { ...EMPTY_STORE_CONTEXT_INTENT };

  const query = parseHistoricalQueryIntent(searchText);
  const lower = searchText.toLowerCase();
  const catalogIntent =
    /\b(?:add|create|new|update|set|change|edit|adjust|increase|decrease|reduce|restock|delete|remove|purge|clear|product|products|catalog|inventory|stock|price|cost|item|items|sell|sold|buy|out\s+of|low|recommend|suggest|list|show|available|image|photo|picture|pic)\b/i.test(
      searchText
    ) || /স্টক|মজুত|পণ্য|প্রোডাক্ট|দাম|মূল্য|বিক্রি|তালিকা|ইনভেন্টরি|স্টক|सामान|उत्पाद|स्टॉक|भंडार|दाम|कीमत|मूल्य|बिक्री|सूची|इन्वेंटरी/u.test(searchText);
  // Product names can be written in Bengali/Hindi without a generic word like "stock".
  // Include the catalog for those questions while still keeping bills and logs out unless asked.
  const hasIndicScript = /[\u0980-\u09FF\u0900-\u097F]/u.test(searchText);
  const billsIntent =
    query.wantsBills ||
    /\b(?:bill|bills|order|orders|transaction|transactions|receipt|receipts|sale|sales|sold|revenue|cashier|customer)\b/i.test(
      searchText
    ) || /বিল|রসিদ|লেনদেন|বিক্রি|বিক্রয়|ক্যাশিয়ার|গ্রাহক|बिल|रसीद|लेनदेन|बिक्री|कैशियर|ग्राहक/u.test(searchText);
  const expensesIntent =
    query.wantsExpenses ||
    /\b(?:expense|expenses|cost|costs|spend|spent|outlay|borrow|due|udhar|udhaar|credit|baki)\b/i.test(
      searchText
    ) || /খরচ|ব্যয়|ধার|বাকি|উধার|ঋণ|खर्च|उधार|बाकी|कर्ज़|कर्ज/u.test(searchText);
  const staffIntent =
    /\b(?:staff|admin|admins|user|users|account|accounts|team|member|role|directory|employee|cashier)\b/i.test(
      searchText
    ) || /কর্মী|স্টাফ|অ্যাডমিন|ব্যবহারকারী|ভূমিকা|कर्मचारी|स्टाफ|एडमिन|उपयोगकर्ता|भूमिका/u.test(searchText);
  const activityIntent =
    query.wantsActivity ||
    /\b(?:who\s+(?:sold|made|billed|changed|modified|updated|added|restocked|deleted)|modified|modify|changed|change|edited|updated|deleted|removed|added|restocked|audit|activity|logs?|trail|happened)\b/i.test(
      searchText
    ) || /কে\s*(?:যোগ|পরিবর্তন|আপডেট|মুছ|বদল)|পরিবর্তন|কার্যকলাপ|লগ|इतिहास|किसने|बदला|अपडेट|गतिविधि|लॉग/u.test(searchText);
  const securityIntent = query.wantsSecurity || /\b(?:security|failed login|pin|hack|intruder|attempts?)\b/i.test(searchText);
  const conflictIntent = query.wantsConflicts || /\b(?:conflict|offline|sync|rejected bill)\b/i.test(searchText);
  const analyticsIntent =
    /\b(?:profit|margin|loss|revenue|sales?|turnover|chart|graph|trend|analytics|dashboard|report|summary|performance|today|yesterday|compare|overview|top|best|worst|30\s*days?|week|month|year)\b/i.test(
      searchText
    ) || /লাভ|মুনাফা|রাজস্ব|বিক্রি|আয়|আয়|রিপোর্ট|চার্ট|বিশ্লেষণ|আজকের|গতকাল|মাস|সপ্তাহ|लाभ|मुनाफ़ा|राजस्व|बिक्री|आय|रिपोर्ट|चार्ट|विश्लेषण|आज|कल|महीने|सप्ताह/u.test(searchText);
  const needsAnalytics = analyticsIntent || query.wantsUdhar;
  const needsBills = billsIntent || needsAnalytics;
  const needsExpenses = expensesIntent || needsAnalytics;
  const needsHistory =
    query.wantsBills ||
    query.wantsUdhar ||
    query.wantsActivity ||
    query.wantsExpenses ||
    query.wantsSecurity ||
    query.wantsConflicts ||
    securityIntent ||
    conflictIntent ||
    activityIntent ||
    /\b(?:history|historical|last|latest|recent|yesterday|ago|who\s+(?:sold|made|changed|modified|updated|added|deleted))\b/i.test(
      searchText
    );
  const needsCatalog =
    catalogIntent ||
    hasIndicScript ||
    (needsAnalytics && /\b(?:top|best|worst)\b/i.test(searchText));
  const needsStaff = staffIntent || activityIntent;
  const needsStoreData =
    needsCatalog ||
    needsBills ||
    needsExpenses ||
    needsStaff ||
    activityIntent ||
    securityIntent ||
    conflictIntent ||
    needsAnalytics ||
    needsHistory;

  return {
    needsCatalog,
    needsBills,
    needsExpenses,
    needsStaff,
    needsActivity: activityIntent,
    needsSecurity: securityIntent,
    needsConflicts: conflictIntent,
    needsAnalytics,
    needsHistory,
    needsStoreData,
  };
}

const MS_PER_DAY = 86_400_000;

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function toTimestamp(raw: any): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (raw && typeof raw === "object") {
    if (typeof raw.seconds === "number") return raw.seconds * 1000;
    if (typeof raw.toMillis === "function") {
      try {
        return Number(raw.toMillis()) || 0;
      } catch {
        return 0;
      }
    }
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) return asNum;
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function startOfLocalDayMs(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function formatDateIso(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "unknown";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatShortLabel(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getMonth()]} ${d.getDate()}`;
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

function computeDaysAgo(ts: number, nowStartMs: number): number {
  if (!ts) return 9999;
  const targetStart = startOfLocalDayMs(ts);
  return Math.max(0, Math.round((nowStartMs - targetStart) / MS_PER_DAY));
}

function normalizeCategory(raw: any, name?: any): string {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "frozen") return "frozen";
  if (s === "cold drinks" || s === "cold-drink" || s === "cold drink" || s === "drinks" || s === "beverage" || s === "beverages") {
    return "cold drinks";
  }
  if (s === "fresh") return "fresh";
  const n = String(name || "").toLowerCase();
  if (/\b(frozen|ice\s*cream|nugget|paratha|roti|kochuri|kachori|dalpuri|roll\s*base)\b/.test(n)) {
    return "frozen";
  }
  if (/\b(cola|pepsi|sprite|fanta|thums|soda|juice|lassi|drink|water|mojito|shake)\b/.test(n)) {
    return "cold drinks";
  }
  return "fresh";
}

function resolveSavedBuyPrices(explicit?: Record<string, number>): Record<string, number> {
  if (explicit && typeof explicit === "object") return explicit;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem("local_product_buy_prices");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      }
    }
  } catch {}
  return {};
}

export function resolveEffectiveUnitCost(
  product?: any,
  savedBuyPrices: Record<string, number> = {}
): number {
  if (!product || typeof product !== "object") return 0;
  // 1. FIFO front batch costPrice if costBatches exist with remainingQty > 0
  if (Array.isArray(product.costBatches) && product.costBatches.length > 0) {
    const stockCap =
      product.stock !== undefined && Number.isFinite(Number(product.stock))
        ? Math.max(0, Number(product.stock))
        : Infinity;
    for (const b of product.costBatches) {
      if (!b || typeof b !== "object") continue;
      const cp = Number(b.costPrice);
      const rem = Math.max(0, Number(b.remainingQty ?? b.quantity ?? 0));
      if (Number.isFinite(cp) && cp > 0 && rem > 0 && stockCap > 0) {
        return cp;
      }
    }
  }
  // 2. Direct product.costPrice
  const direct = Number(product.costPrice);
  if (Number.isFinite(direct) && direct > 0) return direct;
  // 3. Saved buy-price map fallback
  const idKey = product.id ? `id:${String(product.id).trim()}` : "";
  const nameKey = product.name ? `name:${String(product.name).toLowerCase().trim()}` : "";
  if (idKey && Number(savedBuyPrices[idKey]) > 0) return Number(savedBuyPrices[idKey]);
  if (nameKey && Number(savedBuyPrices[nameKey]) > 0) return Number(savedBuyPrices[nameKey]);
  return 0;
}

function buildProductLookup(products: any[], savedBuyPrices: Record<string, number>) {
  const byId = new Map<string, any>();
  const byName = new Map<string, any>();
  for (const p of products || []) {
    if (!p || typeof p !== "object") continue;
    const idKey = String(p.id || "").toLowerCase().trim();
    const nameKey = String(p.name || "").toLowerCase().trim();
    if (idKey) byId.set(idKey, p);
    if (nameKey) byName.set(nameKey, p);
  }
  const resolveItemCost = (item: any): number => {
    const direct = Number(item?.costPrice ?? item?.buyPrice);
    if (Number.isFinite(direct) && direct > 0) return direct;
    const idKey = String(item?.productId || item?.id || "").toLowerCase().trim();
    const nameKey = String(item?.name || "").toLowerCase().trim();
    const matched = (idKey && byId.get(idKey)) || (nameKey && byName.get(nameKey));
    if (matched) return resolveEffectiveUnitCost(matched, savedBuyPrices);
    if (idKey && Number(savedBuyPrices[`id:${idKey}`]) > 0) return Number(savedBuyPrices[`id:${idKey}`]);
    if (nameKey && Number(savedBuyPrices[`name:${nameKey}`]) > 0) return Number(savedBuyPrices[`name:${nameKey}`]);
    return 0;
  };
  return { byId, byName, resolveItemCost };
}

function getBillCollectedShare(bill: any): { collectedAmount: number; ratio: number } {
  const st = String(bill?.status || "").toLowerCase();
  if (st === "on_hold" || st === "cancelled") {
    if (!bill?.isUdhar) {
      return { collectedAmount: 0, ratio: 0 };
    }
  }
  const breakdown = getBillUdharBreakdown(bill);
  if (breakdown.isUdhar) {
    if (breakdown.isPartialUdhar && breakdown.billTotal > 0) {
      return {
        collectedAmount: breakdown.paidAmount,
        ratio: breakdown.paidAmount / breakdown.billTotal,
      };
    }
    return { collectedAmount: 0, ratio: 0 };
  }
  const billTotal = Math.max(0, Number(bill?.total) || 0);
  return { collectedAmount: billTotal, ratio: billTotal > 0 ? 1 : 0 };
}

function computeBillMetrics(bill: any, resolveItemCost: (item: any) => number) {
  const discount = Math.max(0, Number(bill?.discount) || 0);
  const items = Array.isArray(bill?.items) ? bill.items : [];
  let cogs = 0;
  let grossProfit = 0;
  let hasPricedItem = false;
  for (const item of items) {
    const qty = Math.max(0, Number(item?.quantity) || 0);
    if (qty <= 0) continue;
    const sellPrice = Math.max(0, Number(item?.price) || 0);
    const unitCost = resolveItemCost(item);
    if (unitCost > 0) {
      hasPricedItem = true;
      cogs += unitCost * qty;
      grossProfit += (sellPrice - unitCost) * qty;
    }
  }
  if (discount > 0 && hasPricedItem) {
    grossProfit -= discount;
  }
  return { cogs: round2(cogs), grossProfit: round2(grossProfit) };
}

function isOperatingExpense(cost: any): boolean {
  if (!cost || typeof cost !== "object") return false;
  if (cost.linkedBillId) return false;
  if (String(cost.id || "").startsWith("udhaar_bill_")) return false;
  const cat = String(cost.category || "").toLowerCase();
  if (cat === "due" || cat === "borrow") return false;
  return true;
}

function isUdharOtherCost(cost: any): boolean {
  if (!cost || typeof cost !== "object") return false;
  const cat = String(cost.category || "").toLowerCase();
  return (
    Boolean(cost.linkedBillId) ||
    String(cost.id || "").startsWith("udhaar_bill_") ||
    cat === "due" ||
    cat === "borrow" ||
    Boolean(cost.customerName) ||
    Boolean(cost.udhaarNote) ||
    /\b(udhar|udhaar|baki|due|borrow|credit)\b/i.test(String(cost.title || ""))
  );
}

function resolveAccountLookup(accounts: any[]) {
  const byUid = new Map<string, { displayName: string; email: string }>();
  const byEmail = new Map<string, { displayName: string; email: string }>();
  for (const a of accounts || []) {
    if (!a || typeof a !== "object") continue;
    const entry = {
      displayName: String(a.displayName || a.name || a.email || "User").trim(),
      email: String(a.email || "").trim().toLowerCase(),
    };
    if (a.uid) byUid.set(String(a.uid).trim(), entry);
    if (entry.email) byEmail.set(entry.email, entry);
  }
  const resolveActor = (record: any): { name: string; email: string } => {
    const directName = String(record?.userName || record?.createdBy || "").trim();
    const directEmail = String(record?.userEmail || "").trim().toLowerCase();
    const uid = String(record?.userId || record?.ownerId || "").trim();
    const matched = (uid && byUid.get(uid)) || (directEmail && byEmail.get(directEmail));
    return {
      name: directName || matched?.displayName || directEmail || (uid ? `User (${uid.slice(0, 8)})` : "Store Staff"),
      email: directEmail || matched?.email || "",
    };
  };
  return { byUid, byEmail, resolveActor };
}

function finalizePeriod(acc: {
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: number;
  billsCount: number;
}): PeriodSummary {
  const revenue = round2(acc.revenue);
  const cogs = round2(acc.cogs);
  const grossProfit = round2(acc.grossProfit);
  const expenses = round2(acc.expenses);
  const netProfit = round2(grossProfit - expenses);
  const marginPct = revenue > 0 ? round2((netProfit / revenue) * 100) : 0;
  return {
    revenue,
    cogs,
    grossProfit,
    expenses,
    netProfit,
    billsCount: acc.billsCount,
    marginPct,
  };
}

/**
 * Computes comprehensive financial analytics for Admins — matching `Analytics.tsx` formulas.
 */
export function computeAdminStoreAnalytics(params: {
  products: any[];
  bills: any[];
  otherCosts: any[];
  accounts: any[];
  nowMs?: number;
  savedBuyPrices?: Record<string, number>;
}): AdminStoreAnalytics {
  const nowMs = params.nowMs ?? Date.now();
  const nowDate = new Date(nowMs);
  const todayStartMs = startOfLocalDayMs(nowMs);
  const savedBuyPrices = resolveSavedBuyPrices(params.savedBuyPrices);
  const { byId, byName, resolveItemCost } = buildProductLookup(params.products || [], savedBuyPrices);
  const { resolveActor } = resolveAccountLookup(params.accounts || []);

  const bills = Array.isArray(params.bills) ? params.bills : [];
  const otherCosts = Array.isArray(params.otherCosts) ? params.otherCosts : [];
  const products = Array.isArray(params.products) ? params.products : [];

  // Match Analytics.tsx 30-day anchor date rule (today if bills exist today, else yesterday)
  const anchorDay = resolve30DayChartAnchorDate(bills, nowDate);
  const anchorStartMs = startOfLocalDayMs(anchorDay.getTime());
  const window30StartMs = anchorStartMs - 29 * MS_PER_DAY;
  const window7StartMs = todayStartMs - 6 * MS_PER_DAY;

  // Build 30-day daily buckets
  const dailyMap = new Map<string, DailyAnalyticsPoint>();
  const dailySeries30d: DailyAnalyticsPoint[] = [];
  for (let i = 29; i >= 0; i--) {
    const dMs = anchorStartMs - i * MS_PER_DAY;
    const iso = formatDateIso(dMs);
    const point: DailyAnalyticsPoint = {
      date: iso,
      label: formatShortLabel(dMs),
      revenue: 0,
      cogs: 0,
      grossProfit: 0,
      expenses: 0,
      netProfit: 0,
      billsCount: 0,
      udharAdded: 0,
    };
    dailyMap.set(iso, point);
    dailySeries30d.push(point);
  }

  // Build 12-month monthly buckets
  const monthlyMap = new Map<string, MonthlyAnalyticsPoint>();
  const monthlySeries12m: MonthlyAnalyticsPoint[] = [];
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(nowDate.getFullYear(), nowDate.getMonth() - i, 1);
    const mKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const point: MonthlyAnalyticsPoint = {
      monthKey: mKey,
      label: `${monthNames[d.getMonth()]} ${d.getFullYear()}`,
      revenue: 0,
      grossProfit: 0,
      expenses: 0,
      netProfit: 0,
      billsCount: 0,
    };
    monthlyMap.set(mKey, point);
    monthlySeries12m.push(point);
  }

  const todayAcc = { revenue: 0, cogs: 0, grossProfit: 0, expenses: 0, billsCount: 0 };
  const d7Acc = { revenue: 0, cogs: 0, grossProfit: 0, expenses: 0, billsCount: 0 };
  const d30Acc = { revenue: 0, cogs: 0, grossProfit: 0, expenses: 0, billsCount: 0 };
  const allAcc = { revenue: 0, cogs: 0, grossProfit: 0, expenses: 0, billsCount: 0 };

  let oldestBillTs = Infinity;
  let newestBillTs = 0;

  const prod30Map = new Map<string, TopProductStat>();
  const cat30Map = new Map<string, CategoryBreakdownStat>();
  const cashier30Map = new Map<string, CashierStat>();
  const udharRecords: UdharLedgerSummary["records"] = [];
  const linkedUdharBillIds = new Set<string>();

  // Seed categories from catalog
  for (const p of products) {
    const cat = normalizeCategory(p?.category, p?.name);
    const existing = cat30Map.get(cat) || {
      category: cat,
      revenue: 0,
      profit: 0,
      unitsSold: 0,
      productCount: 0,
      stockUnits: 0,
    };
    existing.productCount += 1;
    existing.stockUnits += Math.max(0, Number(p?.stock) || 0);
    cat30Map.set(cat, existing);
  }

  for (const bill of bills) {
    if (!bill || typeof bill !== "object") continue;
    const ts = toTimestamp(bill.date ?? bill.timestamp ?? bill.createdAt);
    if (ts > 0) {
      if (ts < oldestBillTs) oldestBillTs = ts;
      if (ts > newestBillTs) newestBillTs = ts;
    }

    const dayIso = formatDateIso(ts);
    const dObj = new Date(ts);
    const monthKey = !Number.isNaN(dObj.getTime())
      ? `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, "0")}`
      : "";

    const breakdown = getBillUdharBreakdown(bill);
    if (breakdown.isUdhar && breakdown.udharAmount > 0) {
      linkedUdharBillIds.add(String(bill.id || ""));
      const actor = resolveActor(bill);
      const itemsSummary = (Array.isArray(bill.items) ? bill.items : [])
        .slice(0, 6)
        .map((i: any) => `${Number(i?.quantity) || 1}x ${String(i?.name || "Item")}`)
        .join(", ");
      udharRecords.push({
        id: String(bill.id || ""),
        source: "bill",
        category: String(bill.costCategory || "udhar").trim(),
        dateIso: dayIso,
        timeStr: formatTimeShort(ts),
        timestamp: ts,
        daysAgo: computeDaysAgo(ts, todayStartMs),
        amount: round2(breakdown.udharAmount),
        billTotal: round2(breakdown.billTotal),
        paidAmount: round2(breakdown.paidAmount),
        customerName: String(bill.customerName || "Unnamed Customer").trim(),
        ...(bill.customerPhone ? { customerPhone: String(bill.customerPhone).trim() } : {}),
        ...(bill.udhaarNote || bill.note ? { note: String(bill.udhaarNote || bill.note).trim() } : {}),
        recordedBy: actor.name,
        ...(actor.email ? { recordedByEmail: actor.email } : {}),
        ...(itemsSummary ? { itemsSummary } : {}),
      });
      const dp = dailyMap.get(dayIso);
      if (dp) dp.udharAdded = round2(dp.udharAdded + breakdown.udharAmount);
    }

    const { collectedAmount, ratio } = getBillCollectedShare(bill);
    if (collectedAmount <= 0 || ratio <= 0) continue;

    const { cogs, grossProfit } = computeBillMetrics(bill, resolveItemCost);
    const scaledCogs = round2(cogs * ratio);
    const scaledProfit = round2(grossProfit * ratio);

    // All-time
    allAcc.revenue += collectedAmount;
    allAcc.cogs += scaledCogs;
    allAcc.grossProfit += scaledProfit;
    allAcc.billsCount += 1;

    // Today
    if (ts >= todayStartMs) {
      todayAcc.revenue += collectedAmount;
      todayAcc.cogs += scaledCogs;
      todayAcc.grossProfit += scaledProfit;
      todayAcc.billsCount += 1;
    }

    // Last 7 days
    if (ts >= window7StartMs) {
      d7Acc.revenue += collectedAmount;
      d7Acc.cogs += scaledCogs;
      d7Acc.grossProfit += scaledProfit;
      d7Acc.billsCount += 1;
    }

    // 30-day window (matches dailySeries30d)
    const dailyBucket = dailyMap.get(dayIso);
    if (dailyBucket) {
      dailyBucket.revenue = round2(dailyBucket.revenue + collectedAmount);
      dailyBucket.cogs = round2(dailyBucket.cogs + scaledCogs);
      dailyBucket.grossProfit = round2(dailyBucket.grossProfit + scaledProfit);
      dailyBucket.billsCount += 1;

      d30Acc.revenue += collectedAmount;
      d30Acc.cogs += scaledCogs;
      d30Acc.grossProfit += scaledProfit;
      d30Acc.billsCount += 1;

      // Cashier breakdown (30d)
      const actor = resolveActor(bill);
      const cKey = (actor.email || actor.name).toLowerCase();
      const cStat = cashier30Map.get(cKey) || {
        name: actor.name,
        email: actor.email,
        billsCount: 0,
        revenue: 0,
        profit: 0,
      };
      cStat.billsCount += 1;
      cStat.revenue = round2(cStat.revenue + collectedAmount);
      cStat.profit = round2(cStat.profit + scaledProfit);
      cashier30Map.set(cKey, cStat);

      // Per-item & per-category breakdown (30d)
      const items = Array.isArray(bill.items) ? bill.items : [];
      for (const item of items) {
        const qty = Math.max(0, Number(item?.quantity) || 0);
        if (qty <= 0) continue;
        const sellPrice = Math.max(0, Number(item?.price) || 0);
        const unitCost = resolveItemCost(item);
        const itemRev = round2(sellPrice * qty * ratio);
        const itemProf = unitCost > 0 ? round2((sellPrice - unitCost) * qty * ratio) : 0;

        const pid = String(item?.productId || item?.id || "").trim();
        const name = String(item?.name || "Item").trim();
        const matchedProd =
          (pid && byId.get(pid.toLowerCase())) || (name && byName.get(name.toLowerCase()));
        const cat = normalizeCategory(matchedProd?.category, name);
        const pKey = (pid || name).toLowerCase();

        const pStat = prod30Map.get(pKey) || {
          id: pid || matchedProd?.id || pKey,
          name: matchedProd?.name || name,
          category: cat,
          unitsSold: 0,
          revenue: 0,
          profit: 0,
          stock: Math.max(0, Number(matchedProd?.stock) || 0),
          price: Math.max(0, Number(matchedProd?.price ?? sellPrice) || 0),
          costPrice: unitCost || resolveEffectiveUnitCost(matchedProd, savedBuyPrices),
        };
        pStat.unitsSold += qty;
        pStat.revenue = round2(pStat.revenue + itemRev);
        pStat.profit = round2(pStat.profit + itemProf);
        prod30Map.set(pKey, pStat);

        const cEntry = cat30Map.get(cat) || {
          category: cat,
          revenue: 0,
          profit: 0,
          unitsSold: 0,
          productCount: 0,
          stockUnits: 0,
        };
        cEntry.revenue = round2(cEntry.revenue + itemRev);
        cEntry.profit = round2(cEntry.profit + itemProf);
        cEntry.unitsSold += qty;
        cat30Map.set(cat, cEntry);
      }
    }

    // 12-month bucket
    const mBucket = monthlyMap.get(monthKey);
    if (mBucket) {
      mBucket.revenue = round2(mBucket.revenue + collectedAmount);
      mBucket.grossProfit = round2(mBucket.grossProfit + scaledProfit);
      mBucket.billsCount += 1;
    }
  }

  // Fold Other Costs (operating expenses vs standalone Udhar / due / borrow records)
  for (const cost of otherCosts) {
    if (!cost || typeof cost !== "object") continue;
    const amount = Math.max(0, Number(cost.amount) || 0);
    if (amount <= 0) continue;
    const ts = toTimestamp(cost.date ?? cost.timestamp ?? cost.createdAt);
    const dayIso = formatDateIso(ts);
    const dObj = new Date(ts);
    const monthKey = !Number.isNaN(dObj.getTime())
      ? `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, "0")}`
      : "";

    if (isUdharOtherCost(cost)) {
      const linkedId = String(cost.linkedBillId || "").trim();
      if (!linkedId || !linkedUdharBillIds.has(linkedId)) {
        const actor = resolveActor(cost);
        udharRecords.push({
          id: String(cost.id || ""),
          source: "other_cost",
          category: String(cost.category || "borrow").trim(),
          dateIso: dayIso,
          timeStr: formatTimeShort(ts),
          timestamp: ts,
          daysAgo: computeDaysAgo(ts, todayStartMs),
          amount: round2(amount),
          customerName: String(cost.customerName || cost.title || "Customer Due").trim(),
          ...(cost.customerPhone ? { customerPhone: String(cost.customerPhone).trim() } : {}),
          ...(cost.udhaarNote || cost.note
            ? { note: String(cost.udhaarNote || cost.note).trim() }
            : cost.title && cost.customerName && cost.title !== cost.customerName
              ? { note: String(cost.title).trim() }
              : {}),
          recordedBy: actor.name,
          ...(actor.email ? { recordedByEmail: actor.email } : {}),
        });
      }
      continue;
    }

    if (!isOperatingExpense(cost)) continue;

    allAcc.expenses += amount;
    if (ts >= todayStartMs) todayAcc.expenses += amount;
    if (ts >= window7StartMs) d7Acc.expenses += amount;

    const dp = dailyMap.get(dayIso);
    if (dp) {
      dp.expenses = round2(dp.expenses + amount);
      d30Acc.expenses += amount;
    } else if (ts >= window30StartMs && ts < anchorStartMs + MS_PER_DAY) {
      d30Acc.expenses += amount;
    }

    const mp = monthlyMap.get(monthKey);
    if (mp) {
      mp.expenses = round2(mp.expenses + amount);
    }
  }

  // Finalize daily & monthly netProfit
  for (const dp of dailySeries30d) {
    dp.netProfit = round2(dp.grossProfit - dp.expenses);
  }
  for (const mp of monthlySeries12m) {
    mp.netProfit = round2(mp.grossProfit - mp.expenses);
  }

  udharRecords.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0) || a.daysAgo - b.daysAgo);
  const totalOutstandingUdhar = round2(udharRecords.reduce((s, r) => s + r.amount, 0));

  const productsWithCostCount = products.filter(
    (p) => resolveEffectiveUnitCost(p, savedBuyPrices) > 0
  ).length;

  return {
    anchorDateIso: formatDateIso(anchorStartMs),
    today: finalizePeriod(todayAcc),
    last7Days: finalizePeriod(d7Acc),
    last30Days: finalizePeriod(d30Acc),
    allTime: {
      ...finalizePeriod(allAcc),
      totalRecordedBills: bills.length,
      ...(Number.isFinite(oldestBillTs) ? { oldestBillDateIso: formatDateIso(oldestBillTs) } : {}),
      ...(newestBillTs > 0 ? { newestBillDateIso: formatDateIso(newestBillTs) } : {}),
    },
    dailySeries30d,
    monthlySeries12m,
    topProducts30d: Array.from(prod30Map.values())
      .sort((a, b) => b.profit - a.profit || b.revenue - a.revenue)
      .slice(0, 15),
    categoryBreakdown30d: Array.from(cat30Map.values()).sort((a, b) => b.revenue - a.revenue),
    cashierBreakdown30d: Array.from(cashier30Map.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 12),
    udharSummary: {
      totalOutstanding: totalOutstandingUdhar,
      activeCount: udharRecords.length,
      records: udharRecords.slice(0, 25),
    },
    productsWithCostCount,
    totalProductsCount: products.length,
  };
}

interface ParsedHistoryQuery {
  targetDaysAgo?: number;
  windowDays?: number;
  targetMonthIndex?: number; // 0..11
  targetDayOfMonth?: number; // 1..31
  targetAmount?: number;
  wantsBills: boolean;
  wantsUdhar: boolean;
  wantsActivity: boolean;
  wantsStockAudit: boolean;
  wantsExpenses: boolean;
  wantsSecurity: boolean;
  wantsConflicts: boolean;
  searchTokens: string[];
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

const QUERY_STOPWORDS = new Set([
  "the", "and", "for", "with", "about", "from", "that", "this", "what", "who",
  "when", "where", "which", "how", "tell", "show", "give", "find", "check",
  "made", "make", "was", "were", "are", "has", "have", "had", "did", "does",
  "can", "you", "all", "last", "past", "ago", "days", "day", "week", "weeks",
  "month", "months", "rupees", "rupee", "rs", "inr", "taka", "bill", "bills",
  "udhar", "udhaar", "credit", "due", "borrow", "stock", "modified", "modify",
  "changed", "change", "edited", "updated", "deleted", "chart", "graph", "profit",
  "sales", "revenue", "please", "want", "see", "like", "also", "then", "there",
]);

export function parseHistoricalQueryIntent(rawPrompt: string): ParsedHistoryQuery {
  const text = String(rawPrompt || "");
  const lower = text.toLowerCase();

  let targetDaysAgo: number | undefined;
  let windowDays: number | undefined;

  // "30 days ago", "7 days ago", "1 day ago"
  const daysAgoMatch = lower.match(/\b(\d{1,3})\s*(?:days?|d)\s*(?:ago|back|before)\b/);
  if (daysAgoMatch) {
    targetDaysAgo = Number(daysAgoMatch[1]);
  } else if (/\byesterday\b/.test(lower)) {
    targetDaysAgo = 1;
  } else if (/\bday\s+before\s+yesterday\b/.test(lower)) {
    targetDaysAgo = 2;
  } else {
    const weeksAgoMatch = lower.match(/\b(\d{1,2})\s*weeks?\s*(?:ago|back)\b/);
    if (weeksAgoMatch) {
      targetDaysAgo = Number(weeksAgoMatch[1]) * 7;
    } else if (/\ba\s+week\s+ago\b/.test(lower)) {
      targetDaysAgo = 7;
    } else if (/\ba\s+month\s+ago\b/.test(lower)) {
      targetDaysAgo = 30;
    }
  }

  // "last 30 days", "past 7 days", "of 30 days", "30-day"
  const windowMatch =
    lower.match(/\b(?:last|past|over|of|for)\s+(?:the\s+)?(\d{1,3})\s*days?\b/) ||
    lower.match(/\b(\d{1,3})[\s-]*day\b/);
  if (windowMatch && targetDaysAgo === undefined) {
    windowDays = Number(windowMatch[1]);
  } else if (/\b(?:last|past|this)\s+week\b/.test(lower) && targetDaysAgo === undefined) {
    windowDays = 7;
  } else if (/\b(?:last|past|this)\s+month\b/.test(lower) && targetDaysAgo === undefined) {
    windowDays = 30;
  }

  // Explicit date e.g. "14 Nov", "Nov 14", "14 November"
  let targetMonthIndex: number | undefined;
  let targetDayOfMonth: number | undefined;
  const dmMatch = lower.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/
  );
  const mdMatch = lower.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?\b/
  );
  if (dmMatch) {
    targetDayOfMonth = Number(dmMatch[1]);
    targetMonthIndex = MONTH_NAME_MAP[dmMatch[2]];
  } else if (mdMatch) {
    targetMonthIndex = MONTH_NAME_MAP[mdMatch[1]];
    targetDayOfMonth = Number(mdMatch[2]);
  } else {
    const isoMatch = lower.match(/\b20\d{2}-(\d{2})-(\d{2})\b/);
    if (isoMatch) {
      targetMonthIndex = Number(isoMatch[1]) - 1;
      targetDayOfMonth = Number(isoMatch[2]);
    }
  }

  // Explicit money amount: "40 rupees", "₹40", "rs 40", "40 rs", "40/-", "40 taka"
  let targetAmount: number | undefined;
  const amtMatch =
    lower.match(/(?:₹|rs\.?\s*|inr\s*)(\d+(?:\.\d{1,2})?)/) ||
    lower.match(/\b(\d+(?:\.\d{1,2})?)\s*(?:rupees?|rs\.?|\/-|taka|bucks|inr)\b/) ||
    lower.match(/\b(?:of|for|worth|amount)\s+(\d+(?:\.\d{1,2})?)\b/);
  if (amtMatch) {
    const parsed = Number(amtMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      targetAmount = parsed;
    }
  }

  const wantsUdhar = /\b(udhar|udhaar|credit|baki|baaki|due|dues|borrow|borrowed|unpaid|pending\s+payment|owes?)\b/i.test(lower);
  const wantsStockAudit =
    /\b(modif(?:y|ied|ication)|chang(?:e|ed)|edit(?:ed)?|updat(?:e|ed)|delet(?:e|ed)|remov(?:e|ed)|restock(?:ed)?|audit|activity|log|logs|who\s+(?:added|updated|changed|modified|deleted|edited|cleared|reset|set))\b/i.test(
      lower
    );
  const wantsActivity =
    wantsStockAudit ||
    /\b(history|trail|action|actions|happened|did\s+what|who\s+did)\b/i.test(lower);
  const wantsBills =
    wantsUdhar ||
    targetDaysAgo !== undefined ||
    targetAmount !== undefined ||
    /\b(bill|bills|receipt|receipts|order|orders|sale|sales|transaction|transactions|invoice|customer|sold|cashier)\b/i.test(
      lower
    );
  const wantsExpenses =
    wantsUdhar ||
    targetAmount !== undefined ||
    /\b(expense|expenses|cost|costs|spend|spent|outlay|paid|other\s+cost)\b/i.test(lower);
  const wantsSecurity =
    /\b(security|alert|alerts|failed\s+login|pin|hack|intruder|attempt|attempts|blocked)\b/i.test(lower);
  const wantsConflicts =
    /\b(conflict|conflicts|offline|sync\s+fail|rejected\s+bill)\b/i.test(lower);

  const searchTokens = Array.from(
    new Set(
      lower
        .replace(/[^a-z0-9\u0980-\u09FF\u0900-\u097F\s]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !QUERY_STOPWORDS.has(t) && !/^\d+$/.test(t))
    )
  ).slice(0, 10);

  return {
    targetDaysAgo,
    windowDays,
    targetMonthIndex,
    targetDayOfMonth,
    targetAmount,
    wantsBills,
    wantsUdhar,
    wantsActivity,
    wantsStockAudit,
    wantsExpenses,
    wantsSecurity,
    wantsConflicts,
    searchTokens,
  };
}

/**
 * High-precision historical search across ALL loaded bills, Udhar records, expenses,
 * activity logs, security alerts, and sync conflicts — strictly for Admins.
 */
export function searchStoreHistoryForAdmin(params: {
  prompt: string;
  history?: Array<{ role?: string; content?: string }>;
  products: any[];
  bills: any[];
  otherCosts: any[];
  accounts: any[];
  activityLogs: any[];
  securityAlerts?: any[];
  syncConflicts?: any[];
  nowMs?: number;
  savedBuyPrices?: Record<string, number>;
}): StoreQueryMatches {
  const nowMs = params.nowMs ?? Date.now();
  const todayStartMs = startOfLocalDayMs(nowMs);
  const savedBuyPrices = resolveSavedBuyPrices(params.savedBuyPrices);
  const { resolveItemCost } = buildProductLookup(params.products || [], savedBuyPrices);
  const { resolveActor } = resolveAccountLookup(params.accounts || []);

  const recentUserHistory = (params.history || [])
    .filter((h) => h?.role === "user" && h?.content)
    .slice(-2)
    .map((h) => String(h.content))
    .join(" ");
  const query = parseHistoricalQueryIntent(`${params.prompt || ""} ${recentUserHistory}`.trim());
  const promptOnlyQuery = parseHistoricalQueryIntent(params.prompt || "");
  // Prefer explicit date/amount from current prompt over older turns
  const targetDaysAgo = promptOnlyQuery.targetDaysAgo ?? query.targetDaysAgo;
  const windowDays = promptOnlyQuery.windowDays ?? query.windowDays;
  const targetAmount = promptOnlyQuery.targetAmount ?? query.targetAmount;
  const targetMonthIndex = promptOnlyQuery.targetMonthIndex ?? query.targetMonthIndex;
  const targetDayOfMonth = promptOnlyQuery.targetDayOfMonth ?? query.targetDayOfMonth;

  const hasHistoryIntent =
    query.wantsBills ||
    query.wantsUdhar ||
    query.wantsActivity ||
    query.wantsExpenses ||
    query.wantsSecurity ||
    query.wantsConflicts ||
    targetDaysAgo !== undefined ||
    windowDays !== undefined ||
    targetAmount !== undefined ||
    (targetMonthIndex !== undefined && targetDayOfMonth !== undefined);
  if (!hasHistoryIntent) {
    return {
      querySummary: "no historical lookup requested",
      matchedBills: [],
      matchedUdhar: [],
      matchedActivityLogs: [],
      matchedExpenses: [],
      matchedSecurityAlerts: [],
      matchedSyncConflicts: [],
    };
  }

  const scoreTimestamp = (ts: number): number => {
    if (!ts) return 0;
    const daysAgo = computeDaysAgo(ts, todayStartMs);
    const d = new Date(ts);
    let score = 0;

    if (targetMonthIndex !== undefined && targetDayOfMonth !== undefined) {
      if (d.getMonth() === targetMonthIndex && d.getDate() === targetDayOfMonth) {
        score += 120;
      } else if (d.getMonth() === targetMonthIndex && Math.abs(d.getDate() - targetDayOfMonth) <= 2) {
        score += 45;
      }
    }

    if (targetDaysAgo !== undefined) {
      const diff = Math.abs(daysAgo - targetDaysAgo);
      if (diff === 0) score += 110;
      else if (diff === 1) score += 75;
      else if (diff === 2) score += 45;
      else if (diff <= 4) score += 15;
    } else if (windowDays !== undefined) {
      if (daysAgo <= windowDays) score += 25;
    }

    return score;
  };

  const scoreAmount = (...candidates: Array<number | undefined>): number => {
    if (targetAmount === undefined) return 0;
    let best = 0;
    for (const c of candidates) {
      if (c === undefined || !Number.isFinite(c) || c <= 0) continue;
      const diff = Math.abs(c - targetAmount);
      if (diff < 0.01) best = Math.max(best, 120);
      else if (diff <= Math.max(2, targetAmount * 0.05)) best = Math.max(best, 50);
    }
    return best;
  };

  const scoreText = (haystack: string): number => {
    if (!haystack || query.searchTokens.length === 0) return 0;
    const h = haystack.toLowerCase();
    let score = 0;
    for (const tok of query.searchTokens) {
      if (h.includes(tok)) score += 35;
    }
    return score;
  };

  // 1. Search ALL Bills
  const scoredBills: Array<{ score: number; ts: number; match: HistoricalBillMatch }> = [];
  for (const b of params.bills || []) {
    if (!b || typeof b !== "object") continue;
    const ts = toTimestamp(b.date ?? b.timestamp ?? b.createdAt);
    const daysAgo = computeDaysAgo(ts, todayStartMs);
    const breakdown = getBillUdharBreakdown(b);
    const { collectedAmount, ratio } = getBillCollectedShare(b);
    const { grossProfit } = computeBillMetrics(b, resolveItemCost);
    const actor = resolveActor(b);
    const itemsSummary = (Array.isArray(b.items) ? b.items : [])
      .slice(0, 8)
      .map((i: any) => `${Number(i?.quantity) || 1}x ${String(i?.name || "Item")} (₹${Number(i?.price) || 0})`)
      .join(", ");

    let score =
      scoreTimestamp(ts) +
      scoreAmount(Number(b.total), breakdown.udharAmount, breakdown.paidAmount) +
      scoreText(
        `${b.id || ""} ${b.customerName || ""} ${b.customerPhone || ""} ${b.udhaarNote || ""} ${actor.name} ${actor.email} ${itemsSummary}`
      );
    if (query.wantsUdhar && breakdown.isUdhar) score += 60;

    const includeBecauseDefault =
      query.wantsBills &&
      targetDaysAgo === undefined &&
      targetAmount === undefined &&
      targetMonthIndex === undefined &&
      query.searchTokens.length === 0;

    if (score > 0 || includeBecauseDefault) {
      scoredBills.push({
        score,
        ts,
        match: {
          id: String(b.id || ""),
          dateIso: formatDateIso(ts),
          timeStr: formatTimeShort(ts),
          daysAgo,
          total: round2(Number(b.total) || 0),
          collectedAmount: round2(collectedAmount),
          profit: round2(grossProfit * ratio),
          status: String(b.status || "completed"),
          isUdhar: breakdown.isUdhar,
          ...(breakdown.isUdhar ? { udharAmount: round2(breakdown.udharAmount) } : {}),
          ...(breakdown.isPartialUdhar ? { udharPaidAmount: round2(breakdown.paidAmount) } : {}),
          ...(b.customerName ? { customerName: String(b.customerName).trim() } : {}),
          ...(b.customerPhone ? { customerPhone: String(b.customerPhone).trim() } : {}),
          ...(b.udhaarNote ? { udhaarNote: String(b.udhaarNote).trim() } : {}),
          createdBy: actor.name,
          ...(actor.email ? { createdByEmail: actor.email } : {}),
          itemsSummary,
        },
      });
    }
  }
  scoredBills.sort((a, b) => b.score - a.score || b.ts - a.ts);
  const matchedBills = scoredBills.slice(0, 20).map((s) => s.match);

  // 2. Search ALL Udhar Records (both Udhar bills and due/borrow other_costs)
  const scoredUdhar: Array<{ score: number; ts: number; rec: UdharLedgerSummary["records"][number] }> = [];
  const seenUdharBillIds = new Set<string>();
  for (const b of params.bills || []) {
    const breakdown = getBillUdharBreakdown(b);
    if (!breakdown.isUdhar) continue;
    const ts = toTimestamp(b.date ?? b.timestamp ?? b.createdAt);
    const actor = resolveActor(b);
    const itemsSummary = (Array.isArray(b.items) ? b.items : [])
      .slice(0, 6)
      .map((i: any) => `${Number(i?.quantity) || 1}x ${String(i?.name || "Item")}`)
      .join(", ");
    seenUdharBillIds.add(String(b.id || ""));
    const score =
      (query.wantsUdhar ? 30 : 0) +
      scoreTimestamp(ts) +
      scoreAmount(breakdown.udharAmount, Number(b.total), breakdown.paidAmount) +
      scoreText(`${b.customerName || ""} ${b.customerPhone || ""} ${b.udhaarNote || ""} ${actor.name} ${actor.email} ${itemsSummary}`);

    if (score > 0 || query.wantsUdhar) {
      scoredUdhar.push({
        score,
        ts,
        rec: {
          id: String(b.id || ""),
          source: "bill",
          category: String(b.costCategory || "udhar").trim(),
          dateIso: formatDateIso(ts),
          timeStr: formatTimeShort(ts),
          timestamp: ts,
          daysAgo: computeDaysAgo(ts, todayStartMs),
          amount: round2(breakdown.udharAmount),
          billTotal: round2(breakdown.billTotal),
          paidAmount: round2(breakdown.paidAmount),
          customerName: String(b.customerName || "Unnamed Customer").trim(),
          ...(b.customerPhone ? { customerPhone: String(b.customerPhone).trim() } : {}),
          ...(b.udhaarNote ? { note: String(b.udhaarNote).trim() } : {}),
          recordedBy: actor.name,
          ...(actor.email ? { recordedByEmail: actor.email } : {}),
          ...(itemsSummary ? { itemsSummary } : {}),
        },
      });
    }
  }
  for (const c of params.otherCosts || []) {
    if (!isUdharOtherCost(c)) continue;
    const linkedId = String(c.linkedBillId || "").trim();
    if (linkedId && seenUdharBillIds.has(linkedId)) continue;
    const ts = toTimestamp(c.date ?? c.timestamp ?? c.createdAt);
    const actor = resolveActor(c);
    const amt = Math.max(0, Number(c.amount) || 0);
    const score =
      (query.wantsUdhar ? 30 : 0) +
      scoreTimestamp(ts) +
      scoreAmount(amt) +
      scoreText(`${c.title || ""} ${c.customerName || ""} ${c.customerPhone || ""} ${c.udhaarNote || ""} ${actor.name} ${actor.email}`);
    if (score > 0 || query.wantsUdhar) {
      scoredUdhar.push({
        score,
        ts,
        rec: {
          id: String(c.id || ""),
          source: "other_cost",
          category: String(c.category || "borrow").trim(),
          dateIso: formatDateIso(ts),
          timeStr: formatTimeShort(ts),
          timestamp: ts,
          daysAgo: computeDaysAgo(ts, todayStartMs),
          amount: round2(amt),
          customerName: String(c.customerName || c.title || "Customer Due").trim(),
          ...(c.customerPhone ? { customerPhone: String(c.customerPhone).trim() } : {}),
          ...(c.udhaarNote ? { note: String(c.udhaarNote).trim() } : c.title && c.customerName && c.title !== c.customerName ? { note: String(c.title).trim() } : {}),
          recordedBy: actor.name,
          ...(actor.email ? { recordedByEmail: actor.email } : {}),
        },
      });
    }
  }
  scoredUdhar.sort((a, b) => b.score - a.score || b.ts - a.ts);
  const matchedUdhar = scoredUdhar.slice(0, 20).map((s) => s.rec);

  // 3. Search ALL Activity / Audit Logs (correctly reading eventType & description!)
  const scoredLogs: Array<{ score: number; ts: number; log: HistoricalActivityMatch }> = [];
  for (const l of params.activityLogs || []) {
    if (!l || typeof l !== "object") continue;
    const ts = toTimestamp(l.timestamp ?? l.date ?? l.createdAt);
    const eventType = String(l.eventType || l.action || "EVENT").trim();
    const description = String(l.description || l.details || "").trim();
    const actor = resolveActor(l);
    const haystack = `${eventType} ${description} ${actor.name} ${actor.email}`;
    let score = scoreTimestamp(ts) + scoreText(haystack);
    if (query.wantsStockAudit && /stock|product|inventory|restock|price|batch|update|edit|add|delete/i.test(haystack)) {
      score += 55;
    }
    if (query.wantsUdhar && /udhar|udhaar|credit|due|borrow/i.test(haystack)) {
      score += 50;
    }
    if (targetAmount !== undefined && haystack.includes(String(targetAmount))) {
      score += 65;
    }

    if (score > 0 || query.wantsActivity) {
      scoredLogs.push({
        score,
        ts,
        log: {
          id: String(l.id || ""),
          dateIso: formatDateIso(ts),
          timeStr: formatTimeShort(ts),
          daysAgo: computeDaysAgo(ts, todayStartMs),
          eventType,
          description: description.slice(0, 260),
          userName: actor.name,
          ...(actor.email ? { userEmail: actor.email } : {}),
        },
      });
    }
  }
  scoredLogs.sort((a, b) => b.score - a.score || b.ts - a.ts);
  const matchedActivityLogs = scoredLogs.slice(0, 30).map((s) => s.log);

  // 4. Search ALL Expenses / Other Costs
  const scoredExpenses: Array<{ score: number; ts: number; exp: HistoricalExpenseMatch }> = [];
  for (const c of params.otherCosts || []) {
    if (!c || typeof c !== "object") continue;
    const ts = toTimestamp(c.date ?? c.timestamp ?? c.createdAt);
    const amt = Math.max(0, Number(c.amount) || 0);
    const actor = resolveActor(c);
    const score =
      scoreTimestamp(ts) +
      scoreAmount(amt) +
      scoreText(`${c.title || ""} ${c.category || ""} ${c.customerName || ""} ${c.udhaarNote || ""} ${actor.name} ${actor.email}`);
    if (score > 0 || query.wantsExpenses) {
      scoredExpenses.push({
        score,
        ts,
        exp: {
          id: String(c.id || ""),
          dateIso: formatDateIso(ts),
          daysAgo: computeDaysAgo(ts, todayStartMs),
          title: String(c.title || "Expense").trim(),
          amount: round2(amt),
          category: String(c.category || "expense").trim(),
          ...(c.customerName ? { customerName: String(c.customerName).trim() } : {}),
          ...(c.customerPhone ? { customerPhone: String(c.customerPhone).trim() } : {}),
          ...(c.udhaarNote ? { note: String(c.udhaarNote).trim() } : {}),
          ...(c.linkedBillId ? { linkedBillId: String(c.linkedBillId).trim() } : {}),
          recordedBy: actor.name,
          ...(actor.email ? { recordedByEmail: actor.email } : {}),
        },
      });
    }
  }
  scoredExpenses.sort((a, b) => b.score - a.score || b.ts - a.ts);
  const matchedExpenses = scoredExpenses.slice(0, 20).map((s) => s.exp);

  // 5. Security Alerts & Sync Conflicts
  const matchedSecurityAlerts = (params.securityAlerts || [])
    .slice(0, query.wantsSecurity ? 20 : 8)
    .map((a: any) => {
      const ts = toTimestamp(a?.timestamp ?? a?.date);
      return {
        id: String(a?.id || ""),
        dateIso: formatDateIso(ts),
        daysAgo: computeDaysAgo(ts, todayStartMs),
        userName: String(a?.userName || "Unknown User").trim(),
      };
    });

  const matchedSyncConflicts = (params.syncConflicts || [])
    .slice(0, query.wantsConflicts ? 15 : 6)
    .map((c: any) => {
      const ts = toTimestamp(c?.failedAt ?? c?.billDate ?? c?.timestamp);
      return {
        id: String(c?.id || ""),
        billId: String(c?.billId || ""),
        dateIso: formatDateIso(ts),
        daysAgo: computeDaysAgo(ts, todayStartMs),
        total: round2(Number(c?.total) || 0),
        userName: String(c?.userName || c?.userEmail || "Staff").trim(),
        reason: String(c?.reason || "Stock conflict").slice(0, 140),
        status: String(c?.status || "pending"),
      };
    });

  const summaryParts: string[] = [];
  if (targetDaysAgo !== undefined) summaryParts.push(`target ~${targetDaysAgo}d ago`);
  if (windowDays !== undefined) summaryParts.push(`last ${windowDays}d`);
  if (targetAmount !== undefined) summaryParts.push(`amount ₹${targetAmount}`);
  if (query.wantsUdhar) summaryParts.push("udhar/credit");
  if (query.wantsStockAudit) summaryParts.push("stock/audit trail");
  if (query.searchTokens.length > 0) summaryParts.push(`terms: ${query.searchTokens.slice(0, 5).join(", ")}`);

  return {
    querySummary: summaryParts.length > 0 ? summaryParts.join(" | ") : "general store history",
    ...(targetDaysAgo !== undefined ? { requestedDaysAgo: targetDaysAgo } : {}),
    ...(windowDays !== undefined ? { requestedWindowDays: windowDays } : {}),
    ...(targetAmount !== undefined ? { requestedAmount: targetAmount } : {}),
    matchedBills,
    matchedUdhar,
    matchedActivityLogs,
    matchedExpenses,
    matchedSecurityAlerts,
    matchedSyncConflicts,
  };
}

/**
 * Builds the complete, strictly RBAC-enforced StoreContext payload.
 * - Permanent Admins (`isAdmin === true || isSuperAdmin === true`): full store visibility,
 *   30-day & 12-month analytics, buy prices, full historical search matches, audit logs,
 *   staff accounts, Udhar ledger, security alerts, and sync conflicts.
 * - Standard Users (`isAdmin !== true`): strictly stripped down to public selling catalog
 *   (no buy prices/margins) and ONLY their own bills from today (no profit/costPrice).
 */
export function buildRoleAwareStoreContext(input: RoleAwareContextInput) {
  const nowMs = input.nowMs ?? Date.now();
  const todayStartMs = startOfLocalDayMs(nowMs);
  const hasPrompt = Boolean(String(input.prompt || "").trim());
  const intent = classifyStoreContextIntent(input.prompt || "", input.history || []);
  const savedBuyPrices = intent.needsStoreData ? resolveSavedBuyPrices(input.savedBuyPrices) : {};

  // Fail-closed: only explicitly verified permanent Admins/SuperAdmins receive admin visibility
  const isAdmin = Boolean(input.currentUser?.isAdmin || input.currentUser?.isSuperAdmin);
  const isSuperAdmin = Boolean(input.currentUser?.isSuperAdmin);
  const currentUser = input.currentUser
    ? {
        uid: String(input.currentUser.uid || ""),
        displayName: String(input.currentUser.displayName || "Store User"),
        email: String(input.currentUser.email || ""),
        isAdmin,
        isSuperAdmin,
        role: isSuperAdmin
          ? "Owner & Super Admin"
          : isAdmin
          ? "Admin"
          : "Standard User (Staff)",
      }
    : {
        uid: "",
        displayName: "Guest User",
        email: "",
        isAdmin: false,
        isSuperAdmin: false,
        role: "Standard User (Staff)",
      };

  const products = Array.isArray(input.products) ? input.products : [];
  const bills = Array.isArray(input.bills) ? input.bills : [];

  if (hasPrompt && !intent.needsStoreData) {
    return {
      accessLevel: isAdmin ? ("admin" as const) : ("staff" as const),
      products: [],
      recentBills: [],
      otherCosts: [],
      accounts: [],
      activityLogs: [],
      securityAlerts: [],
      syncConflicts: [],
      totalRevenueToday: 0,
      billsCountToday: 0,
      currentUser,
    };
  }

  if (!hasPrompt) {
    const compactProducts = products.slice(0, isAdmin ? 150 : 120).map((p) => ({
      id: String(p?.id || ""),
      name: String(p?.name || ""),
      price: Math.max(0, Number(p?.price) || 0),
      ...(isAdmin ? { costPrice: Math.max(0, Number(p?.costPrice) || 0) } : {}),
      stock: Math.max(0, Number(p?.stock) || 0),
      category: normalizeCategory(p?.category, p?.name),
      ...(isAdmin ? { soldCount: Math.max(0, Number(p?.soldCount) || 0) } : {}),
    }));
    return {
      accessLevel: isAdmin ? ("admin" as const) : ("staff" as const),
      products: compactProducts,
      recentBills: [],
      otherCosts: [],
      accounts: isAdmin ? (input.accounts || []).slice(0, 30) : [],
      activityLogs: [],
      securityAlerts: [],
      syncConflicts: [],
      totalRevenueToday: 0,
      billsCountToday: 0,
      currentUser,
    };
  }

  if (!isAdmin) {
    // STRICT STAFF / NORMAL USER SCOPE:
    // - Selling catalog only (NO costPrice, NO batches, NO profit)
    // - Own bills from today only (NO other staff's bills, NO historical bills, NO Udhar ledger, NO expenses, NO logs, NO accounts)
    const userUid = currentUser.uid.trim();
    const userEmail = currentUser.email.trim().toLowerCase();

    const staffProducts = (intent.needsCatalog || !hasPrompt ? products.slice(0, 120) : []).map((p) => ({
      id: String(p?.id || ""),
      name: String(p?.name || ""),
      price: Math.max(0, Number(p?.price) || 0),
      stock: Math.max(0, Number(p?.stock) || 0),
      category: normalizeCategory(p?.category, p?.name),
    }));

    const ownTodayBills = (intent.needsBills || !hasPrompt ? bills : [])
      .filter((b) => {
        if (!b || typeof b !== "object") return false;
        const ts = toTimestamp(b.date ?? b.timestamp ?? b.createdAt);
        if (ts < todayStartMs) return false;
        const bUid = String(b.userId || "").trim();
        const bEmail = String(b.userEmail || "").trim().toLowerCase();
        return (userUid && bUid === userUid) || (userEmail && bEmail === userEmail);
      })
      .slice(0, 8)
      .map((b) => ({
        id: String(b.id || ""),
        total: Math.max(0, Number(b.total) || 0),
        date: toTimestamp(b.date ?? b.timestamp ?? b.createdAt),
        status: String(b.status || "completed"),
        items: (Array.isArray(b.items) ? b.items : []).slice(0, 10).map((i: any) => ({
          productId: String(i?.productId || i?.id || ""),
          name: String(i?.name || "Item"),
          price: Math.max(0, Number(i?.price) || 0),
          quantity: Math.max(1, Number(i?.quantity) || 1),
        })),
      }));

    return {
      accessLevel: "staff" as const,
      products: staffProducts,
      recentBills: ownTodayBills,
      otherCosts: [],
      accounts: [],
      activityLogs: [],
      securityAlerts: [],
      syncConflicts: [],
      totalRevenueToday: 0,
      billsCountToday: ownTodayBills.length,
      currentUser,
    };
  }

  // FULL ADMINISTRATOR SCOPE:
  const { resolveActor } = resolveAccountLookup(input.accounts || []);
  const analytics = intent.needsAnalytics
    ? computeAdminStoreAnalytics({
        products,
        bills,
        otherCosts: input.otherCosts || [],
        accounts: input.accounts || [],
        nowMs,
        savedBuyPrices,
      })
    : undefined;

  const queryMatches = intent.needsHistory
    ? searchStoreHistoryForAdmin({
        prompt: input.prompt || "",
        history: input.history || [],
        products,
        bills,
        otherCosts: input.otherCosts || [],
        accounts: input.accounts || [],
        activityLogs: input.activityLogs || [],
        securityAlerts: input.securityAlerts || [],
        syncConflicts: input.syncConflicts || [],
        nowMs,
        savedBuyPrices,
      })
    : undefined;

  const adminProducts = (intent.needsCatalog || !hasPrompt ? products.slice(0, 150) : []).map((p) => {
    const costPrice = resolveEffectiveUnitCost(p, savedBuyPrices);
    return {
      id: String(p?.id || ""),
      name: String(p?.name || ""),
      price: Math.max(0, Number(p?.price) || 0),
      costPrice,
      stock: Math.max(0, Number(p?.stock) || 0),
      category: normalizeCategory(p?.category, p?.name),
      soldCount: Math.max(0, Number(p?.soldCount) || 0),
    };
  });

  const recentBills = (intent.needsBills || !hasPrompt ? bills.slice(0, 20) : []).map((b) => {
    const ts = toTimestamp(b?.date ?? b?.timestamp ?? b?.createdAt);
    const breakdown = getBillUdharBreakdown(b);
    const actor = resolveActor(b);
    return {
      id: String(b?.id || ""),
      total: Math.max(0, Number(b?.total) || 0),
      date: ts,
      dateIso: formatDateIso(ts),
      daysAgo: computeDaysAgo(ts, todayStartMs),
      status: String(b?.status || "completed"),
      isUdhar: breakdown.isUdhar,
      ...(breakdown.isUdhar ? { udharAmount: round2(breakdown.udharAmount) } : {}),
      ...(breakdown.isPartialUdhar ? { udharPaidAmount: round2(breakdown.paidAmount) } : {}),
      ...(b?.customerName ? { customerName: String(b.customerName).trim() } : {}),
      ...(b?.customerPhone ? { customerPhone: String(b.customerPhone).trim() } : {}),
      ...(b?.udhaarNote ? { udhaarNote: String(b.udhaarNote).trim() } : {}),
      userName: actor.name,
      userEmail: actor.email,
      items: (Array.isArray(b?.items) ? b.items : []).slice(0, 10).map((i: any) => ({
        productId: String(i?.productId || i?.id || ""),
        name: String(i?.name || "Item"),
        price: Math.max(0, Number(i?.price) || 0),
        costPrice: Math.max(0, Number(i?.costPrice) || 0),
        quantity: Math.max(1, Number(i?.quantity) || 1),
      })),
    };
  });

  const normalizedExpenses = (intent.needsExpenses || !hasPrompt ? input.otherCosts || [] : []).slice(0, 30).map((c) => {
    const ts = toTimestamp(c?.date ?? c?.timestamp ?? c?.createdAt);
    const actor = resolveActor(c);
    return {
      id: String(c?.id || ""),
      title: String(c?.title || "Expense").trim(),
      amount: Math.max(0, Number(c?.amount) || 0),
      category: String(c?.category || "expense").trim(),
      date: ts,
      dateIso: formatDateIso(ts),
      daysAgo: computeDaysAgo(ts, todayStartMs),
      ...(c?.customerName ? { customerName: String(c.customerName).trim() } : {}),
      ...(c?.customerPhone ? { customerPhone: String(c.customerPhone).trim() } : {}),
      ...(c?.udhaarNote ? { udhaarNote: String(c.udhaarNote).trim() } : {}),
      ...(c?.linkedBillId ? { linkedBillId: String(c.linkedBillId).trim() } : {}),
      recordedBy: actor.name,
      recordedByEmail: actor.email,
    };
  });

  const normalizedLogs = (intent.needsActivity || !hasPrompt ? input.activityLogs || [] : []).slice(0, 35).map((l) => {
    const ts = toTimestamp(l?.timestamp ?? l?.date ?? l?.createdAt);
    const actor = resolveActor(l);
    return {
      id: String(l?.id || ""),
      eventType: String(l?.eventType || l?.action || "EVENT").trim(),
      description: String(l?.description || l?.details || "").slice(0, 260),
      userName: actor.name,
      userEmail: actor.email,
      timestamp: ts,
      dateIso: formatDateIso(ts),
      daysAgo: computeDaysAgo(ts, todayStartMs),
    };
  });

  const normalizedAccounts = (intent.needsStaff || !hasPrompt ? input.accounts || [] : []).slice(0, 30).map((a) => ({
    uid: String(a?.uid || ""),
    displayName: String(a?.displayName || "User"),
    email: String(a?.email || ""),
    role: String(a?.role || (a?.isAdmin ? "Admin" : "Standard User")),
    isAdmin: Boolean(a?.isAdmin),
    isSuperAdmin: Boolean(a?.isSuperAdmin),
    isOnline: Boolean(a?.isOnline),
    isBlocked: Boolean(a?.isBlocked),
  }));

  return {
    accessLevel: "admin" as const,
    products: adminProducts,
    recentBills,
    otherCosts: normalizedExpenses,
    accounts: normalizedAccounts,
    activityLogs: normalizedLogs,
    securityAlerts: queryMatches?.matchedSecurityAlerts || [],
    syncConflicts: queryMatches?.matchedSyncConflicts || [],
    totalRevenueToday: analytics?.today.revenue || 0,
    billsCountToday: analytics?.today.billsCount || 0,
    ...(analytics ? { analytics } : {}),
    ...(queryMatches ? { queryMatches } : {}),
    currentUser,
  };
}

/**
 * Builds a compact, strictly RBAC-guarded ground-truth store data bridge (~<=900 chars)
 * for legacy or edge AI endpoints that may not yet read `storeContext.analytics` / `queryMatches`.
 * Returns "" for non-admin sessions or prompts that don't query analytics/history/udhaar.
 */
export function buildEdgeAnalyticsPromptBridge(
  rawPrompt: string,
  context?: {
    accessLevel?: string;
    analytics?: AdminStoreAnalytics;
    queryMatches?: StoreQueryMatches;
    currentUser?: { isAdmin?: boolean; isSuperAdmin?: boolean } | null;
  }
): string {
  const isAdmin = Boolean(
    context?.currentUser?.isAdmin ||
      context?.currentUser?.isSuperAdmin ||
      context?.accessLevel === "admin"
  );
  if (!isAdmin) return "";

  const prompt = String(rawPrompt || "").trim();
  if (!prompt || prompt.includes("[VERIFIED STORE DATA]")) return "";

  const lower = prompt.toLowerCase();
  const analytics = context?.analytics;
  const qm = context?.queryMatches;

  const wantsAnalytics =
    /\b(profit|margin|loss|revenue|sale|sales|chart|graph|trend|analytics|dashboard|report|summary|30\s*days?|last\s+month|this\s+month|month|monthly|week|weekly|insight|insights|performance|overview|earning|earnings|bikri|lav|labh)\b/i.test(
      lower
    );
  const wantsUdhar =
    /\b(udhar|udhaar|credit|baki|due|dues|borrow|borrowed|debt|owe|owed|outstanding)\b/i.test(
      lower
    );
  const wantsAuditOrBills =
    /\b(days?\s+ago|yesterday|history|historical|last\s+bill|recent\s+bill|modified|audit|who\s+(?:sold|made|billed|changed|updated|added|restocked|deleted))\b/i.test(
      lower
    );

  if (!wantsAnalytics && !wantsUdhar && !wantsAuditOrBills) return "";

  const lines: string[] = [];

  if (
    wantsAnalytics &&
    analytics &&
    analytics.last30Days &&
    analytics.today &&
    analytics.last7Days &&
    analytics.udharSummary
  ) {
    const series = Array.isArray(analytics.dailySeries30d) ? analytics.dailySeries30d : [];
    const firstDate = series[0]?.date || "";
    const lastDate = series[series.length - 1]?.date || analytics.anchorDateIso;
    const activeDays = series.filter((d) => d.billsCount > 0 || d.revenue > 0);
    const peakDay = activeDays.reduce<DailyAnalyticsPoint | null>(
      (best, d) => (!best || d.netProfit > best.netProfit ? d : best),
      null
    );
    const avgDailyProfit =
      activeDays.length > 0
        ? round2((analytics.last30Days.netProfit ?? 0) / activeDays.length)
        : 0;
    const topProds = (analytics.topProducts30d || [])
      .slice(0, 4)
      .map((p) => `${p.name}(rev ₹${p.revenue}, prof ₹${p.profit})`)
      .join(", ");

    lines.push(
      `30d Window (${firstDate}..${lastDate}, ${series.length}d full month): Rev ₹${analytics.last30Days.revenue ?? 0} | COGS ₹${analytics.last30Days.cogs ?? 0} | GrossProf ₹${analytics.last30Days.grossProfit ?? 0} | Exp ₹${analytics.last30Days.expenses ?? 0} | NetProf ₹${analytics.last30Days.netProfit ?? 0} (${analytics.last30Days.marginPct ?? 0}% margin, ${analytics.last30Days.billsCount ?? 0} bills across ${activeDays.length}/30 active days, avg ₹${avgDailyProfit}/active day)`
    );
    if (peakDay) {
      lines.push(
        `Peak Day: ${peakDay.date} (${peakDay.label}) Rev ₹${peakDay.revenue}, NetProf ₹${peakDay.netProfit} (${peakDay.billsCount} bills)`
      );
    }
    lines.push(
      `Today: Rev ₹${analytics.today.revenue ?? 0} (${analytics.today.billsCount ?? 0} bills) | 7d: Rev ₹${analytics.last7Days.revenue ?? 0}, NetProf ₹${analytics.last7Days.netProfit ?? 0} | Udhar: ₹${analytics.udharSummary.totalOutstanding ?? 0} (${analytics.udharSummary.activeCount ?? 0} records)`
    );
    if (topProds) {
      lines.push(`Top 30d Items: ${topProds}`);
    }
    lines.push(
      `RULE: Use these exact 30-day figures for insights; NEVER claim history is empty or profit is ₹0 when bills > 0.`
    );
  }

  if (wantsUdhar) {
    const recs =
      (qm?.matchedUdhar && qm.matchedUdhar.length > 0
        ? qm.matchedUdhar
        : analytics?.udharSummary?.records) || [];
    if (recs.length > 0) {
      const fmtDate = (iso: string) => {
        if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || "";
        const [y, m, d] = iso.split("-").map(Number);
        const mos = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        return `${mos[(m || 1) - 1]} ${d}, ${y}`;
      };
      const formatRec = (u: (typeof recs)[number], idx: number) => {
        const parts = [
          idx === 0 ? `MOST RECENT (#1): ${u.customerName}` : `#${idx + 1} ${u.customerName}`,
          `₹${u.amount}`,
          u.category ? `type:${u.category}` : u.source,
          `${fmtDate(u.dateIso)} (${u.daysAgo}d ago)`,
        ];
        if (u.customerPhone) parts.push(`phone:${u.customerPhone}`);
        if (u.billTotal) parts.push(`bill:₹${u.billTotal},paid:₹${u.paidAmount || 0}`);
        if (u.itemsSummary) parts.push(`items:${u.itemsSummary.slice(0, 70)}`);
        if (u.note) parts.push(`note:${u.note.slice(0, 60)}`);
        if (u.recordedBy && !/^user\s*\(/i.test(u.recordedBy)) parts.push(`by:${u.recordedBy}`);
        return parts.join(" | ");
      };
      const topRecs = recs.slice(0, 4).map(formatRec);
      lines.push(`Udhar Records (strictly newest first):\n${topRecs.join("\n")}`);
      const isEnglishPrompt = !/[\u0980-\u09FF\u0900-\u097F]/.test(prompt);
      lines.push(
        `RULE: ${isEnglishPrompt ? "Reply in English. " : ""}ALWAYS answer MOST RECENT (#1) FIRST with exact customer name, ₹amount, type, date, and all saved details. NEVER emit any \`\`\`action\`\`\` block for read-only lookups.`
      );
    } else {
      lines.push(`Udhar Ledger: 0 active udhaar records.`);
    }
  }

  if (wantsAuditOrBills && !wantsAnalytics && qm) {
    if (qm.matchedBills.length > 0) {
      const topBills = qm.matchedBills
        .slice(0, 3)
        .map(
          (b) =>
            `${b.dateIso} ${b.timeStr} (${b.daysAgo}d ago) ₹${b.total} prof:₹${b.profit} by:${b.createdBy} (${b.itemsSummary.slice(0, 50)})`
        )
        .join("; ");
      lines.push(`Matched Bills: ${topBills}`);
    }
    if (qm.matchedActivityLogs.length > 0) {
      const topLogs = qm.matchedActivityLogs
        .slice(0, 3)
        .map((l) => `${l.dateIso} ${l.eventType} by:${l.userName} ${l.description.slice(0, 60)}`)
        .join("; ");
      lines.push(`Audit Logs: ${topLogs}`);
    }
  }

  if (lines.length === 0) return "";
  return `\n\n[VERIFIED STORE DATA]\n${lines.join("\n")}`.slice(0, 960);
}
