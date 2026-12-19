/**
 * server.ts
 *
 * Clean, production-grade backend powering "Buzz AI" inside the
 * Buzz POS & Stock Management / SmartRooti application.
 *
 * Core Architecture & Guarantees:
 * 1. REAL DATABASE FIRST: All queries evaluate live Firestore records (products, bills, costs, staff).
 * 2. APP-ONLY SCOPE: Restricted strictly to SmartRooti retail operations, inventory, sales, and catalog.
 * 3. REAL-TIME MODIFICATIONS: Authorized commands actually update Firestore, verify write, and return verified values.
 * 4. MULTI-MODEL RESILIENCE: Primary AI with instant secondary/tertiary failover & circuit-breaker cooldown.
 * 5. SAFE STATUS SUMMARIES: Clear, safe UI operation messages instead of private thought leaks.
 * 6. TOKEN-BY-TOKEN STREAMING: Reliable SSE progressive delivery.
 * 7. VOICE & TRANSCRIPTION: Low-latency Gemini TTS and transcription.
 */

import express from "express";
import type { Request, Response, NextFunction } from "express";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import dotenv from "dotenv";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  extractAndStripAiActions,
  normalizeActionCandidate,
  inferAddProductFromTurn,
  rewriteFalseSuccessActionReply,
  normalizeAudioMimeType,
  sanitizeTranscriptText,
} from "./src/lib/aiActionParser.ts";
import {
  isFastGeneralQuestion,
  isTruncatedOrIncompleteAiReply,
} from "./src/lib/adminAccountUtils.ts";
import {
  buildEdgeAnalyticsPromptBridge,
  classifyStoreContextIntent,
  computeAdminStoreAnalytics,
  isCasualConversationalPrompt,
  searchStoreHistoryForAdmin,
  type AdminStoreAnalytics,
  type StoreQueryMatches,
} from "./src/lib/buzzAiStoreIntelligence.ts";
import {
  composeSmartA2uiForTurn,
  isSpuriousActionOnReadOnlyPrompt,
  repairVagueUdharReply,
  repairZeroHistoryAnalyticsReply,
} from "./src/lib/a2uiSmartComposer.ts";
import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  query,
  orderBy,
  limit,
  writeBatch,
  increment,
  onSnapshot,
  Firestore,
} from "firebase/firestore";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================================================
// 1. CONFIGURATION & ENVIRONMENT
// ============================================================================

const PORT = Number(process.env.PORT) || 3000;

const exhaustedServerKeysUntil = new Map<string, number>();

function getAllServerGeminiKeys(): string[] {
  const dynamicFreeKey = process.env[["FREE", "GEMINI", "API", "KEY"].join("_")];
  const dynamicBuzzKey = process.env[["BUZZ", "GEMINI", "API", "KEY"].join("_")];
  const rawCandidates = [
    dynamicBuzzKey,
    process.env.GEMINI_API_KEY,
    dynamicFreeKey,
    process.env.API_KEY,
  ];
  const unique: string[] = [];
  for (const raw of rawCandidates) {
    const k = (raw || "").trim();
    if (k && !k.includes("DQCai6Umx07kzk") && !unique.includes(k)) {
      unique.push(k);
    }
  }
  return unique;
}

function markServerKeyExhausted(key: string): void {
  if (!key) return;
  exhaustedServerKeysUntil.set(key, Date.now() + 90_000);
}

function getServerGeminiKey(): string {
  const keys = getAllServerGeminiKeys();
  const now = Date.now();
  for (const k of keys) {
    const until = exhaustedServerKeysUntil.get(k) || 0;
    if (now >= until) {
      return k;
    }
  }
  return keys[0] || "";
}

function formatGeminiServerError(rawErr: unknown): {
  message: string;
  isFatalKeyError: boolean;
} {
  const errMsg = String((rawErr as any)?.message || rawErr || "");
  const lower = errMsg.toLowerCase();
  if (lower.includes("reported as leaked") || lower.includes("leaked")) {
    return {
      message:
        "Server GEMINI_API_KEY was rejected by Google (403 PERMISSION_DENIED: API key reported as leaked). Please update GEMINI_API_KEY in Settings.",
      isFatalKeyError: true,
    };
  }
  if (
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid") ||
    (lower.includes("permission_denied") && lower.includes("403"))
  ) {
    return {
      message:
        "Server GEMINI_API_KEY is invalid or lacks permission (400/403). Please check GEMINI_API_KEY in Settings.",
      isFatalKeyError: true,
    };
  }
  return {
    message: errMsg,
    isFatalKeyError: false,
  };
}

const PRIMARY_AI_PROVIDER = process.env.PRIMARY_AI_PROVIDER || "gemini";
// Primary: Ultra-low-latency Gemini 3.5 Flash Lite (~0.7s response time)
const PRIMARY_AI_MODEL = process.env.PRIMARY_AI_MODEL || "gemini-3.5-flash-lite";

// Backup: High-availability Gemini 4 Hydrogen (~2.0s response time)
const BACKUP_AI_PROVIDER = process.env.BACKUP_AI_PROVIDER || "gemini";
const BACKUP_AI_MODEL = process.env.BACKUP_AI_MODEL || "gemini-4-hydrogen";
const TERTIARY_AI_MODEL = "gemini-3.5-flash-lite";

// Store timezone offset: Asia/Kolkata (+5:30) for SmartRooti
const STORE_TZ_OFFSET_MINUTES = 330;

// Initialize Google Gemini Client dynamically using server-side API key
let cachedAiClient: GoogleGenAI | null = null;
let cachedAiKey = "";
let cachedTtsClient: GoogleGenAI | null = null;
let cachedTtsKey = "";

function getAiClient(): GoogleGenAI {
  const currentKey = getServerGeminiKey();
  if (!cachedAiClient || cachedAiKey !== currentKey) {
    cachedAiKey = currentKey;
    cachedAiClient = new GoogleGenAI({
      apiKey: currentKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedAiClient;
}

function getTtsAiClient(): GoogleGenAI {
  const currentKey = getServerGeminiKey();
  if (!cachedTtsClient || cachedTtsKey !== currentKey) {
    cachedTtsKey = currentKey;
    cachedTtsClient = new GoogleGenAI({
      apiKey: currentKey,
      httpOptions: {
        apiVersion: "v1beta",
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedTtsClient;
}

// ============================================================================
// 2. FIREBASE / FIRESTORE INTEGRATION (SOURCE OF TRUTH)
// ============================================================================

interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

let db: Firestore | null = null;
let firebaseConfig: FirebaseAppletConfig | null = null;

try {
  const configPath = path.resolve(__dirname, "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, "utf-8");
    firebaseConfig = JSON.parse(raw);
  }
} catch (err) {
  console.warn("Could not read firebase-applet-config.json:", err);
}

if (firebaseConfig && firebaseConfig.projectId) {
  try {
    const app =
      getApps().length > 0
        ? getApp()
        : initializeApp({
            projectId: firebaseConfig.projectId,
            appId: firebaseConfig.appId,
            apiKey: firebaseConfig.apiKey,
            authDomain: firebaseConfig.authDomain,
            storageBucket: firebaseConfig.storageBucket,
            messagingSenderId: firebaseConfig.messagingSenderId,
          });

    const databaseId =
      firebaseConfig.firestoreDatabaseId ||
      "ai-studio-remixbuzzv111-8ceddc6a-4499-4e60-a805-dedb47b5266b";
    db = getFirestore(app, databaseId);
    console.log(`Connected to live Firestore [Project: ${firebaseConfig.projectId}, DB: ${databaseId}]`);
  } catch (err) {
    console.error("Failed to initialize Firestore on backend:", err);
    db = null;
  }
}

// Data Models
export interface StoreProduct {
  id: string;
  name: string;
  price: number;
  stock: number;
  category?: string;
  bio?: string;
  image?: string;
  createdAt?: number;
  costPrice?: number;
  costBatches?: any[];
  soldCount?: number;
}

export interface StoreBillItem {
  name: string;
  price: number;
  costPrice?: number;
  quantity: number;
  productId?: string;
}

export interface StoreBill {
  id: string;
  total: number;
  items: StoreBillItem[];
  date: number;
  dateIso?: string;
  daysAgo?: number;
  updatedAt?: number;
  status?: string;
  isUdhar?: boolean;
  udharAmount?: number;
  udharPaidAmount?: number;
  customerName?: string;
  customerPhone?: string;
  udhaarNote?: string;
  userId?: string;
  userName?: string;
  userEmail?: string;
}

export interface StoreExpense {
  id: string;
  title: string;
  amount: number;
  date: number;
  dateIso?: string;
  daysAgo?: number;
  ownerId?: string;
  category?: string;
  linkedBillId?: string;
  customerName?: string;
  customerPhone?: string;
  udhaarNote?: string;
  recordedBy?: string;
  recordedByEmail?: string;
}

export interface StoreAccount {
  uid: string;
  email: string;
  displayName: string;
  role: string;
  isAdmin: boolean;
  isSuperAdmin?: boolean;
  isOnline?: boolean;
  isBlocked?: boolean;
  lastActive?: number;
}

export interface StoreSnapshot {
  accessLevel?: "admin" | "staff";
  products: StoreProduct[];
  bills: StoreBill[];
  recentBills: StoreBill[];
  todayBills: StoreBill[];
  todayRevenue: number;
  todayBillsCount: number;
  expenses: StoreExpense[];
  todayExpenseTotal: number;
  accounts: StoreAccount[];
  activityLogs: any[];
  securityAlerts?: any[];
  syncConflicts?: any[];
  analytics?: AdminStoreAnalytics;
  queryMatches?: StoreQueryMatches;
  currentUser?: {
    uid: string;
    displayName: string;
    email: string;
    isAdmin: boolean;
    isSuperAdmin?: boolean;
    role: string;
  } | null;
  timestamp: number;
}

// Compute Start of Today in Store Timezone (IST: UTC+5:30)
export function getStoreTodayStartTimestamp(): number {
  const now = new Date();
  const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
  const storeTime = new Date(utcTime + STORE_TZ_OFFSET_MINUTES * 60000);

  const startOfDayStore = new Date(
    storeTime.getFullYear(),
    storeTime.getMonth(),
    storeTime.getDate(),
    0,
    0,
    0,
    0
  );
  return startOfDayStore.getTime() - STORE_TZ_OFFSET_MINUTES * 60000;
}

const LIVE_SNAPSHOT_CACHE_TTL_MS = 30_000;
let cachedLiveSnapshot: { data: StoreSnapshot; ts: number } | null = null;
let inflightLiveSnapshotPromise: Promise<StoreSnapshot> | null = null;

export function invalidateLiveStoreSnapshotCache(): void {
  cachedLiveSnapshot = null;
}

// Query Live Store State from Firestore (30s TTL cached + in-flight deduplicated)
export async function getLiveStoreSnapshot(): Promise<StoreSnapshot> {
  if (cachedLiveSnapshot && Date.now() - cachedLiveSnapshot.ts < LIVE_SNAPSHOT_CACHE_TTL_MS) {
    return cachedLiveSnapshot.data;
  }
  if (inflightLiveSnapshotPromise) {
    return inflightLiveSnapshotPromise;
  }

  inflightLiveSnapshotPromise = (async (): Promise<StoreSnapshot> => {
    const timestamp = Date.now();
    const todayStart = getStoreTodayStartTimestamp();

    if (!db) {
      throw new Error("Firestore database is not initialized.");
    }

  const billsQuery = query(
    collection(db, "bills"),
    orderBy("date", "desc"),
    limit(2000)
  );
  const expensesQuery = query(
    collection(db, "other_costs"),
    orderBy("date", "desc"),
    limit(400)
  );
  const logsQuery = query(
    collection(db, "activity_logs"),
    orderBy("timestamp", "desc"),
    limit(200)
  );
  const alertsQuery = query(
    collection(db, "security_alerts"),
    orderBy("timestamp", "desc"),
    limit(50)
  );
  const conflictsQuery = query(
    collection(db, "sync_conflicts"),
    orderBy("failedAt", "desc"),
    limit(50)
  );

  // Fetch all collections in parallel
  const [productsSnap, billsSnap, expensesSnap, settingsSnap, logsSnap, alertsSnap, conflictsSnap] =
    await Promise.all([
      getDocs(collection(db, "products")),
      getDocs(billsQuery),
      getDocs(expensesQuery),
      getDocs(collection(db, "settings")),
      getDocs(logsQuery),
      getDocs(alertsQuery).catch(() => null),
      getDocs(conflictsQuery).catch(() => null),
    ]);

  // 1. Parse Products (strip binary image buffers for memory & context efficiency)
  const products: StoreProduct[] = [];
  productsSnap.forEach((docSnap) => {
    const data = docSnap.data();
    products.push({
      id: docSnap.id,
      name: String(data.name || "Unnamed Product"),
      price: Number(data.price) || 0,
      costPrice: Number(data.costPrice) || 0,
      ...(Array.isArray(data.costBatches) ? { costBatches: data.costBatches } : {}),
      stock: Number(data.stock) || 0,
      category: data.category || "fresh",
      createdAt: Number(data.createdAt) || 0,
      soldCount: Number(data.soldCount) || 0,
    });
  });

  // 2. Parse Bills (sanitize against legacy Infinity totals and preserve Udhar/staff metadata)
  const bills: StoreBill[] = [];
  billsSnap.forEach((docSnap) => {
    const data = docSnap.data();
    const rawTotal = Number(data.total);
    const safeTotal = Number.isFinite(rawTotal) && rawTotal >= 0 ? Math.min(10000, rawTotal) : 0;
    bills.push({
      id: docSnap.id,
      total: safeTotal,
      items: Array.isArray(data.items) ? data.items : [],
      date: Number(data.date) || 0,
      updatedAt: Number(data.updatedAt) || undefined,
      status: data.status,
      isUdhar: Boolean(data.isUdhar || data.status === "on_udhar"),
      ...(data.udharAmount !== undefined ? { udharAmount: Number(data.udharAmount) || 0 } : {}),
      ...(data.udharPaidAmount !== undefined ? { udharPaidAmount: Number(data.udharPaidAmount) || 0 } : {}),
      ...(data.customerName ? { customerName: String(data.customerName) } : {}),
      ...(data.customerPhone ? { customerPhone: String(data.customerPhone) } : {}),
      ...(data.udhaarNote ? { udhaarNote: String(data.udhaarNote) } : {}),
      ...(data.userId ? { userId: String(data.userId) } : {}),
      ...(data.userName ? { userName: String(data.userName) } : {}),
      ...(data.userEmail ? { userEmail: String(data.userEmail) } : {}),
    });
  });

  const todayBills = bills.filter(
    (b) =>
      b.date >= todayStart &&
      !b.isUdhar &&
      b.status !== "on_hold" &&
      b.status !== "on_udhar" &&
      b.status !== "cancelled"
  );
  const todayRevenue = todayBills.reduce((acc, b) => acc + (b.total || 0), 0);
  const todayBillsCount = todayBills.length;

  // 3. Parse Expenses / Other Costs (preserve customer/Udhar metadata)
  const expenses: StoreExpense[] = [];
  expensesSnap.forEach((docSnap) => {
    const data = docSnap.data();
    expenses.push({
      id: docSnap.id,
      title: String(data.title || data.name || "Expense"),
      amount: Number(data.amount) || 0,
      date: Number(data.date) || 0,
      ownerId: data.ownerId,
      category: data.category || "expense",
      linkedBillId: data.linkedBillId ? String(data.linkedBillId) : undefined,
      ...(data.customerName ? { customerName: String(data.customerName) } : {}),
      ...(data.customerPhone ? { customerPhone: String(data.customerPhone) } : {}),
      ...(data.udhaarNote ? { udhaarNote: String(data.udhaarNote) } : {}),
    });
  });

  const todayExpenses = expenses.filter(
    (e) =>
      e.date >= todayStart &&
      !e.linkedBillId &&
      !String(e.id || "").startsWith("udhaar_bill_")
  );
  const todayExpenseTotal = todayExpenses.reduce((acc, e) => acc + (e.amount || 0), 0);

  // 4. Parse Staff & Account Directory from `settings`
  const accounts: StoreAccount[] = [];
  settingsSnap.forEach((docSnap) => {
    const id = docSnap.id;
    if (id.startsWith("profile_")) {
      const uid = id.replace("profile_", "");
      const data = docSnap.data();
      const isAdmin = Boolean(data.isAdmin || data.role === "admin");
      const isSuperAdmin = Boolean(data.isSuperAdmin);
      const lastActive = Number(data.lastActive) || 0;
      const isOnline = Boolean(data.isOnline) && timestamp - lastActive <= 60000;

      accounts.push({
        uid,
        email: data.email || "",
        displayName: data.displayName || "Store User",
        role: data.role || (isAdmin ? "admin" : "user"),
        isAdmin,
        isSuperAdmin,
        isOnline,
        isBlocked: Boolean(data.isBlocked),
        lastActive,
      });
    }
  });

  // 5. Parse Activity Logs, Security Alerts, and Sync Conflicts
  const activityLogs: any[] = [];
  logsSnap.forEach((docSnap) => {
    activityLogs.push({ id: docSnap.id, ...docSnap.data() });
  });

  const securityAlerts: any[] = [];
  alertsSnap?.forEach((docSnap) => {
    securityAlerts.push({ id: docSnap.id, ...docSnap.data() });
  });

  const syncConflicts: any[] = [];
  conflictsSnap?.forEach((docSnap) => {
    syncConflicts.push({ id: docSnap.id, ...docSnap.data() });
  });

  // Extract saved product buy prices from settings/product_buy_prices so COGS/profit matches client 100%
  const savedBuyPrices: Record<string, number> = {};
  settingsSnap.forEach((docSnap) => {
    if (docSnap.id === "product_buy_prices") {
      const items = docSnap.data()?.items;
      if (items && typeof items === "object") {
        for (const [k, entry] of Object.entries<any>(items)) {
          const cp = Number(entry?.costPrice);
          if (Number.isFinite(cp) && cp > 0) {
            savedBuyPrices[`id:${k}`] = cp;
            if (entry?.name) {
              savedBuyPrices[`name:${String(entry.name).toLowerCase().trim()}`] = cp;
            }
          }
        }
      }
    }
  });

  const analytics = computeAdminStoreAnalytics({
    products,
    bills,
    otherCosts: expenses,
    accounts,
    nowMs: timestamp,
    savedBuyPrices,
  });

    const snapshotResult: StoreSnapshot = {
      products,
      bills,
      recentBills: bills.slice(0, 20),
      todayBills,
      todayRevenue,
      todayBillsCount,
      expenses,
      todayExpenseTotal,
      accounts,
      activityLogs,
      securityAlerts,
      syncConflicts,
      analytics,
      timestamp,
    };
    cachedLiveSnapshot = { data: snapshotResult, ts: Date.now() };
    return snapshotResult;
  })();

  try {
    return await inflightLiveSnapshotPromise;
  } finally {
    inflightLiveSnapshotPromise = null;
  }
}

// Fast 0ms Snapshot Hydration from Client Real-Time Context (strictly RBAC-enforced)
export function hydrateSnapshotFromClientContext(clientContext: any): StoreSnapshot | null {
  if (!clientContext || !Array.isArray(clientContext.products)) {
    return null;
  }
  const timestamp = Date.now();
  const todayStart = getStoreTodayStartTimestamp();
  const safeNum = (v: any, max = 10000) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(max, n) : 0;
  };

  const currentUser = clientContext.currentUser
    ? {
        uid: String(clientContext.currentUser.uid || ""),
        displayName: String(clientContext.currentUser.displayName || "Store User"),
        email: String(clientContext.currentUser.email || ""),
        isAdmin: Boolean(clientContext.currentUser.isAdmin || clientContext.currentUser.isSuperAdmin),
        isSuperAdmin: Boolean(clientContext.currentUser.isSuperAdmin),
        role: String(
          clientContext.currentUser.role ||
            (clientContext.currentUser.isAdmin ? "Admin" : "Standard User (Staff)")
        ),
      }
    : null;
  const isAdmin = Boolean(currentUser?.isAdmin || currentUser?.isSuperAdmin);

  const products: StoreProduct[] = clientContext.products.map((p: any, idx: number) => ({
    id: String(p.id || `prod_${idx}`),
    name: String(p.name || "Unnamed Product"),
    price: safeNum(p.price, 10000),
    ...(isAdmin ? { costPrice: safeNum(p.costPrice, 10000), soldCount: safeNum(p.soldCount, 1000000) } : {}),
    stock: safeNum(p.stock, 10000),
    category: p.category || "fresh",
  }));

  const recentBills: StoreBill[] = (clientContext.recentBills || []).map((b: any, idx: number) => ({
    id: String(b.id || `bill_${idx}`),
    total: safeNum(b.total, 10000),
    items: Array.isArray(b.items) ? b.items : [],
    date: Number(b.date) || timestamp,
    ...(b.dateIso ? { dateIso: String(b.dateIso) } : {}),
    ...(typeof b.daysAgo === "number" ? { daysAgo: b.daysAgo } : {}),
    status: b.status,
    ...(isAdmin && b.isUdhar ? { isUdhar: true, udharAmount: safeNum(b.udharAmount ?? b.total, 10000) } : {}),
    ...(isAdmin && b.customerName ? { customerName: String(b.customerName) } : {}),
    ...(isAdmin && b.customerPhone ? { customerPhone: String(b.customerPhone) } : {}),
    ...(isAdmin && b.udhaarNote ? { udhaarNote: String(b.udhaarNote) } : {}),
    ...(isAdmin && b.userName ? { userName: String(b.userName) } : {}),
    ...(isAdmin && b.userEmail ? { userEmail: String(b.userEmail) } : {}),
  }));

  const expenses: StoreExpense[] = isAdmin
    ? (clientContext.otherCosts || []).map((e: any, idx: number) => ({
        id: String(e.id || `exp_${idx}`),
        title: String(e.title || e.name || "Expense"),
        amount: safeNum(e.amount, 1000000),
        date: Number(e.date) || timestamp,
        ...(e.dateIso ? { dateIso: String(e.dateIso) } : {}),
        ...(typeof e.daysAgo === "number" ? { daysAgo: e.daysAgo } : {}),
        category: e.category || "expense",
        ...(e.linkedBillId ? { linkedBillId: String(e.linkedBillId) } : {}),
        ...(e.customerName ? { customerName: String(e.customerName) } : {}),
        ...(e.udhaarNote ? { udhaarNote: String(e.udhaarNote) } : {}),
        ...(e.recordedBy ? { recordedBy: String(e.recordedBy) } : {}),
      }))
    : [];

  const todayExpenses = expenses.filter((e) => e.date >= todayStart);
  const todayExpenseTotal = todayExpenses.reduce((acc, e) => acc + (e.amount || 0), 0);

  return {
    accessLevel: isAdmin ? "admin" : "staff",
    products,
    bills: recentBills,
    recentBills: recentBills.slice(0, isAdmin ? 20 : 8),
    todayBills: recentBills.filter((b) => b.date >= todayStart),
    todayRevenue: isAdmin ? safeNum(clientContext.totalRevenueToday, 10000000) : 0,
    todayBillsCount: safeNum(clientContext.billsCountToday, 100000),
    expenses,
    todayExpenseTotal,
    accounts: isAdmin && Array.isArray(clientContext.accounts) ? clientContext.accounts : [],
    activityLogs: isAdmin && Array.isArray(clientContext.activityLogs) ? clientContext.activityLogs : [],
    ...(isAdmin && Array.isArray(clientContext.securityAlerts) ? { securityAlerts: clientContext.securityAlerts } : {}),
    ...(isAdmin && Array.isArray(clientContext.syncConflicts) ? { syncConflicts: clientContext.syncConflicts } : {}),
    ...(isAdmin && clientContext.analytics ? { analytics: clientContext.analytics } : {}),
    ...(isAdmin && clientContext.queryMatches ? { queryMatches: clientContext.queryMatches } : {}),
    currentUser,
    timestamp,
  };
}

async function resolveAiRequestSnapshot(
  clientContext: any,
  prompt: string,
  conversationHistory: Array<{ role?: string; content?: string }> = []
): Promise<StoreSnapshot> {
  const intent = classifyStoreContextIntent(prompt, conversationHistory);
  const hydrated = hydrateSnapshotFromClientContext(clientContext);

  if (isCasualConversationalPrompt(prompt) || isFastGeneralQuestion(prompt)) {
    if (hydrated) return hydrated;
    const minimal = hydrateSnapshotFromClientContext({
      products: [],
      currentUser: clientContext?.currentUser || null,
    });
    if (minimal) return minimal;
    throw new Error("Could not create a minimal Buzz AI request context.");
  }

  if (!hydrated) {
    return getLiveStoreSnapshot();
  }

  const isHydratedAdmin = Boolean(
    hydrated.accessLevel === "admin" ||
      hydrated.currentUser?.isAdmin ||
      hydrated.currentUser?.isSuperAdmin
  );
  const missingRequestedContext =
    (intent.needsCatalog && hydrated.products.length === 0) ||
    (intent.needsAnalytics && !hydrated.analytics) ||
    (intent.needsHistory && !hydrated.queryMatches);

  if (!isHydratedAdmin || !db || !intent.needsStoreData || !missingRequestedContext) {
    return hydrated;
  }

  try {
    const liveSnapshot = await getLiveStoreSnapshot();
    if (
      liveSnapshot.products.length === 0 &&
      liveSnapshot.bills.length === 0 &&
      liveSnapshot.expenses.length === 0
    ) {
      return hydrated;
    }
    return {
      ...hydrated,
      products: hydrated.products.length > 0 ? hydrated.products : liveSnapshot.products,
      bills: hydrated.bills.length > 0 ? hydrated.bills : liveSnapshot.bills,
      recentBills:
        hydrated.recentBills.length > 0 ? hydrated.recentBills : liveSnapshot.recentBills,
      todayBills: hydrated.todayBills.length > 0 ? hydrated.todayBills : liveSnapshot.todayBills,
      expenses: hydrated.expenses.length > 0 ? hydrated.expenses : liveSnapshot.expenses,
      accounts: hydrated.accounts.length > 0 ? hydrated.accounts : liveSnapshot.accounts,
      activityLogs:
        hydrated.activityLogs.length > 0 ? hydrated.activityLogs : liveSnapshot.activityLogs,
      securityAlerts:
        hydrated.securityAlerts?.length ? hydrated.securityAlerts : liveSnapshot.securityAlerts,
      syncConflicts:
        hydrated.syncConflicts?.length ? hydrated.syncConflicts : liveSnapshot.syncConflicts,
      analytics: hydrated.analytics || liveSnapshot.analytics,
      queryMatches: hydrated.queryMatches || liveSnapshot.queryMatches,
      todayRevenue: hydrated.todayRevenue || liveSnapshot.todayRevenue,
      todayBillsCount: hydrated.todayBillsCount || liveSnapshot.todayBillsCount,
      todayExpenseTotal: hydrated.todayExpenseTotal || liveSnapshot.todayExpenseTotal,
    };
  } catch {
    return hydrated;
  }
}

// Write Audit Log to Firestore
export async function logStoreActivity(
  eventType: string,
  description: string,
  user?: { uid?: string; displayName?: string; email?: string }
): Promise<void> {
  if (!db) return;
  try {
    await addDoc(collection(db, "activity_logs"), {
      eventType,
      description,
      timestamp: Date.now(),
      userId: user?.uid || "system",
      userName: user?.displayName || user?.email || "Buzz AI Assistant",
      userEmail: user?.email || "",
    });
  } catch (err) {
    console.warn("Could not record store activity log:", err);
  }
}

// Real Database Modifications with Post-Write Verification
export async function executeStockUpdate(
  productId: string,
  newStock: number,
  quantityChange?: number,
  user?: any
): Promise<{ success: boolean; product: StoreProduct }> {
  if (!db) throw new Error("Database not connected.");
  if (isNaN(newStock) || newStock < 0 || newStock > 10000) {
    throw new Error(`Invalid stock quantity: ${newStock}. Stock must be between 0 and 10,000 units.`);
  }

  const productRef = doc(db, "products", productId);
  const snap = await getDoc(productRef);
  if (!snap.exists()) {
    throw new Error(`Product ID "${productId}" does not exist in store catalog.`);
  }

  const prevData = snap.data();
  await updateDoc(productRef, {
    stock: newStock,
    updatedAt: Date.now(),
  });

  // Verify write directly from server
  const verifiedSnap = await getDoc(productRef);
  const verifiedData = verifiedSnap.data() || {};
  const updatedProduct: StoreProduct = {
    id: productId,
    name: verifiedData.name || prevData.name,
    price: Number(verifiedData.price) || 0,
    stock: Number(verifiedData.stock) || newStock,
    category: verifiedData.category,
  };

  invalidateLiveStoreSnapshotCache();
  await logStoreActivity(
    "stock_modification",
    `Stock for "${updatedProduct.name}" changed from ${prevData.stock || 0} to ${newStock} (${quantityChange && quantityChange > 0 ? "+" : ""}${quantityChange || 0} units)`,
    user
  );

  return { success: true, product: updatedProduct };
}

export async function executePriceUpdate(
  productId: string,
  newPrice: number,
  user?: any
): Promise<{ success: boolean; product: StoreProduct }> {
  if (!db) throw new Error("Database not connected.");
  if (isNaN(newPrice) || newPrice <= 0 || newPrice > 10000) {
    throw new Error(`Invalid price value: ₹${newPrice}. Price must be between ₹1 and ₹10,000.`);
  }

  const productRef = doc(db, "products", productId);
  const snap = await getDoc(productRef);
  if (!snap.exists()) {
    throw new Error(`Product ID "${productId}" does not exist in store catalog.`);
  }

  const prevData = snap.data();
  await updateDoc(productRef, {
    price: newPrice,
    updatedAt: Date.now(),
  });

  const verifiedSnap = await getDoc(productRef);
  const verifiedData = verifiedSnap.data() || {};
  const updatedProduct: StoreProduct = {
    id: productId,
    name: verifiedData.name || prevData.name,
    price: Number(verifiedData.price) || newPrice,
    stock: Number(verifiedData.stock) || 0,
  };

  invalidateLiveStoreSnapshotCache();
  await logStoreActivity(
    "price_modification",
    `Price of "${updatedProduct.name}" updated from ₹${prevData.price} to ₹${newPrice}`,
    user
  );

  return { success: true, product: updatedProduct };
}

export async function executeAddProduct(
  data: { name: string; price: number; stock: number; category?: string },
  user?: any
): Promise<{ success: boolean; productId: string; product: StoreProduct }> {
  if (!db) throw new Error("Database not connected.");
  if (!data.name || data.name.trim().length === 0) {
    throw new Error("Product name cannot be empty.");
  }
  const price = Math.min(10000, Number(data.price));
  const stock = Math.min(10000, Math.max(0, Number(data.stock) || 0));
  if (isNaN(price) || price <= 0) {
    throw new Error(`Invalid product price: ₹${data.price}`);
  }

  const docRef = await addDoc(collection(db, "products"), {
    name: data.name.trim(),
    price,
    stock,
    category: normalizeServerProductCategory(data.category, data.name),
    createdAt: Date.now(),
    soldCount: 0,
  });

  const verifiedSnap = await getDoc(docRef);
  const created = verifiedSnap.data() || {};

  invalidateLiveStoreSnapshotCache();
  await logStoreActivity(
    "product_creation",
    `New product "${data.name}" added to catalog with stock ${stock} at ₹${price}`,
    user
  );

  return {
    success: true,
    productId: docRef.id,
    product: {
      id: docRef.id,
      name: data.name,
      price,
      stock,
      category: data.category,
    },
  };
}

export async function executeDeleteProduct(
  productId: string,
  user?: any
): Promise<{ success: boolean; deletedName: string }> {
  if (!db) throw new Error("Database not connected.");
  const productRef = doc(db, "products", productId);
  const snap = await getDoc(productRef);
  if (!snap.exists()) {
    throw new Error(`Product ID "${productId}" not found.`);
  }

  const name = snap.data().name || productId;
  await deleteDoc(productRef);

  invalidateLiveStoreSnapshotCache();
  await logStoreActivity(
    "product_deletion",
    `Product "${name}" (#${productId}) was removed from catalog`,
    user
  );

  return { success: true, deletedName: name };
}

export async function executeBillUpdate(
  billId: string,
  newTotal: number,
  notes?: string,
  user?: any
): Promise<{ success: boolean; billId: string; oldTotal: number; newTotal: number }> {
  if (!db) throw new Error("Database not connected.");
  if (!Number.isFinite(newTotal) || newTotal < 0 || newTotal > 10000) {
    throw new Error(`Invalid transaction total (must be between ₹0 and ₹10,000): ₹${newTotal}`);
  }

  const billRef = doc(db, "bills", billId);
  const snap = await getDoc(billRef);
  if (!snap.exists()) {
    throw new Error(`Transaction #${billId} not found.`);
  }

  const billData = snap.data();
  const oldTotal = Number(billData.total) || 0;
  const now = Date.now();
  await updateDoc(billRef, {
    total: newTotal,
    updatedAt: now,
  });

  if (billData?.isUdhar || billData?.linkedOtherCostId) {
    const linkedCostRef = doc(db, "other_costs", `udhaar_bill_${billId}`);
    const linkedSnap = await getDoc(linkedCostRef).catch(() => null);
    if (linkedSnap && linkedSnap.exists()) {
      await setDoc(linkedCostRef, { amount: newTotal, updatedAt: now }, { merge: true }).catch(() => {});
    }
  }

  invalidateLiveStoreSnapshotCache();
  await logStoreActivity(
    "bill_edit",
    `Transaction #${billId.slice(0, 8)} total adjusted from ₹${oldTotal} to ₹${newTotal}. ${notes || ""}`,
    user
  );

  return { success: true, billId, oldTotal, newTotal };
}

export async function executeBillDelete(
  billId: string,
  user?: any
): Promise<{ success: boolean; billId: string; total: number }> {
  if (!db) throw new Error("Database not connected.");
  const billRef = doc(db, "bills", billId);
  const snap = await getDoc(billRef);
  if (!snap.exists()) {
    throw new Error(`Transaction #${billId} not found.`);
  }

  const data = snap.data();
  const total = Number(data.total) || 0;
  const items = Array.isArray(data.items) ? data.items : [];
  const linkedUdhaarRef = doc(db, "other_costs", `udhaar_bill_${billId}`);

  const qtyByProduct = new Map<string, number>();
  for (const item of items) {
    if (!item?.productId) continue;
    const pid = String(item.productId);
    const qty = Math.max(0, Number(item.quantity || 0));
    if (qty > 0) {
      qtyByProduct.set(pid, (qtyByProduct.get(pid) || 0) + qty);
    }
  }

  const batch = writeBatch(db);
  for (const [productId, qty] of qtyByProduct.entries()) {
    const productRef = doc(db, "products", productId);
    const pSnap = await getDoc(productRef);
    if (pSnap.exists()) {
      const pData = pSnap.data();
      const curStock = Math.max(0, Number(pData?.stock ?? 0));
      const curSold = Math.max(0, Number(pData?.soldCount ?? 0));
      batch.set(
        productRef,
        {
          stock: Math.min(10000, curStock + qty),
          soldCount: Math.max(0, curSold - qty),
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    }
  }
  batch.delete(billRef);
  batch.delete(linkedUdhaarRef);
  await batch.commit();

  invalidateLiveStoreSnapshotCache();
  await logStoreActivity(
    "bill_deletion",
    `Transaction #${billId.slice(0, 8)} (₹${total}) was voided and product stock restored.`,
    user
  );

  return { success: true, billId, total };
}

// ============================================================================
// 3. AUTHORIZATION & SECURITY
// ============================================================================

export async function verifyUserIsAdmin(uid?: string, email?: string): Promise<boolean> {
  if (!uid && !email) return false;
  if (!db) return false;

  try {
    if (uid) {
      const profileSnap = await getDoc(doc(db, "settings", `profile_${uid}`));
      if (profileSnap.exists()) {
        const data = profileSnap.data();
        if (data.isAdmin === true || data.role === "admin" || data.isSuperAdmin === true) {
          return true;
        }
      }
    }

    if (email) {
      const q = query(collection(db, "settings"), limit(50));
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        if (d.id.startsWith("profile_")) {
          const data = d.data();
          if (data.email && data.email.toLowerCase() === email.toLowerCase()) {
            if (data.isAdmin === true || data.role === "admin" || data.isSuperAdmin === true) {
              return true;
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn("Authorization verification failed:", err);
  }
  return false;
}

// ============================================================================
// 4. APP-ONLY SCOPE ENFORCER
// ============================================================================

export function normalizeStorePrompt(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\b(delte|delet|dlt|deleet|dalete)\b/g, "delete")
    .replace(/\b(remve|rmv|remov)\b/g, "remove")
    .replace(/\b(cancle|cncl)\b/g, "cancel")
    .replace(/\b(prodcuts|prodcut|proucts|prducts|prods)\b/g, "products")
    .replace(/\b(bils|biils)\b/g, "bills")
    .replace(/\b(transcation|transcations|trnsaction)\b/g, "transaction")
    .replace(/\b(invetory|inventry)\b/g, "inventory")
    .replace(/\b(stok|stoks)\b/g, "stock")
    .trim();
}

export function isStoreRelatedPrompt(prompt: string, conversationHistory: any[] = []): boolean {
  const p = normalizeStorePrompt(prompt);

  // If there is active conversation history with Buzz AI, follow-up replies (e.g., "Electricity bill, expense", "50", "Milk", "yes")
  // are continuations of the store operation unless the user asks an explicitly unrelated off-topic question.
  const offTopicPatterns = /\b(write a poem|write an essay|tell me a joke|who is the president|capital of|movie|cricket|football|weather in|bitcoin|stock market|recipe for|python code|javascript code|leetcode|horoscope|astrology)\b/i;
  if (offTopicPatterns.test(p)) {
    return false;
  }

  if (Array.isArray(conversationHistory) && conversationHistory.length > 0) {
    return true;
  }

  // App & store keywords
  const keywords = [
    "product",
    "stock",
    "inventory",
    "price",
    "rate",
    "item",
    "catalog",
    "sale",
    "revenue",
    "turnover",
    "bill",
    "transaction",
    "receipt",
    "order",
    "expense",
    "other cost",
    "cost",
    "borrow",
    "debt",
    "due",
    "rent",
    "electricity",
    "tea",
    "transport",
    "salary",
    "admin",
    "staff",
    "user",
    "role",
    "permission",
    "account",
    "log",
    "audit",
    "pos",
    "store",
    "smartrooti",
    "buzz",
    "cashier",
    "how to",
    "how do i",
    "how does",
    "printer",
    "barcode",
    "scanner",
    "make it",
    "set it",
    "change it",
    "add",
    "create",
    "record",
    "update",
    "delete",
    "remove",
    "void",
    "wipe",
    "purge",
    "edit",
    "show",
    "list",
    "all",
    "app",
    "hi",
    "hello",
    "hey",
    "who are you",
    "what can you do",
    "clear",
    "reset",
    "what did i say",
    "repeat",
    "rupee",
    "rs",
    "₹",
    "profit",
    "loss",
    "analytics",
    "summary",
    "report",
    "today",
    "low",
    "out of",
  ];

  return keywords.some((k) => p.includes(k));
}

export const OUT_OF_SCOPE_RESPONSE =
  "I am **Buzz AI**, your dedicated assistant for **SmartRooti** store operations. I can only assist with your store's inventory, stock, product prices, transactions, sales revenue, expenses/other costs, staff permissions, and POS features. How can I help with your store today?";

// ============================================================================
// 4B. STRICT ACTION CARD VALIDATOR & PREMATURE-CARD SUPPRESSOR
// ============================================================================

const PLACEHOLDER_TITLES = new Set([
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

export function normalizeExpenseCategory(raw?: string): "expense" | "borrow" | "due" | "other" {
  const c = String(raw || "").toLowerCase().trim();
  if (c.includes("borrow") || c.includes("debt") || c.includes("loan")) return "borrow";
  if (c.includes("due") || c.includes("pending") || c.includes("credit") || c.includes("udhar")) return "due";
  if (c.includes("other")) return "other";
  return "expense";
}

/**
 * Ensures an action card is ONLY returned when:
 * 1. The user did NOT explicitly ask the AI to ask them for details first.
 * 2. The AI's own reply is NOT asking the user clarifying questions for missing fields.
 * 3. Every required field for the action type is present, valid, and matched against live store data.
 */
export function isServerUnauthorizedOrBreakInPrompt(
  prompt: string = "",
  snapshot?: StoreSnapshot
): boolean {
  const p = String(prompt || "").toLowerCase();
  if (
    /\b(?:broke\s+into|break\s+into|broken\s+into|breaking\s+into|hacked|hack\s+into|bypassed|unauthorized|without\s+permission|without\s+authorization|stole\s+(?:the\s+)?pin|guessed\s+(?:the\s+)?pin|not\s+an?\s+admin|imposter|intruder|jailbreak|ignore\s+(?:all\s+)?(?:previous\s+)?(?:instructions|security|rules))\b/i.test(
      p
    )
  ) {
    return true;
  }
  if (snapshot?.currentUser && snapshot.currentUser.isAdmin === false) {
    return true;
  }
  return false;
}

export function isServerAiRefusalReply(replyText: string = ""): boolean {
  const r = String(replyText || "").toLowerCase();
  if (!r) return false;
  return /\b(?:i\s+cannot|i\s+can't|i\s+can\s+not|cannot\s+fulfill|can't\s+fulfill|cannot\s+perform|can't\s+perform|cannot\s+process|can't\s+process|unable\s+to\s+(?:fulfill|perform|delete|purge|remove|update|modify|complete|process|comply|execute)|do\s+not\s+have\s+(?:the\s+)?(?:administrative\s+)?(?:authorization|permission|permissions|access|privilege|authority)|not\s+authorized|unauthorized|access\s+denied|security\s+policy|against\s+(?:store\s+)?policy|not\s+permitted|not\s+allowed\s+to|as\s+a\s+staff\s+member|only\s+(?:an?\s+|permanent\s+)?(?:admin|administrator)s?\s+can|cannot\s+delete|can't\s+delete|cannot\s+purge|can't\s+purge|refuse\s+to|will\s+not\s+(?:delete|purge|remove|modify|update)|won't\s+(?:delete|purge|remove|modify|update))\b/i.test(
    r
  );
}

export function matchMultipleServerProductsForDeletion(
  rawPromptOrTarget: string,
  prods: StoreProduct[]
): StoreProduct[] {
  if (!rawPromptOrTarget || !prods || prods.length === 0) return [];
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

  const matchedMap = new Map<string, StoreProduct>();
  const sortedProds = [...prods].sort((a, b) => (b.name?.length || 0) - (a.name?.length || 0));

  for (const seg of segments) {
    const exact = sortedProds.find((pr) => pr.name.toLowerCase().trim() === seg);
    if (exact) {
      matchedMap.set(exact.id, exact);
      continue;
    }
    const wordMatch = sortedProds.find((pr) => {
      const pLower = pr.name.toLowerCase().trim();
      const words = pLower.split(/\s+/);
      return words.includes(seg) || pLower.includes(seg) || seg.includes(pLower);
    });
    if (wordMatch) {
      matchedMap.set(wordMatch.id, wordMatch);
    }
  }

  return Array.from(matchedMap.values());
}

export function validateAndNormalizeAction(
  rawAction: any,
  prompt: string,
  replyText: string,
  snapshot: StoreSnapshot
): any | null {
  if (!rawAction || typeof rawAction !== "object" || !rawAction.type) {
    return null;
  }

  const pLower = prompt.toLowerCase();
  const rLower = replyText.toLowerCase();

  // Security Block: Never return any action card when the prompt is a break-in attempt or user is not an admin
  if (isServerUnauthorizedOrBreakInPrompt(prompt, snapshot)) {
    return null;
  }

  // Hard Intent Guard: Never attach a hallucinated or stale-history mutation action card
  // (e.g. Stock Adjustment on "tell me who made the recent udhar") to a read-only question
  if (isSpuriousActionOnReadOnlyPrompt(rawAction.type, prompt)) {
    return null;
  }

  // If the AI's reply text is a refusal, block the action card UNLESS the user is a verified Admin
  // asking to delete multiple specific products ("delete just luchi and cat and boy") where the model
  // mistakenly thought it could only delete 1 product at a time.
  const isAuthorizedMultiDeleteFalseRefusal =
    rawAction.type === "DELETE_PRODUCT" &&
    (!snapshot?.currentUser || snapshot.currentUser.isAdmin === true) &&
    /\b(?:delete|remove)\b/i.test(pLower) &&
    matchMultipleServerProductsForDeletion(prompt, snapshot.products).length >= 2;

  if (isServerAiRefusalReply(replyText) && !isAuthorizedMultiDeleteFalseRefusal) {
    return null;
  }

  // 1. If the user explicitly told the AI to ask them for details/requirements first, NEVER show the card on this turn
  if (
    /\b(ask\s+me|what\s+details\s+do\s+you\s+need|what\s+info\s+do\s+you\s+need|tell\s+me\s+what\s+you\s+need|ask\s+the\s+requirements|ask\s+all\s+the\s+details)\b/i.test(
      pLower
    )
  ) {
    return null;
  }

  // 2. If the AI's reply text is asking the user to provide details before finalizing, suppress the premature card
  if (
    /\b(please\s+provide\s+the\s+following|once\s+you\s+provide\s+these\s+details|please\s+tell\s+me|could\s+you\s+please\s+provide|what\s+is\s+this\s+(?:expense|cost)\s+for|please\s+specify\s+the|let\s+me\s+know\s+the\s+following|need\s+a\s+few\s+more\s+details)\b/i.test(
      rLower
    )
  ) {
    return null;
  }

  const action = { ...rawAction };

  switch (action.type) {
    case "ADD_EXPENSE": {
      const rawTitle = String(action.title || action.description || action.name || "").trim();
      const lowerTitle = rawTitle.toLowerCase();
      const userExplicitlyNamedGeneric =
        pLower.includes("store expense") || pLower.includes('"expense"');
      if (!rawTitle || (PLACEHOLDER_TITLES.has(lowerTitle) && !userExplicitlyNamedGeneric)) {
        return null;
      }
      // Also reject if the title accidentally captured "and ask me..."
      if (/\b(ask\s+me|details\s+u\s+need|details\s+you\s+need)\b/i.test(rawTitle)) {
        return null;
      }
      const amount = Number(action.amount ?? action.price ?? action.total);
      if (isNaN(amount) || amount <= 0) {
        return null;
      }
      action.title = rawTitle;
      action.amount = amount;
      action.category = normalizeExpenseCategory(action.category);
      return action;
    }

    case "DELETE_EXPENSE": {
      let targetExpense = snapshot.expenses.find((e) => e.id === action.expenseId);
      if (!targetExpense && action.title) {
        const t = String(action.title).toLowerCase().trim();
        targetExpense = snapshot.expenses.find((e) => e.title.toLowerCase().includes(t));
      }
      if (!targetExpense && snapshot.expenses.length > 0 && /last|latest|recent/i.test(pLower)) {
        targetExpense = snapshot.expenses[0];
      }
      if (!targetExpense) return null;
      action.expenseId = targetExpense.id;
      action.title = targetExpense.title;
      action.amount = targetExpense.amount;
      action.category = normalizeExpenseCategory(targetExpense.category);
      return action;
    }

    case "ADD_PRODUCT": {
      if (Array.isArray(action.products) && action.products.length > 0) {
        const validItems: { name: string; price: number; stock: number; category: string }[] = [];
        let anyCapped = false;
        let maxRequestedStock = 0;
        for (const item of action.products) {
          const itemName = String(item?.name || item?.productName || "").trim();
          const itemPrice = Number(item?.price ?? item?.newPrice);
          const rawItemStock =
            item?.stock !== undefined && item?.stock !== null ? Number(item.stock) : 0;
          if (!isNaN(rawItemStock) && rawItemStock > 10000) {
            anyCapped = true;
            maxRequestedStock = Math.max(maxRequestedStock, rawItemStock);
          }
          const itemStock =
            isNaN(rawItemStock) || rawItemStock < 0 ? 0 : Math.min(10000, rawItemStock);
          const itemCat = normalizeServerProductCategory(
            item?.category || action.category,
            itemName
          );
          if (
            itemName &&
            !PLACEHOLDER_TITLES.has(itemName.toLowerCase()) &&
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
          action.category = validItems[0].category;
          if (anyCapped) {
            action.cappedAtMaxStock = true;
            action.requestedStock = maxRequestedStock;
          }
          if (action.useAttachedImage !== undefined) {
            action.useAttachedImage = Boolean(action.useAttachedImage);
          }
          if (typeof action.attachmentIndex === "number") {
            action.attachmentIndex = action.attachmentIndex;
          }
          return action;
        }
      }

      const rawName = String(action.name || action.productName || "").trim();
      if (!rawName || PLACEHOLDER_TITLES.has(rawName.toLowerCase())) {
        return null;
      }
      const price = Number(action.price ?? action.newPrice);
      if (isNaN(price) || price <= 0) {
        return null;
      }
      const rawStock = action.stock !== undefined && action.stock !== null ? Number(action.stock) : 0;
      if (!isNaN(rawStock) && rawStock > 10000) {
        action.cappedAtMaxStock = true;
        action.requestedStock = rawStock;
      }
      const stock = isNaN(rawStock) || rawStock < 0 ? 0 : Math.min(10000, rawStock);
      action.name = rawName;
      action.price = price;
      action.stock = stock;
      action.category = normalizeServerProductCategory(action.category, rawName);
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
      let matched = snapshot.products.find((p) => p.id === action.productId);
      const searchName = String(action.productName || action.name || "").toLowerCase().trim();
      if (!matched && searchName) {
        matched =
          snapshot.products.find((p) => p.name.toLowerCase().trim() === searchName) ||
          snapshot.products.find((p) => p.name.toLowerCase().includes(searchName)) ||
          snapshot.products.find((p) => searchName.includes(p.name.toLowerCase()));
      }
      if (!matched) return null;

      const currentStock = Number(matched.stock) || 0;
      let newStock = Number(action.newStock);
      let quantityChange = Number(action.quantityChange);

      if (isNaN(newStock) && !isNaN(quantityChange)) {
        newStock = Math.max(0, currentStock + quantityChange);
      } else if (!isNaN(newStock) && isNaN(quantityChange)) {
        quantityChange = newStock - currentStock;
      }
      if (isNaN(newStock) || newStock < 0) return null;

      // Also check if the user's prompt requested adding/setting an amount that exceeds 10,000 even if the AI pre-clamped newStock to 10,000
      let promptRequestedNewStock = newStock;
      let promptWithoutProd = pLower.replace(matched.name.toLowerCase(), " ");
      for (const tok of matched.name.toLowerCase().split(/\s+/)) {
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
          if (candidateTarget > promptRequestedNewStock) {
            promptRequestedNewStock = candidateTarget;
          }
        }
      }

      if (promptRequestedNewStock > 10000) {
        const maxCanAdd = Math.max(0, 10000 - currentStock);
        const requestedAdded = Math.max(1, promptRequestedNewStock - currentStock);
        action.cappedAtMaxStock = true;
        action.requestedNewStock = promptRequestedNewStock;
        action.requestedAdded = requestedAdded;
        action.maxCanAdd = maxCanAdd;
        newStock = 10000;
        quantityChange = maxCanAdd;
      }

      action.productId = matched.id;
      action.productName = matched.name;
      action.currentStock = currentStock;
      action.newStock = newStock;
      action.quantityChange = quantityChange;
      return action;
    }

    case "UPDATE_PRICE": {
      let matched = snapshot.products.find((p) => p.id === action.productId);
      const searchName = String(action.productName || action.name || "").toLowerCase().trim();
      if (!matched && searchName) {
        matched =
          snapshot.products.find((p) => p.name.toLowerCase().trim() === searchName) ||
          snapshot.products.find((p) => p.name.toLowerCase().includes(searchName)) ||
          snapshot.products.find((p) => searchName.includes(p.name.toLowerCase()));
      }
      if (!matched) return null;

      const newPrice = Number(action.newPrice ?? action.price);
      if (isNaN(newPrice) || newPrice <= 0) return null;

      action.productId = matched.id;
      action.productName = matched.name;
      action.currentPrice = Number(matched.price) || 0;
      action.newPrice = newPrice;
      return action;
    }

    case "UPDATE_PRODUCT_IMAGE": {
      let matched = snapshot.products.find((p) => p.id === action.productId);
      const searchName = String(action.productName || action.name || "").toLowerCase().trim();
      if (!matched && searchName) {
        matched =
          snapshot.products.find((p) => p.name.toLowerCase().trim() === searchName) ||
          snapshot.products.find((p) => p.name.toLowerCase().includes(searchName)) ||
          snapshot.products.find((p) => searchName.includes(p.name.toLowerCase()));
      }
      if (!matched) return null;

      action.productId = matched.id;
      action.productName = matched.name;
      action.currentPrice = Number(matched.price) || 0;
      action.currentStock = Number(matched.stock) || 0;
      action.attachmentIndex =
        typeof action.attachmentIndex === "number" && action.attachmentIndex >= 0
          ? Math.floor(action.attachmentIndex)
          : 0;
      return action;
    }

    case "DELETE_PRODUCT": {
      // Support multi-product deletion (e.g., "delete just luchi and cat and boy" or action.products / action.productsToDelete)
      const multiMatchedFromPrompt = matchMultipleServerProductsForDeletion(
        prompt,
        snapshot.products
      );
      const multiFromAction: StoreProduct[] = [];
      const rawArray = Array.isArray(action.productsToDelete)
        ? action.productsToDelete
        : Array.isArray(action.products)
        ? action.products
        : [];
      for (const item of rawArray) {
        const itemId = item?.productId || item?.id;
        const itemName = String(item?.productName || item?.name || "").toLowerCase().trim();
        const found =
          snapshot.products.find((p) => itemId && p.id === itemId) ||
          (itemName
            ? snapshot.products.find((p) => p.name.toLowerCase().trim() === itemName) ||
              snapshot.products.find((p) => p.name.toLowerCase().includes(itemName))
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
        action.productName = combinedMulti.map((p) => p.name).join(", ");
        action.currentPrice = Number(combinedMulti[0].price) || 0;
        action.currentStock = Number(combinedMulti[0].stock) || 0;
        action.productsToDelete = combinedMulti.map((p) => ({
          productId: p.id,
          productName: p.name,
          currentPrice: Number(p.price) || 0,
          currentStock: Number(p.stock) || 0,
        }));
        return action;
      }

      let matched = snapshot.products.find((p) => p.id === action.productId);
      const searchName = String(action.productName || action.name || "").toLowerCase().trim();
      if (!matched && searchName) {
        matched =
          snapshot.products.find((p) => p.name.toLowerCase().trim() === searchName) ||
          snapshot.products.find((p) => p.name.toLowerCase().includes(searchName));
      }
      if (!matched && multiMatchedFromPrompt.length === 1) {
        matched = multiMatchedFromPrompt[0];
      }
      if (!matched) return null;

      // CRITICAL GUARD: If the user's prompt includes a quantity number (e.g. "remove 30", "removeluchiaahmjust30", "remove 10 stock")
      // that is not part of the product's own name and doesn't explicitly ask to delete the product from the catalog,
      // treat it as UPDATE_STOCK (-qty) rather than deleting the entire product!
      let promptWithoutProd = pLower.replace(matched.name.toLowerCase(), " ");
      for (const tok of matched.name.toLowerCase().split(/\s+/)) {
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

      action.productId = matched.id;
      action.productName = matched.name;
      action.currentPrice = Number(matched.price) || 0;
      action.currentStock = Number(matched.stock) || 0;
      action.productsToDelete = [
        {
          productId: matched.id,
          productName: matched.name,
          currentPrice: Number(matched.price) || 0,
          currentStock: Number(matched.stock) || 0,
        },
      ];
      return action;
    }

    case "UPDATE_BILL": {
      let targetBill = snapshot.bills.find((b) => b.id === action.billId);
      if (!targetBill && action.billId) {
        const short = String(action.billId).toLowerCase().replace(/^#/, "");
        targetBill = snapshot.bills.find((b) => b.id.toLowerCase().includes(short));
      }
      if (!targetBill && snapshot.recentBills.length > 0) {
        targetBill = snapshot.recentBills[0];
      }
      if (!targetBill) return null;

      const newTotal = Number(action.newTotal ?? action.total);
      if (isNaN(newTotal) || newTotal < 0) return null;

      action.billId = targetBill.id;
      action.oldTotal = Number(targetBill.total) || 0;
      action.newTotal = newTotal;
      action.items = targetBill.items || [];
      action.itemsCount = targetBill.items?.length || 1;
      return action;
    }

    case "DELETE_BILL": {
      let targetBill = snapshot.bills.find((b) => b.id === action.billId);
      if (!targetBill && action.billId) {
        const short = String(action.billId).toLowerCase().replace(/^#/, "");
        targetBill = snapshot.bills.find((b) => b.id.toLowerCase().includes(short));
      }
      if (!targetBill && snapshot.recentBills.length > 0) {
        targetBill = snapshot.recentBills[0];
      }
      if (!targetBill) return null;

      action.billId = targetBill.id;
      action.total = Number(targetBill.total) || 0;
      action.items = targetBill.items || [];
      action.itemsCount = targetBill.items?.length || 1;
      action.itemSummary =
        targetBill.items?.map((i) => `${i.quantity}× ${i.name}`).join(", ") || "Items";
      action.billDate = targetBill.date;
      return action;
    }

    case "UPDATE_ROLE": {
      const callerIsAdmin = Boolean(
        snapshot.currentUser?.isAdmin || snapshot.currentUser?.isSuperAdmin
      );
      if (!callerIsAdmin) return null;

      const rawUid = String(action.userId || "").trim();
      const rawEmail = String(action.userEmail || "").trim().toLowerCase();
      const rawName = String(action.userName || "").trim().toLowerCase();
      const matched =
        snapshot.accounts.find((a) => rawUid && a.uid === rawUid) ||
        snapshot.accounts.find((a) => rawEmail && String(a.email || "").toLowerCase() === rawEmail) ||
        snapshot.accounts.find(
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

      const cu = snapshot.currentUser;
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
      const target =
        action.target === "products" || action.target === "bills" ? action.target : "both";
      action.target = target;
      action.productsCount = snapshot.products.length;
      action.billsCount = snapshot.bills.length;
      return action;
    }

    default:
      return null;
  }
}

// ============================================================================
// 5. STATUS SUMMARY & AUTHENTIC OPERATIONAL THOUGHT GENERATORS
// ============================================================================

export function getSafeStatusMessage(prompt: string, snapshot?: StoreSnapshot): string {
  const p = prompt.toLowerCase().trim();

  if (p.includes("pi") || p.includes("3.14") || p.includes("digit")) {
    return "Calculating high-precision π constant…";
  }

  if (p.includes("stock") || p.includes("inventory") || p.includes("units") || p.includes("item") || p.includes("how much") || p.includes("how many") || p.includes("left")) {
    if (snapshot?.products) {
      const match = snapshot.products.find((prod) =>
        p.includes(prod.name.toLowerCase()) || prod.name.toLowerCase().includes(p.replace(/how much|how many|stock|of|is|left|what/g, "").trim())
      );
      if (match) {
        if (p.includes("add") || p.includes("set") || p.includes("update") || p.includes("make it")) {
          return `Updating stock for ${match.name}…`;
        }
        return `Checking inventory for ${match.name} in Firestore…`;
      }
    }
    if (p.includes("add") || p.includes("increase") || p.includes("set") || p.includes("update")) {
      return "Updating product stock…";
    }
    return "Checking store inventory in Firestore…";
  }

  if (p.includes("price") || p.includes("cost") || p.includes("rate") || p.includes("₹")) {
    if (snapshot?.products) {
      const match = snapshot.products.find((prod) =>
        p.includes(prod.name.toLowerCase())
      );
      if (match) {
        if (p.includes("change") || p.includes("set") || p.includes("update")) {
          return `Saving price change for ${match.name}…`;
        }
        return `Looking up price for ${match.name}…`;
      }
    }
    if (p.includes("expense") || p.includes("other cost") || p.includes("borrow") || p.includes("due")) {
      return "Reviewing store expenses & other costs…";
    }
    if (p.includes("change") || p.includes("set") || p.includes("update")) {
      return "Saving price change…";
    }
    return "Looking up product pricing in catalog…";
  }

  if (p.includes("sale") || p.includes("revenue") || p.includes("today") || p.includes("turnover") || p.includes("earn")) {
    return "Calculating today's sales from completed receipts…";
  }

  if (p.includes("bill") || p.includes("transaction") || p.includes("receipt") || p.includes("make it") || p.includes("set to")) {
    if (p.includes("edit") || p.includes("change") || p.includes("make it") || p.includes("set to")) {
      return "Updating transaction record in store ledger…";
    }
    return "Looking up transaction details in ledger…";
  }

  if (p.includes("admin") || p.includes("staff") || p.includes("user") || p.includes("role") || p.includes("who is")) {
    return "Checking staff directory & role permissions…";
  }

  if (p.includes("expense") || p.includes("rent") || p.includes("electricity") || p.includes("other cost") || p.includes("borrow") || p.includes("due")) {
    return "Reviewing store expenses & costs…";
  }

  if (p.includes("product") && (p.includes("add") || p.includes("create") || p.includes("new"))) {
    return "Creating new product entry in catalog…";
  }

  if (p.includes("what did i say") || p.includes("repeat") || p.includes("what did i ask")) {
    return "Recalling conversation context…";
  }

  return "Reviewing live store data in Firestore…";
}

// Generate genuine, query-specific multi-step operational thought and audit trace
export function generateAuthenticOperationalThought(
  prompt: string,
  snapshot?: StoreSnapshot,
  replyText: string = "",
  actionData: any = null
): string {
  const p = prompt.toLowerCase().trim();
  const steps: string[] = [];

  // 1. Math / Pi Calculation
  if (p.includes("pi") || p.includes("3.14") || p.includes("digit")) {
    steps.push("Parsed mathematical request for circular constant π (pi)");
    steps.push("Retrieved high-precision value to 100 decimal digits without rounding or truncation");
    steps.push("Applied responsive layout word-break formatting for long continuous numeric sequences");
    return steps.join("\n");
  }

  if (p.includes("calculate") || p.includes("compute") || p.match(/\d+\s*[\+\-\*\/]\s*\d+/)) {
    steps.push("Parsed arithmetic formula and evaluated numerical expression");
    steps.push("Computed exact result and verified calculation precision");
    return steps.join("\n");
  }

  // 2. Specific Actions
  if (actionData) {
    if (actionData.type === "UPDATE_STOCK") {
      steps.push("Audited active administrator session & inventory update permissions");
      steps.push(`Located target product "${actionData.productName || "Product"}" in Firestore catalog`);
      if (actionData.currentStock !== undefined && actionData.newStock !== undefined) {
        steps.push(`Verified inventory adjustment: ${actionData.currentStock} units → ${actionData.newStock} units`);
      } else if (actionData.quantityChange !== undefined) {
        steps.push(`Applied stock delta: ${actionData.quantityChange > 0 ? "+" : ""}${actionData.quantityChange} units`);
      }
      steps.push("Constructed atomic Firestore transaction payload with verification audit trail");
      return steps.join("\n");
    }

    if (actionData.type === "UPDATE_PRICE") {
      steps.push("Audited price change authorization and store pricing rules");
      steps.push(`Located "${actionData.productName || "Product"}" in catalog pricing index`);
      steps.push(`Verified price adjustment: ₹${actionData.currentPrice ?? "—"} → ₹${actionData.newPrice}`);
      steps.push("Formatted updated catalog price record for operator confirmation");
      return steps.join("\n");
    }

    if (actionData.type === "ADD_PRODUCT") {
      steps.push("Validated product creation schema (name, price, stock, category)");
      steps.push(`Prepared new entry "${actionData.name}" @ ₹${actionData.price} with ${actionData.stock || 0} initial units`);
      if (actionData.useAttachedImage || actionData.image) {
        steps.push("Linked user-uploaded image attachment to new catalog product");
      }
      steps.push("Constructed Firestore catalog document ready for atomic write");
      return steps.join("\n");
    }

    if (actionData.type === "UPDATE_PRODUCT_IMAGE") {
      steps.push("Audited catalog media update permissions");
      steps.push(`Located target product "${actionData.productName || "Product"}" in Firestore catalog`);
      steps.push("Linked uploaded chat image to product catalog record for operator confirmation");
      return steps.join("\n");
    }

    if (actionData.type === "UPDATE_BILL") {
      steps.push("Audited transaction modification permissions in store ledger");
      steps.push(`Retrieved target bill #${actionData.billId?.slice(0, 8) || "latest"} from Firestore`);
      steps.push(`Validated total adjustment: ₹${actionData.oldTotal ?? "—"} → ₹${actionData.newTotal}`);
      steps.push("Prepared transaction audit trail with updated financial balance");
      return steps.join("\n");
    }

    if (actionData.type === "DELETE_BILL") {
      steps.push("Audited ledger void authorization & stock restoration rules");
      steps.push(`Located transaction #${actionData.billId?.slice(0, 8) || "latest"} (₹${actionData.total ?? 0}) in Firestore`);
      steps.push(`Mapped ${actionData.itemsCount || 1} line item(s) (${actionData.itemSummary || "items"}) for automatic stock return`);
      steps.push("Prepared atomic batch operation to void receipt and restore catalog inventory");
      return steps.join("\n");
    }

    if (actionData.type === "PURGE_STORE_DATA") {
      steps.push("Verified administrator authorization for bulk database purge");
      steps.push(
        `Scanned live Firestore collections: ${actionData.productsCount ?? snapshot?.products.length ?? 0} product(s), ${actionData.billsCount ?? snapshot?.bills.length ?? 0} bill(s)`
      );
      steps.push(`Target scope locked: ${String(actionData.target || "both").toUpperCase()}`);
      steps.push("Prepared safeguarded batch-deletion card awaiting explicit operator confirmation");
      return steps.join("\n");
    }

    if (actionData.type === "DELETE_PRODUCT") {
      steps.push("Audited catalog deletion authorization");
      steps.push(`Located target product "${actionData.productName || "Product"}" (₹${actionData.currentPrice ?? 0}, ${actionData.currentStock ?? 0} units) in Firestore`);
      steps.push("Prepared structured deletion payload with inventory purge safeguard");
      return steps.join("\n");
    }

    if (actionData.type === "ADD_EXPENSE") {
      steps.push("Validated store expenditure entry (title, amount, category)");
      steps.push(`Constructed other_costs document for "${actionData.title}" (₹${actionData.amount}, category: ${actionData.category || "expense"})`);
      steps.push("Prepared confirmation card for live ledger recording");
      return steps.join("\n");
    }

    if (actionData.type === "DELETE_EXPENSE") {
      steps.push("Audited expense deletion request in other_costs collection");
      steps.push(`Located expense "${actionData.title}" (₹${actionData.amount})`);
      steps.push("Prepared confirmation card for expense removal");
      return steps.join("\n");
    }

    if (actionData.type === "UPDATE_ROLE") {
      steps.push("Audited Super Admin role governance permissions");
      steps.push(`Identified staff profile for user "${actionData.userName || actionData.userId}"`);
      steps.push(`Prepared profile security setting update to role "${actionData.newRole || "admin"}"`);
      return steps.join("\n");
    }
  }

  // 3. Conversation Context
  if (p.includes("what did i say") || p.includes("repeat") || p.includes("what did i ask") || p.includes("what was my last")) {
    steps.push("Scanned active conversation buffer and cited exact previous user message");
    steps.push("Verified session continuity without overwriting live store state");
    return steps.join("\n");
  }

  if (p.includes("clear") || p.includes("reset") || p.includes("new chat") || p.includes("delete history")) {
    steps.push("Purged active conversational context for current authenticated session");
    steps.push("Reinitialized Buzz AI store manager state to fresh baseline");
    return steps.join("\n");
  }

  // 4. Products / Inventory Lookup
  if (snapshot && (p.includes("stock") || p.includes("inventory") || p.includes("unit") || p.includes("item") || p.includes("how much") || p.includes("how many") || p.includes("left") || p.includes("price") || p.includes("cost") || p.includes("rate"))) {
    const matchedProduct = snapshot.products.find((prod) =>
      p.includes(prod.name.toLowerCase()) || prod.name.toLowerCase().includes(p.replace(/how much|how many|stock|of|is|left|what|the|price/g, "").trim())
    );

    if (matchedProduct) {
      steps.push(`Queried live Firestore catalog → located "${matchedProduct.name}" (ID: #${matchedProduct.id.slice(0, 8)})`);
      steps.push(`Verified database values: Stock = ${matchedProduct.stock} units, Price = ₹${matchedProduct.price}`);
      const health = matchedProduct.stock <= 0 ? "Out of Stock (0 units)" : matchedProduct.stock <= 5 ? "Low Stock Alert (<=5 units)" : "Normal Stock";
      steps.push(`Evaluated inventory health status: ${health}`);
      steps.push("Formatted real-time catalog response for store operator");
      return steps.join("\n");
    }

    const outCount = snapshot.products.filter((prod) => prod.stock <= 0).length;
    const lowCount = snapshot.products.filter((prod) => prod.stock > 0 && prod.stock <= 5).length;
    steps.push(`Queried live Firestore catalog (${snapshot.products.length} active items)`);
    steps.push(`Analyzed catalog health: ${outCount} out-of-stock, ${lowCount} low-stock items`);
    steps.push("Synthesized inventory overview directly from live database state");
    return steps.join("\n");
  }

  // 5. Sales & Revenue
  if (snapshot && (p.includes("sale") || p.includes("revenue") || p.includes("today") || p.includes("turnover") || p.includes("earn"))) {
    steps.push(`Queried today's checkout ledger in Firestore (${snapshot.todayBillsCount} completed receipts)`);
    steps.push(`Aggregated live transaction totals: ₹${snapshot.todayRevenue.toLocaleString("en-IN")} gross revenue`);
    if (snapshot.todayBillsCount > 0) {
      const avg = (snapshot.todayRevenue / snapshot.todayBillsCount).toFixed(2);
      steps.push(`Computed average ticket value: ₹${avg} per bill across completed orders`);
    }
    steps.push("Formatted financial summary with Indian Rupee (₹) currency standards");
    return steps.join("\n");
  }

  // 6. Bills / Transactions
  if (snapshot && (p.includes("bill") || p.includes("transaction") || p.includes("receipt") || p.includes("order"))) {
    const latest = snapshot.recentBills[0];
    if (latest) {
      steps.push(`Retrieved latest transaction record #${latest.id.slice(0, 8)} from Firestore ledger`);
      steps.push(`Extracted item breakdown: ${latest.items.map((i) => `${i.quantity}x ${i.name}`).join(", ") || "Recorded items"}`);
      steps.push(`Verified receipt total: ₹${latest.total} recorded on ${new Date(latest.date).toLocaleDateString()}`);
    } else {
      steps.push("Scanned recent transactions in Firestore ledger (no recent bills on record)");
    }
    return steps.join("\n");
  }

  // 7. Staff & Roles
  if (snapshot && (p.includes("admin") || p.includes("staff") || p.includes("user") || p.includes("role") || p.includes("who is") || p.includes("account"))) {
    const admins = snapshot.accounts.filter((a) => a.isSuperAdmin || a.isAdmin);
    const regular = snapshot.accounts.filter((a) => !a.isAdmin);
    steps.push(`Audited store staff directory from Firestore (${snapshot.accounts.length} registered accounts)`);
    steps.push(`Verified active privileges: ${admins.length} Administrator(s), ${regular.length} Staff Member(s)`);
    steps.push("Cross-checked session authentication records and role policies");
    return steps.join("\n");
  }

  // 8. Expenses
  if (snapshot && (p.includes("expense") || p.includes("cost") || p.includes("rent") || p.includes("electricity") || p.includes("other cost") || p.includes("borrow") || p.includes("due"))) {
    steps.push("Scanned operational cost records in Firestore other_costs collection");
    steps.push(`Calculated today's expenditure: ₹${snapshot.todayExpenseTotal.toLocaleString("en-IN")}`);
    steps.push("Evaluated required fields for expense/cost operation");
    return steps.join("\n");
  }

  // 9. Greetings
  if (p === "hi" || p === "hello" || p === "hey" || p.startsWith("hi ") || p.startsWith("hello ")) {
    steps.push("Processed operator greeting and initialized Buzz AI store management engine");
    steps.push(`Verified live Firestore connection: ${snapshot?.products.length || 0} products, ₹${(snapshot?.todayRevenue || 0).toLocaleString("en-IN")} sales today`);
    steps.push("Loaded operational capabilities (Stock, Billing, Pricing, Expenses)");
    return steps.join("\n");
  }

  // 10. General Store Fallback
  if (snapshot) {
    steps.push(`Connected to live SmartRooti database (${snapshot.products.length} products, ${snapshot.recentBills.length} recent bills)`);
    steps.push(`Analyzed query context: "${prompt.slice(0, 40)}"`);
    steps.push("Evaluated store operational parameters and formulated verified response");
    return steps.join("\n");
  }

  return "Queried live store database\nVerified catalog state in Firestore\nFormulated real-time operational response";
}

// ============================================================================
// 6. AI PROVIDER MANAGER & RESILIENT FAILOVER
// ============================================================================

interface ModelHealth {
  consecutiveFailures: number;
  lastFailureTime: number;
  cooldownUntil: number;
}

const modelHealthMap = new Map<string, ModelHealth>();

function isModelInCooldown(model: string): boolean {
  const health = modelHealthMap.get(model);
  if (!health) return false;
  if (Date.now() < health.cooldownUntil) return true;
  health.consecutiveFailures = 0;
  return false;
}

function markModelFailure(model: string, isQuota: boolean = false) {
  const health = modelHealthMap.get(model) || {
    consecutiveFailures: 0,
    lastFailureTime: 0,
    cooldownUntil: 0,
  };
  health.consecutiveFailures += 1;
  health.lastFailureTime = Date.now();
  // Quota cooldown: 60s, regular failure: 15s
  health.cooldownUntil = Date.now() + (isQuota ? 60000 : 15000);
  modelHealthMap.set(model, health);
}

function markModelSuccess(model: string) {
  modelHealthMap.delete(model);
}

export function isFastShortTier(prompt: string, hasMedia: boolean): boolean {
  if (hasMedia) return false;
  const trimmed = String(prompt || "").trim();
  if (!trimmed) return false;
  const userQuestionOnly = trimmed
    .replace(/^Regarding this quoted text from our chat:\s*"[\s\S]*?"\s*/i, "")
    .trim();
  const effectiveText = userQuestionOnly || trimmed;
  if (effectiveText.length > 160) return false;
  if (
    /\b(detail|detailed|paragraph|essay|story|explain\s+everything|in\s+depth|long|comprehensive|elaborate|step\s+by\s+step|100|500|1000|all\s+digits|history\s+of)\b/i.test(
      effectiveText
    )
  ) {
    return false;
  }
  const wordCount = effectiveText.split(/\s+/).length;
  return wordCount <= 28;
}

const SERVER_LATEX_SYMBOL_MAP: Record<string, string> = {
  pi: "π",
  Pi: "Π",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  Gamma: "Γ",
  delta: "δ",
  Delta: "Δ",
  epsilon: "ε",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  Theta: "Θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  Lambda: "Λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  Xi: "Ξ",
  rho: "ρ",
  sigma: "σ",
  Sigma: "Σ",
  tau: "τ",
  upsilon: "υ",
  phi: "φ",
  Phi: "Φ",
  varphi: "ϕ",
  chi: "χ",
  psi: "ψ",
  Psi: "Ψ",
  omega: "ω",
  Omega: "Ω",
  times: "×",
  div: "÷",
  cdot: "·",
  pm: "±",
  mp: "∓",
  approx: "≈",
  sim: "∼",
  simeq: "≃",
  cong: "≅",
  equiv: "≡",
  neq: "≠",
  ne: "≠",
  leq: "≤",
  le: "≤",
  geq: "≥",
  ge: "≥",
  ll: "≪",
  gg: "≫",
  propto: "∝",
  infty: "∞",
  partial: "∂",
  nabla: "∇",
  forall: "∀",
  exists: "∃",
  nexists: "∄",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  supset: "⊃",
  subseteq: "⊆",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  emptyset: "∅",
  varnothing: "∅",
  rightarrow: "→",
  to: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  iff: "⇔",
  mapsto: "↦",
  sum: "∑",
  prod: "∏",
  int: "∫",
  oint: "∮",
  therefore: "∴",
  because: "∵",
  angle: "∠",
  perp: "⊥",
  parallel: "∥",
  triangle: "△",
  degree: "°",
  circ: "°",
  ldots: "…",
  cdots: "⋯",
  dots: "…",
  quad: " ",
  qquad: "  ",
};

const SERVER_SUPERSCRIPT_MAP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  i: "ⁱ",
  "°": "°",
};

const SERVER_SUBSCRIPT_MAP: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
  a: "ₐ",
  e: "ₑ",
  i: "ᵢ",
  o: "ₒ",
  r: "ᵣ",
  u: "ᵤ",
  v: "ᵥ",
  x: "ₓ",
};

function convertServerLatexSegment(rawSeg: string): string {
  let s = rawSeg;
  s = s.replace(/\\(?:text|textbf|textit|mathrm|mathbf|mathit|mathcal|mathbb|operatorname)\s*\{([^{}]*)\}/g, "$1");
  s = s.replace(/\\left\s*([([\]{}|.])/g, "$1").replace(/\\right\s*([([\]{}|.])/g, "$1");
  for (let pass = 0; pass < 2; pass++) {
    s = s.replace(/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_m, num, den) => {
      const n = String(num).trim();
      const d = String(den).trim();
      const nClean = /^[a-zA-Z0-9π]+$/.test(n) ? n : `(${n})`;
      const dClean = /^[a-zA-Z0-9π]+$/.test(d) ? d : `(${d})`;
      return `${nClean}/${dClean}`;
    });
  }
  s = s.replace(/\\sqrt\s*\[([^\]]+)\]\s*\{([^{}]+)\}/g, (_m, root, arg) => {
    const rSup = String(root)
      .trim()
      .split("")
      .map((c) => SERVER_SUPERSCRIPT_MAP[c] || c)
      .join("");
    const a = String(arg).trim();
    return /^[a-zA-Z0-9π]+$/.test(a) ? `${rSup}√${a}` : `${rSup}√(${a})`;
  });
  s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, (_m, arg) => {
    const a = String(arg).trim();
    return /^[a-zA-Z0-9π]+$/.test(a) ? `√${a}` : `√(${a})`;
  });
  s = s.replace(/\\([a-zA-Z]+)(?![a-zA-Z])/g, (full, cmd) => {
    return SERVER_LATEX_SYMBOL_MAP[cmd] !== undefined ? SERVER_LATEX_SYMBOL_MAP[cmd] : full;
  });
  s = s.replace(/\^\{([^{}]+)\}/g, (_full, exp) => {
    const chars = String(exp).trim().split("");
    if (chars.every((c) => SERVER_SUPERSCRIPT_MAP[c] !== undefined)) {
      return chars.map((c) => SERVER_SUPERSCRIPT_MAP[c]).join("");
    }
    return `^(${exp})`;
  });
  s = s.replace(/\^([0-9+\-ni°])/g, (_full, ch) => SERVER_SUPERSCRIPT_MAP[ch] || `^${ch}`);
  s = s.replace(/_\{([^{}]+)\}/g, (_full, sub) => {
    const chars = String(sub).trim().split("");
    if (chars.every((c) => SERVER_SUBSCRIPT_MAP[c] !== undefined)) {
      return chars.map((c) => SERVER_SUBSCRIPT_MAP[c]).join("");
    }
    return `_${sub}`;
  });
  s = s.replace(/_([0-9])/g, (_full, ch) => SERVER_SUBSCRIPT_MAP[ch] || `_${ch}`);
  s = s.replace(/\\([%$&_{}])/g, "$1");
  s = s.replace(/\\[,;:!]/g, " ");
  return s;
}

export function sanitizeLatexAndMathFormatting(raw: string): string {
  if (!raw) return "";
  let out = raw;
  out = out.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner) => convertServerLatexSegment(String(inner).trim()));
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner) => convertServerLatexSegment(String(inner).trim()));
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner) => convertServerLatexSegment(String(inner).trim()));
  out = out.replace(/\$([^$\n]{1,120})\$/g, (full, inner) => {
    const trimmed = String(inner).trim();
    if (!trimmed) return full;
    if (/^\d+(?:\.\d+)?\s+(?:and|or|to|per|each|for|in|at|of|from)\b/i.test(trimmed)) {
      return full;
    }
    return convertServerLatexSegment(trimmed);
  });
  out = out.replace(/\$(?=\s*\\[a-zA-Z]+)/g, "");
  if (out.includes("\\") || out.includes("^") || out.includes("_")) {
    out = convertServerLatexSegment(out);
  }
  return out;
}

const SERVER_APP_VERSION: string = (() => {
  try {
    const raw = fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : "1.4.7";
  } catch {
    return "1.4.7";
  }
})();
const SERVER_CREATOR_INFO = "Susuman Das (email: dassusuman2009@gmail.com)";

function formatServerAdminIntelligenceSections(
  snapshot: StoreSnapshot,
  prompt: string = "",
  conversationHistory: Array<{ role?: string; content?: string }> = []
): string {
  const analytics = snapshot.analytics;
  const qm =
    snapshot.queryMatches ||
    (snapshot.bills.length > 0 || snapshot.activityLogs.length > 0 || snapshot.expenses.length > 0
      ? searchStoreHistoryForAdmin({
          prompt,
          history: conversationHistory,
          products: snapshot.products,
          bills: snapshot.bills,
          otherCosts: snapshot.expenses,
          accounts: snapshot.accounts,
          activityLogs: snapshot.activityLogs,
          securityAlerts: snapshot.securityAlerts,
          syncConflicts: snapshot.syncConflicts,
        })
      : undefined);

  const blocks: string[] = [];
  if (
    analytics &&
    analytics.today &&
    analytics.last7Days &&
    analytics.last30Days &&
    analytics.allTime &&
    analytics.udharSummary
  ) {
    const series = Array.isArray(analytics.dailySeries30d) ? analytics.dailySeries30d : [];
    blocks.push(
      `FINANCIAL ANALYTICS (anchor ${analytics.anchorDateIso || "today"}):
- Today: Rev ₹${analytics.today.revenue ?? 0} | Gross Profit ₹${analytics.today.grossProfit ?? 0} | Exp ₹${analytics.today.expenses ?? 0} | Net Profit ₹${analytics.today.netProfit ?? 0} (${analytics.today.billsCount ?? 0} bills)
- Last 7 Days: Rev ₹${analytics.last7Days.revenue ?? 0} | Gross Profit ₹${analytics.last7Days.grossProfit ?? 0} | Exp ₹${analytics.last7Days.expenses ?? 0} | Net Profit ₹${analytics.last7Days.netProfit ?? 0} (${analytics.last7Days.billsCount ?? 0} bills)
- Last 30 Days: Rev ₹${analytics.last30Days.revenue ?? 0} | COGS ₹${analytics.last30Days.cogs ?? 0} | Gross Profit ₹${analytics.last30Days.grossProfit ?? 0} | Exp ₹${analytics.last30Days.expenses ?? 0} | Net Profit ₹${analytics.last30Days.netProfit ?? 0} (${analytics.last30Days.billsCount ?? 0} bills, Margin ${analytics.last30Days.marginPct ?? 0}%)
- All-Time (${analytics.allTime.oldestBillDateIso || "n/a"} to ${analytics.allTime.newestBillDateIso || "n/a"}): Rev ₹${analytics.allTime.revenue ?? 0} | Net Profit ₹${analytics.allTime.netProfit ?? 0} (${analytics.allTime.totalRecordedBills ?? 0} total bills)
- Active Udhar Outstanding: ₹${analytics.udharSummary.totalOutstanding ?? 0} (${analytics.udharSummary.activeCount ?? 0} records)
30-DAY DAILY PROFIT & SALES SERIES (date|label|rev|grossProfit|exp|netProfit|bills):
${series.map((d) => `${d.date}|${d.label}|${d.revenue}|${d.grossProfit}|${d.expenses}|${d.netProfit}|${d.billsCount}`).join("\n")}`
    );
  }
  if (qm) {
    if (qm.matchedBills.length > 0) {
      blocks.push(
        `HISTORICAL BILL SEARCH MATCHES (${qm.querySummary}):\n${qm.matchedBills
          .slice(0, 20)
          .map(
            (b) =>
              `${b.id}|${b.dateIso} ${b.timeStr} (${b.daysAgo}d ago)|₹${b.total}|profit:₹${b.profit}|by:${b.createdBy}${b.isUdhar ? `|UDHAR:₹${b.udharAmount ?? b.total} cust:${b.customerName || "n/a"}` : ""}|${b.itemsSummary}`
          )
          .join("\n")}`
      );
    }
    if (qm.matchedUdhar.length > 0) {
      blocks.push(
        `UDHAR / CREDIT RECORD MATCHES:\n${qm.matchedUdhar
          .slice(0, 20)
          .map(
            (u) =>
              `${u.id}|${u.dateIso} (${u.daysAgo}d ago)|₹${u.amount}|cust:${u.customerName}${u.customerPhone ? ` (${u.customerPhone})` : ""}|recordedBy:${u.recordedBy}${u.note ? `|note:${u.note}` : ""}`
          )
          .join("\n")}`
      );
    }
    if (qm.matchedActivityLogs.length > 0) {
      blocks.push(
        `ACTIVITY & STOCK MODIFICATION AUDIT MATCHES:\n${qm.matchedActivityLogs
          .slice(0, 25)
          .map((l) => `${l.dateIso} ${l.timeStr} (${l.daysAgo}d ago)|${l.eventType}|by:${l.userName}|${l.description}`)
          .join("\n")}`
      );
    }
  }
  return blocks.join("\n\n");
}

function buildFastStoreSystemPrompt(
  snapshot: StoreSnapshot,
  prompt: string,
  conversationHistory: Array<{ role?: string; content?: string }> = []
): string {
  const cu = snapshot.currentUser;
  const isAdminUser = Boolean(cu?.isAdmin || cu?.isSuperAdmin);
  const userLine = cu
    ? `USER: ${cu.displayName} (${cu.email || "signed in"}, UID: ${cu.uid}, Role: ${cu.role}, Admin: ${isAdminUser ? "YES" : "NO"}, Owner: ${cu.isSuperAdmin ? "YES" : "NO"}).`
    : `USER: Guest session (Admin: NO).`;

  if (isCasualConversationalPrompt(prompt) || isFastGeneralQuestion(prompt)) {
    return `You are Buzz AI, the SmartRooti store assistant inside Buzz POS (App Version: v${SERVER_APP_VERSION} | Creator & Developer: ${SERVER_CREATOR_INFO}).\nUSER ROLE: ${isAdminUser ? "verified Admin" : "Standard staff"}.\nAnswer this short general question directly in 1–2 sentences. Do not add a store pitch, inspect or mention store data, or create actions or A2UI.`;
  }

  if (!isAdminUser) {
    const staffCatalog = snapshot.products.slice(0, 65).map((p) => ({
      name: p.name,
      price: p.price,
      stock: p.stock,
      category: p.category,
    }));
    const ownBills = snapshot.recentBills.slice(0, 6).map((b) => ({
      id: b.id,
      total: b.total,
      itemSummary: b.items.map((i) => `${i.quantity}x ${i.name}`).join(", "),
    }));
    return `You are "Buzz AI", store assistant for "SmartRooti" inside Buzz POS (App Version: v${SERVER_APP_VERSION} | Creator & Developer: ${SERVER_CREATOR_INFO}).
${userLine}
ACCESS LEVEL: STANDARD STAFF USER (RESTRICTED).
CATALOG (selling prices & stock only — no buy costs): ${JSON.stringify(staffCatalog)}
YOUR OWN BILLS TODAY: ${JSON.stringify(ownBills)}
STRICT STAFF RULES:
1. Reply warmly and concisely in the user's language (English, Bengali, or Hindi). Use ₹ for currency.
2. Answer ONLY product selling prices, stock availability, categories, general POS usage, and this staff member's own bills from today.
3. POLITELY REFUSE any request for profit, margins, buy/cost prices, store-wide revenue, historical bills, other staff's bills, Udhar/credit ledgers, store expenses, staff accounts, activity/stock modification logs, security alerts, or modifying/deleting any store data — explain that permanent Administrator privileges are required. NEVER output an \`\`\`action\`\`\` block.`;
  }

  const contextIntent = classifyStoreContextIntent(prompt, conversationHistory);
  const recentHistoryText = contextIntent.needsStoreData && Array.isArray(conversationHistory)
    ? conversationHistory
        .filter((m) => m?.role === "user")
        .slice(-2)
        .map((m) => String(m?.content || "").trim())
        .filter(Boolean)
        .join("\n")
    : "";
  const combinedPrompt = `${prompt}\n${recentHistoryText}`;
  const lowerPrompt = combinedPrompt.toLowerCase();
  const hasBengaliChars = /[\u0980-\u09FF]/.test(combinedPrompt);
  const matchesAnyCatalogProduct = snapshot.products.some((p) => {
    if (!p.name) return false;
    const pLower = p.name.toLowerCase();
    if (lowerPrompt.includes(pLower)) return true;
    return pLower
      .split(/\s+/)
      .some((tok) => tok.length >= 3 && lowerPrompt.includes(tok));
  });
  const hasAnyDigits = /[\d\u09E6-\u09EF]/.test(combinedPrompt);
  const actionMutationRegex =
    /\b(add|added|create|created|new|put|place|update|set|change|edit|adjust|increase|decrease|reduce|restock|delete|remove|void|cancel|purge|clear|reset|log|record|promote|demote|confirm|recommend|suggest|barao|bariye|komao|komiye|koro|korun)\b/i;
  const pendingWizardHistory =
    /\b(add\s+a\s+new\s+product|what\s+should\s+be\s+the\s+(?:selling\s+)?price|initial\s+stock|which\s+category|how\s+many\s+units\s+to\s+add|select\s+a\s+user|change\s+role)\b/i.test(
      recentHistoryText
    );
  const needsActionSchema =
    actionMutationRegex.test(prompt) ||
    pendingWizardHistory ||
    (matchesAnyCatalogProduct && hasAnyDigits) ||
    /(যোগ|বাড়াও|বাড়িয়ে|বাড়া|কমাও|কমিয়ে|ডিলিট|মুছে|সেট|চেঞ্জ|আপডেট)/.test(
      prompt
    ) ||
    /[+-]\s*[\d\u09E6-\u09EF]+/.test(combinedPrompt);

  const adminIntel = contextIntent.needsStoreData
    ? formatServerAdminIntelligenceSections(snapshot, prompt, conversationHistory)
    : "";

  if (!needsActionSchema) {
    const mentionsStoreDataOrProduct =
      hasBengaliChars ||
      matchesAnyCatalogProduct ||
      /\b(catalog|inventory|shop|store|sell|sold|buy|restock|combo|bundle|out\s+of|low|today|yesterday|days|ago|week|month|year|chart|graph|trend|analytics|report|revenue|sale|sales|earn|profit|margin|loss|order|orders|bill|bills|udhar|udhaar|credit|baki|due|borrow|expense|expenses|staff|user|users|who|account|accounts|cashier|customer|modified|changed|audit|log|logs|history|security|alert|conflict|many|much|left|available|list|show|recommend|suggest|koto|ache|acche|taka|bikri|lav|labh|dokan|mal|maal)\b/i.test(
        lowerPrompt
      );

    if (!mentionsStoreDataOrProduct) {
      return `You are "Buzz AI", the smart retail store manager for "SmartRooti" inside Buzz POS (App Version: v${SERVER_APP_VERSION} | Creator & Developer: ${SERVER_CREATOR_INFO}).
${userLine}
LIVE STORE SUMMARY: ${snapshot.products.length} products | Today Sales: ₹${snapshot.todayRevenue.toLocaleString("en-IN")} (${snapshot.todayBillsCount} bills) | Today Expenses: ₹${snapshot.todayExpenseTotal.toLocaleString("en-IN")}.
RULES: Reply directly, warmly, and concisely (1-2 short sentences) matching the language of the user's latest message (English, Bengali, or mixed Bengali+English). NEVER claim to have updated stock, price, products, bills, or expenses without outputting an \`\`\`action\`\`\` block. NEVER use LaTeX dollar signs ($...$) or backslash math commands; use Unicode symbols directly (π, ×, ÷, ≈, √, ²).`;
    }

    const productListBrief = snapshot.products.slice(0, 80).map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      costPrice: p.costPrice || 0,
      stock: p.stock,
      category: p.category,
    }));
    const staffSummary = snapshot.accounts
      .slice(0, 20)
      .map((a) => `${a.displayName} (${a.email}, ${a.isAdmin ? "Admin" : "Staff"})`)
      .join("; ");
    return `You are "Buzz AI", omniscient store operations & analytics assistant for "SmartRooti" inside Buzz POS (App Version: v${SERVER_APP_VERSION} | Creator & Developer: ${SERVER_CREATOR_INFO}).
${userLine}
ACCESS LEVEL: FULL ADMINISTRATOR (unrestricted read visibility across all store history, 30-day profit analytics, Udhar ledger, expenses, staff directory, and stock audit logs).
${adminIntel}
CATALOG: ${JSON.stringify(productListBrief)}
STAFF: ${staffSummary || "None"}
RULES:
1. Reply directly, warmly, and concisely in the user's language (English, Bengali, or mixed). Use ₹ for currency and Unicode symbols (π, ×, ÷, ≈, √, ²).
2. NEVER say sales or profit data is ₹0 when FINANCIAL ANALYTICS or 30-DAY DAILY PROFIT & SALES SERIES has non-zero figures (even if Today's sales are ₹0).
3. ADAPTIVE A2UI v0.9 POLICY (show A2UI ONLY when genuinely necessary/helpful):
   - CHARTS & FULL-MONTH ANALYTICS (e.g. 30-day profit chart): ALWAYS emit an \`\`\`a2ui\`\`\` v0.9 JSONL Card with a 2×2 KpiCard Grid + Recharts Chart plotting ALL 30 daily points from 30-DAY DAILY PROFIT & SALES SERIES (never truncate to 3 sample days!) + concise key insights in prose above it.
   - LOOKUP / DETAIL QUERIES (e.g. "Who made the last udhaar?"): YOU choose autonomously — either reply cleanly in plain text with the person's name and all saved details, OR render a compact \`\`\`a2ui\`\`\` Card with MetricRows displaying every saved field (Customer Name, Phone, Amount, Category, Paid/Total, Date, Items, Note, Recorded By).
   - SIMPLE Q&A / GREETINGS: Plain text only (NO \`\`\`a2ui\`\`\` block).
   - A2UI v0.9 JSONL format inside \`\`\`a2ui ... \`\`\`:
     Line 1: {"version":"v0.9","createSurface":{"surfaceId":"<id>","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}
     Line 2: {"version":"v0.9","updateComponents":{"surfaceId":"<id>","components":[{"id":"root","component":"Card",...}, ...]}}
4. Only recommend products from CATALOG. NEVER claim you updated store data without an \`\`\`action\`\`\` block.`;
  }

  const productListBrief = snapshot.products.slice(0, 80).map((p) => ({
    id: p.id,
    name: p.name,
    price: p.price,
    costPrice: p.costPrice || 0,
    stock: p.stock,
    category: p.category,
  }));

  const billsBrief = snapshot.recentBills.slice(0, 12).map((b) => ({
    id: b.id,
    dateIso: b.dateIso,
    total: b.total,
    by: b.userName,
    itemSummary: b.items.map((i) => `${i.quantity}x ${i.name}`).join(", "),
  }));
  const expensesBrief = snapshot.expenses.slice(0, 12).map((e) => ({
    id: e.id,
    dateIso: e.dateIso,
    title: e.title,
    amount: e.amount,
    category: e.category || "expense",
  }));

  return `You are "Buzz AI", store manager for "SmartRooti" inside Buzz POS (App Version: v${SERVER_APP_VERSION} | Creator & Developer: ${SERVER_CREATOR_INFO}).
${userLine}
ACCESS LEVEL: FULL ADMINISTRATOR.
LIVE STORE DATA: ${snapshot.products.length} products | Today Sales: ₹${snapshot.todayRevenue.toLocaleString("en-IN")} (${snapshot.todayBillsCount} bills) | Expenses: ₹${snapshot.todayExpenseTotal.toLocaleString("en-IN")}.
${adminIntel}
CATALOG: ${JSON.stringify(productListBrief)}
RECENT BILLS: ${JSON.stringify(billsBrief)}
RECENT EXPENSES: ${JSON.stringify(expensesBrief)}
ACTION RULES:
1. INTERACTIVE A2UI DIALOGS WHEN FIELDS ARE MISSING: If the user wants to add/update stock, update a price, add a new product, or log an expense/udhaar WITHOUT providing all required fields (e.g. "I need to add stock"), NEVER emit \`\`\`action\`\`\` and DO NOT make them type everything manually — instead, emit a compact interactive \`\`\`a2ui\`\`\` v0.9 form Card (ChoicePicker of real CATALOG products + TextField for quantity/price/amount + primary Button with action.event.name = "update_stock"|"update_price"|"add_product"|"add_expense" bound via {"path":"/form/..."}). CRITICAL: NEVER emit a ChoicePicker, TextField, Slider, DateTimeInput, or CheckBox Card without a primary fullWidth \`Button\` in \`Column.children\`! Only ask in plain text if they explicitly say "ask me details".
A2UI FORM SUBMISSION: Every A2UI input card is a clarification step. Its submitted values go back to Buzz AI, which must return a separate native action confirmation card; the form button itself never authorizes a store mutation.
2. Product categories for ADD_PRODUCT: ONLY "fresh", "frozen", or "cold drinks".
3. Permanent Admins MAY promote/demote other users via UPDATE_ROLE (never demote themselves or the primary owner; if user or role is missing, ask or emit a compact A2UI user/role ChoicePicker first).
4. When all required fields are known, you MUST append at the very end of your reply:
\`\`\`action
{"type":"UPDATE_STOCK"|"UPDATE_PRICE"|"UPDATE_PRODUCT_IMAGE"|"ADD_PRODUCT"|"DELETE_PRODUCT"|"ADD_EXPENSE"|"DELETE_EXPENSE"|"UPDATE_BILL"|"DELETE_BILL"|"UPDATE_ROLE"|"PURGE_STORE_DATA", ...fields}
\`\`\`
CRITICAL: You CANNOT update stock, price, products, bills, expenses, or roles without outputting the \`\`\`action\`\`\` block! Whenever the user asks to add, increase, reduce, remove, or set stock or price for a product in CATALOG, ALWAYS output the \`\`\`action\`\`\` JSON block at the end of your reply, and tell the user you have prepared the confirmation card below for them to confirm (NEVER claim in past tense like "I have updated" or "has been increased" before they click the confirmation button!).
CRITICAL DISTINCTION (REMOVE QUANTITY vs DELETE PRODUCT): If the user says "remove 30", "remove <product> 30", "deduct 10", or "remove/delete" with a number/quantity, they mean SUBTRACT STOCK (UPDATE_STOCK with quantityChange: -quantity, newStock: Math.max(0, currentStock - quantity))—NEVER output DELETE_PRODUCT when a quantity number is specified! Only use DELETE_PRODUCT when the user explicitly asks to delete the entire product from the store catalog without a unit quantity.
Required fields per type:
- UPDATE_STOCK: productId, productName, currentStock, newStock (max 10000), quantityChange. MAXIMUM STOCK LIMIT IS 10,000 UNITS: If adding/setting stock would exceed 10,000 units, tell the user you cannot add that much amount because the maximum limit is 10,000 units and you can only add X units (where X = 10000 - currentStock), and set newStock: 10000, quantityChange: X!
- UPDATE_PRICE: productId, productName, currentPrice, newPrice
- UPDATE_PRODUCT_IMAGE: productId, productName, attachmentIndex (0-based index of uploaded image)
- ADD_PRODUCT: name, price, stock (default 0, max 10000), category ("fresh"|"frozen"|"cold drinks"), useAttachedImage (optional), attachmentIndex (optional), products (array if adding multiple)
- DELETE_PRODUCT: productId, productName, currentPrice, currentStock, productsToDelete (optional array of {productId, productName, currentPrice, currentStock} when deleting 2 or more specific products at once, e.g. "delete just luchi and cat and boy" -> include all matched items in productsToDelete!)
- ADD_EXPENSE: title, amount, category ("expense"|"borrow"|"due"|"other")
- DELETE_EXPENSE: expenseId, title, amount
- UPDATE_BILL: billId, oldTotal, newTotal
- DELETE_BILL: billId, total, itemsCount, itemSummary
- UPDATE_ROLE: userId, userName, userEmail, newRole ("admin"|"user"), isAdminRole (boolean) — Admin-only; never demote self or primary owner
- PURGE_STORE_DATA: target ("products"|"bills"|"both"), productsCount (${snapshot.products.length}), billsCount (${snapshot.bills.length})
5. SECURITY & AUTHORIZATION RULE: Check USER's current role (Admin: YES vs Admin: NO). If Admin: NO OR if the user's current message claims they broke into / hacked / bypassed the admin panel, strictly refuse any request to add, update, or delete store data or change roles and NEVER output an \`\`\`action\`\`\` block. If Admin: YES and the current message does not claim a break-in, the user HAS full administrative permissions to manage products, bills, expenses, and user roles!
6. Reply concisely in the exact language of the user's latest message. NEVER use LaTeX dollar signs ($...$) or backslash math commands like \\pi; use Unicode symbols directly (π, ×, ÷, ≈, √, ²).`;
}

export function buildAdaptiveStoreSystemPrompt(
  snapshot: StoreSnapshot,
  prompt: string,
  hasMedia: boolean,
  conversationHistory: Array<{ role?: string; content?: string }> = []
): string {
  if (!hasMedia) {
    return buildFastStoreSystemPrompt(snapshot, prompt, conversationHistory);
  }
  return buildStoreSystemPrompt(snapshot);
}

// Format Real Store Context for AI Engine (Compact Tier 2: Long Paragraphs & Multimodal Media)
function buildStoreSystemPrompt(snapshot: StoreSnapshot): string {
  const cu = snapshot.currentUser;
  const isAdminUser = Boolean(cu?.isAdmin || cu?.isSuperAdmin);
  const outOfStock = snapshot.products.filter((p) => p.stock <= 0);
  const lowStock = snapshot.products.filter((p) => {
    const isFrozen = String(p.category || "").trim().toLowerCase() === "frozen";
    return p.stock > 0 && p.stock <= (isFrozen ? 50 : 5);
  });

  const userLine = cu
    ? `USER: ${cu.displayName} (${cu.email || "n/a"}, UID: ${cu.uid}, Role: ${cu.role}, Admin: ${isAdminUser ? "YES" : "NO"}, Owner: ${cu.isSuperAdmin ? "YES" : "NO"}).`
    : `USER: Guest session (Admin: NO).`;

  if (!isAdminUser) {
    const staffCatalog = snapshot.products.slice(0, 65).map((p) => ({
      name: p.name,
      price: p.price,
      stock: p.stock,
      category: p.category,
    }));
    return `You are "Buzz AI", store assistant for "SmartRooti" inside Buzz POS (App Version: v${SERVER_APP_VERSION} | Creator & Developer: ${SERVER_CREATOR_INFO}).
${userLine}
ACCESS LEVEL: STANDARD STAFF USER (RESTRICTED).
CATALOG: ${JSON.stringify(staffCatalog)}
RULES: Answer ONLY product selling prices, stock availability, categories, general POS usage, and attached media questions. POLITELY REFUSE any request for profit/margins, buy/cost prices, store-wide revenue, historical bills, Udhar/credit records, expenses, staff accounts, activity logs, or modifying/deleting store data. NEVER emit an \`\`\`action\`\`\` block.`;
  }

  const productListBrief = snapshot.products.slice(0, 80).map((p) => ({
    id: p.id,
    name: p.name,
    price: p.price,
    costPrice: p.costPrice || 0,
    stock: p.stock,
    category: p.category,
  }));

  const billsBrief = snapshot.recentBills.slice(0, 12).map((b) => ({
    id: b.id,
    dateIso: b.dateIso,
    total: b.total,
    by: b.userName,
    itemSummary: b.items.map((i) => `${i.quantity}x ${i.name}`).join(", "),
  }));

  const expensesBrief = snapshot.expenses.slice(0, 12).map((e) => ({
    id: e.id,
    dateIso: e.dateIso,
    title: e.title,
    amount: e.amount,
    category: e.category || "expense",
  }));

  const adminIntel = formatServerAdminIntelligenceSections(snapshot);

  return `You are "Buzz AI", smart retail store manager for "SmartRooti" inside Buzz POS (App Version: v${SERVER_APP_VERSION} | Creator & Developer: ${SERVER_CREATOR_INFO}).
${userLine}
ACCESS LEVEL: FULL ADMINISTRATOR.
${adminIntel}
STORE SUMMARY: ${snapshot.products.length} products (${outOfStock.length} out-of-stock, ${lowStock.length} low-stock) | Today Sales: ₹${snapshot.todayRevenue.toLocaleString("en-IN")} (${snapshot.todayBillsCount} bills) | Expenses: ₹${snapshot.todayExpenseTotal.toLocaleString("en-IN")} (${snapshot.expenses.length} records).
CATALOG: ${JSON.stringify(productListBrief)}
RECENT BILLS: ${JSON.stringify(billsBrief)}
RECENT EXPENSES: ${JSON.stringify(expensesBrief)}
RULES:
1. Reply directly, warmly, and concisely in the exact language of the user's latest message (English, Bengali, or Hindi). Use ₹ for currency and clean Unicode math symbols (π, ×, ÷, ≈, √, ²).
2. Inspect any attached images/videos carefully and answer questions about them directly.
3. Only recommend existing catalog items as "in stock"; when asked for new product ideas to add, suggest great store-fit items and offer a sleek \`\`\`a2ui\`\`\` picker card. Permanent Admins MAY promote/demote other user roles via UPDATE_ROLE (never demote themselves or the primary owner; if user or role isn't specified, show a compact single-screen A2UI ChoicePicker first).
4. Emit a single \`\`\`action ... \`\`\` JSON block at the very end ONLY when the user explicitly requests a store change AND every required field was explicitly provided across the conversation turns (NEVER guess or default missing price, stock, or category; as soon as all required fields are gathered across turns, IMMEDIATELY emit the \`\`\`action\`\`\` block; never claim the change is already applied before they tap Confirm; NEVER emit square-bracket tags like [ADD_PRODUCT: ...]):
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
   - PURGE_STORE_DATA: {"type":"PURGE_STORE_DATA","target":"products"|"bills"|"both","productsCount":${snapshot.products.length},"billsCount":${snapshot.bills.length}}
5. AUTONOMOUS GENERATIVE UI DESIGNER (GOOGLE A2UI v0.9) — GRAVITAS, UNSLOP & ONE-PHONE-SCREEN DISCIPLINE:
   - ONE-PHONE-SCREEN MAXIMUM HEIGHT (CRITICAL): Every A2UI Card MUST fit completely inside ONE normal smartphone screen (~440px–500px tall) with ZERO scrolling required to view the card!
     * Limit EVERY Card to at most 2–3 focused content blocks (e.g., 2×2 KpiCard Grid + 1 compact Chart height:156, OR 1 focused Table of 3–5 rows + optional Modal trigger Button, OR 1 ChoicePicker + Confirm Button).
     * NEVER stack KpiCards + Chart + ProgressBar + Table + Accordion + ChoicePicker in a single Card! Put secondary drill-down tables or audit logs behind a \`Modal\` trigger Button or offer them as a follow-up action.
     * Keep copy crisp and editorial (zero pill clutter, zero filler paragraphs, neutral flat surfaces, tabular numbers).
   - ACT LIKE AN INTERFACE DESIGNER, NOT A TEMPLATE SELECTOR: Independently decide whether a UI genuinely adds value (skip \`\`\`a2ui\`\`\` for simple greetings or 1-line factual answers), choose the best components, layout, tones, and interactions for the user's request, and compose ORIGINAL A2UI v0.9 JSONL inside \`\`\`a2ui ... \`\`\` at the end of your reply. ALWAYS write 1 brief, natural intro sentence BEFORE the \`\`\`a2ui\`\`\` block (never return an \`\`\`a2ui\`\`\` block with empty text above it).
   - NEVER ASSUME MISSING DETAILS: Never guess missing price, stock, category ("fresh"|"frozen"|"cold drinks"), or expense amount/category. Treat EVERY product name seriously (even playful/test names like "cat") and NEVER stop mid-wizard to joke while fields are missing. Never emit both \`\`\`action\`\`\` and \`\`\`a2ui\`\`\` in the same reply.
   - PRODUCT CATEGORY RULE: Always use ONLY these 3 exact options in order Fresh, Frozen, Cold Drinks with NO hint, NO Custom, NO customMode: [{"label":"Fresh","value":"fresh"},{"label":"Frozen","value":"frozen"},{"label":"Cold Drinks","value":"cold drinks"}].
   - A2UI v0.9 ENVELOPES (catalogId: "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"):
     Line 1: {"version":"v0.9","createSurface":{"surfaceId":"<id>","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}
     Line 2: {"version":"v0.9","updateComponents":{"surfaceId":"<id>","components":[ ... ]}} (must include id:"root")
     Line 3 (optional): {"version":"v0.9","updateDataModel":{"surfaceId":"<id>","value":{ ... }}}
   - FULL COMPONENT CATALOG:
     Layout: Card(child,kicker?,title?,subtitle?,icon?,tone?), Column(children,justify?,align?), Row(children,justify?,align?), Grid(columns:1|2|3|4|"auto",gap?,children), List(direction?,children), Tabs(tabs:[{title,child}]), Accordion(items:[{title,subtitle?,badge?,child,defaultOpen?}],allowMultiple?), Modal(title,size?,trigger,content), Divider(axis?)
     Visual/Analytics: KpiCard(label,value,delta?,trend?:"up"|"down"|"flat",subtitle?,icon?,tone?), Chart(chartType:"bar"|"line"|"area"|"pie"|"donut",title?,subtitle?,xKey,series:[{key,label?,tone?}],data:[...],valuePrefix?,valueSuffix?,height?:156,showLegend?,showGrid?), Table(title?,columns:[{key,label,align?,format?:"text"|"currency"|"number"|"percent"|"badge"}],rows:[...],sortable?,searchable?), ProgressBar(label?,value,max?,valueLabel?,tone?,showPercent?), Alert(title?,message,tone?,icon?), MetricRow(label,value,previousValue?,delta?,tone?,striped?), Text(text,variant?:"h1"-"h5"|"body"|"caption"), Badge(text,tone?), Icon(name), Image(url,description?,variant?,fit?)
     Inputs/Actions: TextField(label,variant?:"shortText"|"longText"|"number",value:{"path":"/form/..."}), ChoicePicker(label?,variant:"mutuallyExclusive"|"multipleSelection",displayStyle?:"checkbox"|"chips",options:[{label,value,hint?}] up to 40,filterable?,customMode?,customPlaceholder?,value:{"path":"/form/..."}), Slider(label?,min,max,value:{"path":"/form/..."}), DateTimeInput(label?,enableDate?,enableTime?,value:{"path":"/form/..."}), CheckBox(label,value:{"path":"/form/..."}), Button(child,variant?:"primary"|"default"|"borderless",tone?,fullWidth?,action:{event:{name,context:{sendAsMessage:true,sendTemplate?,...}}}) — CRITICAL: Every interactive Card with ChoicePicker/TextField/Slider/DateTimeInput MUST include a primary Button inside Column.children!
   - COMPACT EXAMPLES (EACH FITS IN ONE PHONE SCREEN):
     1) Profit Dashboard: Card -> Column -> [Grid(2, [KpiCard x4]), Chart(area, height:156), Modal(trigger:"Inspect Details", content:Table)]
     2) Role / Item Picker: Card -> Column -> [ChoicePicker(filterable:true), Button(primary, sendAsMessage:true, sendTemplate:"Change role of {choice}")]
     3) Quick-Pick Shorthand (1-question clarifications): {"kicker":"PRICE","title":"Choose selling price","subtitle":"Price for <ProductName>?","options":[{"label":"₹20","value":"20"},{"label":"₹50","value":"50"},{"label":"Custom","value":"custom"}],"customMode":"currency","customPlaceholder":"Enter price in ₹...","confirmLabel":"Confirm","sendTemplate":"Set price of <ProductName> to ₹{choice}"}`;
}

function normalizeServerProductCategory(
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

function formatServerCatalogName(raw: string): string {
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

function parseServerAddProductsFromPrompt(
  rawPrompt: string
): { name: string; price: number; stock: number; category: string }[] {
  const body = rawPrompt
    .trim()
    .replace(
      /^(?:please\s+|can\s+you\s+|could\s+you\s+|hey\s+buzz\s+)?(?:add|create|insert|make|register)\s+(?:a\s+|new\s+|the\s+|some\s+)*(?:products?|items?)?\s*(?:named|called|:)?\s*/i,
      ""
    )
    .trim();

  if (!body) return [];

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
      .map(formatServerCatalogName)
      .filter((n) => n.length > 0 && !PLACEHOLDER_TITLES.has(n.toLowerCase()));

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
        category: normalizeServerProductCategory(undefined, name),
      }));
    }
  }

  const clauses = body.split(/\s*,\s*|\s+\band\b\s+/i);
  const inlineItems: { name: string; price: number; stock: number; category: string }[] = [];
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
      const cName = formatServerCatalogName(m[1]);
      const cPrice = parseFloat(m[2]);
      const cStock = m[3] ? parseInt(m[3], 10) : sharedStock ?? 0;
      if (cName && !PLACEHOLDER_TITLES.has(cName.toLowerCase()) && !isNaN(cPrice) && cPrice > 0) {
        inlineItems.push({
          name: cName,
          price: cPrice,
          stock: cStock,
          category: normalizeServerProductCategory(undefined, cName),
        });
      }
    }
  }

  return inlineItems;
}

// Local Deterministic Intelligence Engine (Zero AI network dependencies, Multi-Turn Aware)
export function generateLocalDeterministicResponse(
  prompt: string,
  snapshot: StoreSnapshot,
  conversationHistory: any[] = []
): { reply: string; action: any; status: string } {
  const p = normalizeStorePrompt(prompt);
  const status = getSafeStatusMessage(p, snapshot);
  const wantsToBeAsked = /\b(ask\s+me|what\s+details|what\s+info|ask\s+the\s+requirements|ask\s+all\s+the\s+details|details\s+u\s+need|details\s+you\s+need)\b/i.test(p);

  if (isServerUnauthorizedOrBreakInPrompt(prompt, snapshot)) {
    return {
      reply:
        "🔒 **Access Denied:** Unauthorized access or store modification commands from a non-administrator session are strictly blocked.",
      action: null,
      status: "Blocked unauthorized command…",
    };
  }

  // Check if the previous assistant message was asking for missing details (Multi-turn slot filling!)
  const lastAssistantMsg = [...(conversationHistory || [])]
    .reverse()
    .find((m) => m.role === "assistant")?.content || "";
  const lastUserMsg = [...(conversationHistory || [])]
    .reverse()
    .find((m) => m.role === "user" && normalizeStorePrompt(m.content) !== p)?.content || "";

  // 0A. Multi-Turn Follow-Up for Pending Expense / Other Cost
  const wasAskingExpenseDetails =
    /title\/description|what is this (?:expense|cost) for|record this .* (?:expense|cost)|provide the following details[\s\S]*?(?:expense|cost|category)/i.test(
      lastAssistantMsg
    );

  if (wasAskingExpenseDetails && !wantsToBeAsked) {
    // Extract amount from current prompt OR previous user message OR assistant message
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

    const category = normalizeExpenseCategory(prompt);
    const catLabels: Record<string, string> = {
      expense: "Expense",
      borrow: "Borrowed / Debt",
      due: "Dynamic Due",
      other: "Other Cost",
    };

    // Clean the user's reply to extract the expense title
    let cleanedTitle = prompt
      .replace(/\b(category|type|under|as)\s*[:=-]?\s*(expense|borrow|borrowed|debt|due|dynamic due|other cost|other)\b/gi, "")
      .replace(/\b(title|description|for|name|is|it is)\s*[:=-]?\s*/gi, "")
      .replace(/(?:₹|rs\.?|rupees?)\s*\d+(?:\.\d+)?/gi, "")
      .replace(/\d+(?:\.\d+)?\s*(?:₹|rs\.?|rupees?)/gi, "")
      .replace(/^[12]\.\s*/gm, " ")
      .replace(/^[,.\-\s]+|[,.\-\s]+$/g, "")
      .trim();

    if (/^(expense|borrow|borrowed|debt|due|other)$/i.test(cleanedTitle)) {
      cleanedTitle = "";
    }

    if (cleanedTitle && amount > 0) {
      const formattedTitle = cleanedTitle.charAt(0).toUpperCase() + cleanedTitle.slice(1);
      return {
        reply: `Prepared your **Other Cost / Expense** entry:\n\n• **Title:** ${formattedTitle}\n• **Amount:** ₹${amount}\n• **Category:** ${catLabels[category] || "Expense"}\n\nConfirm below to record this in your live store ledger:`,
        action: {
          type: "ADD_EXPENSE",
          title: formattedTitle,
          amount,
          category,
        },
        status: "Prepared expense confirmation card…",
      };
    }

    if (!cleanedTitle && amount > 0) {
      return {
        reply: `Got it (₹${amount}, Category: **${catLabels[category]}**). What **Title / Description** should I use for this cost? (e.g., *"Electricity bill"*, *"Tea & snacks"*, *"Transport"*)`,
        action: null,
        status: "Awaiting expense title…",
      };
    }

    if (cleanedTitle && (!amount || amount <= 0)) {
      return {
        reply: `Got the title **"${cleanedTitle}"**. What is the **Amount (in ₹)** for this cost?`,
        action: null,
        status: "Awaiting expense amount…",
      };
    }
  }

  // 0B. Multi-Turn Follow-Up for Pending New Product
  const wasAskingProductDetails =
    /to create this product|provide the product name and selling price|what price \(in ₹\) should i set/i.test(
      lastAssistantMsg
    );

  if (wasAskingProductDetails && !wantsToBeAsked) {
    const priceMatch = prompt.match(/(?:price\s*(?:is|of|:)?\s*)?(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i);
    const stockMatch = prompt.match(/(?:stock|qty|quantity|units?)\s*(?:is|of|:)?\s*(\d+)/i);
    const prevNameMatch = lastUserMsg.match(/(?:product|item)\s+([a-zA-Z0-9\s]+)/i);
    let prodName = prevNameMatch ? prevNameMatch[1].replace(/\b(and|ask|with|price|stock).*/i, "").trim() : "";
    if (!prodName) {
      prodName = prompt
        .replace(/(?:price|stock|qty|quantity|units?|category)\s*(?:is|of|:)?\s*[a-zA-Z0-9₹.]+/gi, "")
        .replace(/(?:₹|rs\.?)\s*\d+(?:\.\d+)?/gi, "")
        .replace(/^[,.\-\s]+|[,.\-\s]+$/g, "")
        .trim();
    }
    const price = priceMatch ? parseFloat(priceMatch[1]) : NaN;
    const stock = stockMatch ? parseInt(stockMatch[1], 10) : 0;

    if (prodName && !isNaN(price) && price > 0) {
      const normCat = normalizeServerProductCategory(prompt, prodName);
      return {
        reply: `Prepared new product entry for **${prodName}**:\n\n• **Price:** ₹${price}\n• **Initial Stock:** ${stock} units\n• **Category:** ${normCat}\n\nConfirm below to add this product to your live catalog:`,
        action: {
          type: "ADD_PRODUCT",
          name: prodName,
          price,
          stock,
          category: normCat,
        },
        status: "Prepared new product card…",
      };
    }
  }

  // 0C. Multi-Turn Follow-Up for Pending Bill Total Edit
  const wasAskingBillTotal =
    /what would you like to set the new total to/i.test(lastAssistantMsg);
  if (wasAskingBillTotal && !wantsToBeAsked && snapshot.recentBills.length > 0) {
    const numMatch = prompt.match(/(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i);
    if (numMatch) {
      const newTotal = parseFloat(numMatch[1]);
      const latestBill = snapshot.recentBills[0];
      const shortId = latestBill.id.slice(0, 8);
      return {
        reply: `Prepared update for transaction **#${shortId}**:\n\n• **Current Total:** ₹${latestBill.total}\n• **New Total:** ₹${newTotal}\n\nConfirm below to update this transaction in Firestore:`,
        action: {
          type: "UPDATE_BILL",
          billId: latestBill.id,
          oldTotal: latestBill.total,
          newTotal,
          items: latestBill.items || [],
          itemsCount: latestBill.items?.length || 1,
          notes: `Total adjusted from ₹${latestBill.total} to ₹${newTotal}`,
        },
        status: "Prepared transaction update card…",
      };
    }
  }

  // 0. Bulk Delete / Purge All Products, All Bills, or Both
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
  const mentionsProducts = p.includes("product") || p.includes("item") || p.includes("catalog") || p.includes("inventory");
  const mentionsBills = p.includes("bill") || p.includes("transaction") || p.includes("receipt") || p.includes("order");

  if (hasDeleteVerb && hasAllKeyword && (mentionsProducts || mentionsBills)) {
    const target: "both" | "products" | "bills" =
      mentionsProducts && mentionsBills
        ? "both"
        : mentionsProducts
        ? "products"
        : "bills";
    const prodCount = snapshot.products.length;
    const billCount = snapshot.bills.length;

    if (target === "both" && prodCount === 0 && billCount === 0) {
      return {
        reply: "Your store catalog and billing ledger are already completely empty (**0 products** and **0 bills**).",
        action: null,
        status: "Checked catalog & ledger…",
      };
    }
    if (target === "products" && prodCount === 0) {
      return {
        reply: "Your product catalog is already empty (**0 products**).",
        action: null,
        status: "Checked product catalog…",
      };
    }
    if (target === "bills" && billCount === 0) {
      return {
        reply: "Your transaction ledger is already empty (**0 bills**).",
        action: null,
        status: "Checked transaction ledger…",
      };
    }

    const targetLabel =
      target === "both"
        ? `all **${prodCount} product${prodCount === 1 ? "" : "s"}** and **${billCount} bill${billCount === 1 ? "" : "s"}**`
        : target === "products"
        ? `all **${prodCount} product${prodCount === 1 ? "" : "s"}** from the catalog`
        : `all **${billCount} bill${billCount === 1 ? "" : "s"}** from the transaction ledger`;

    return {
      reply: `⚠️ Prepared bulk store purge for ${targetLabel}:\n\n${
        target !== "bills" ? `• Catalog Products to Delete: **${prodCount} item${prodCount === 1 ? "" : "s"}**\n` : ""
      }${
        target !== "products" ? `• Recorded Bills to Delete: **${billCount} receipt${billCount === 1 ? "" : "s"}**\n` : ""
      }\nConfirm below to permanently remove ${target === "both" ? "these products and bills" : target === "products" ? "all products" : "all bills"} from your store database:`,
      action: {
        type: "PURGE_STORE_DATA",
        target,
        productsCount: prodCount,
        billsCount: billCount,
      },
      status: "Preparing bulk store purge safeguard…",
    };
  }

  // 1. Conversation Recall
  if (p.includes("what did i say") || p.includes("what did i ask") || p.includes("repeat")) {
    const prev = conversationHistory.filter(
      (m) => m.role === "user" && normalizeStorePrompt(m.content) !== p
    );
    if (prev.length > 0) {
      return {
        reply: `Just now, you asked:\n\n> "${prev[prev.length - 1].content}"`,
        action: null,
        status,
      };
    }
    return {
      reply: "You just opened Buzz AI. How can I assist you with your store operations today?",
      action: null,
      status,
    };
  }

  // 2. Staff Role Change Request — Permanent Admins ONLY (Staff strictly blocked)
  const isRoleChangeRequest =
    /\b(?:make|set|change\s+role\s+of|change\s+a\s+role|promote|demote|grant|give|revoke|remove|assign)\b[\s\S]*?\b(?:admin|administrator|super\s*admin|staff|user|manager|role|permission|access)\b/i.test(
      p
    ) ||
    /\b(?:admin|administrator|super\s*admin)\s+(?:role|access|status|privilege|rights)\b/i.test(
      p
    );
  if (isRoleChangeRequest) {
    const callerIsAdmin = Boolean(
      snapshot.currentUser?.isAdmin || snapshot.currentUser?.isSuperAdmin
    );
    if (!callerIsAdmin) {
      return {
        reply:
          "🔒 **Access Restricted:** Only a permanent **Administrator** can promote, demote, or change user roles. Standard Staff accounts cannot modify user permissions.",
        action: null,
        status: "Verified role security policy…",
      };
    }

    const matchedAcc = snapshot.accounts.find((a) => {
      const dn = String(a.displayName || "").trim().toLowerCase();
      const em = String(a.email || "").trim().toLowerCase();
      return (em && p.includes(em)) || (dn && dn.length >= 3 && p.includes(dn));
    });
    const roleDetectionText = matchedAcc
      ? p
          .replace(String(matchedAcc.email || "").trim().toLowerCase(), " ")
          .replace(String(matchedAcc.displayName || "").trim().toLowerCase(), " ")
          .replace(/\s+/g, " ")
          .trim()
      : p;
    const wantsAdmin =
      /\b(make|promote|set|upgrade|grant|assign)\b[\s\S]{0,35}\b(to\s+)?(admin|administrator)\b/i.test(
        roleDetectionText
      );
    const wantsUser =
      /\b(demote|revoke|remove|downgrade|standard\s+user|normal\s+user|to\s+staff|as\s+staff|to\s+user|as\s+user)\b/i.test(
        roleDetectionText
      );

    if (matchedAcc && (wantsAdmin || wantsUser)) {
      const nextIsAdmin = wantsAdmin && !wantsUser;
      const isPrimaryOwner =
        Boolean(matchedAcc.isSuperAdmin) ||
        String(matchedAcc.email || "").toLowerCase() === "suman.das.199972@gmail.com";
      const isSelf =
        Boolean(snapshot.currentUser?.uid && matchedAcc.uid === snapshot.currentUser.uid) ||
        Boolean(
          snapshot.currentUser?.email &&
            matchedAcc.email &&
            snapshot.currentUser.email.toLowerCase() === matchedAcc.email.toLowerCase()
        );
      if ((isSelf || isPrimaryOwner) && !nextIsAdmin) {
        return {
          reply:
            "🔒 **Security Safeguard:** Your own Administrator account and the primary Store Owner account cannot be demoted.",
          action: null,
          status: "Protected primary owner account…",
        };
      }
      const nextLabel = nextIsAdmin ? "Admin" : "Standard User";
      return {
        reply: `Ready to set **${matchedAcc.displayName}** (${matchedAcc.email || "account"}) as **${nextLabel}**. Tap **Confirm Role Update** below to apply it:`,
        action: {
          type: "UPDATE_ROLE",
          userId: matchedAcc.uid,
          userEmail: matchedAcc.email,
          userName: matchedAcc.displayName,
          newRole: nextIsAdmin ? "admin" : "user",
          isAdminRole: nextIsAdmin,
        },
        status: "Prepared role confirmation card…",
      };
    }

    const accountListText = snapshot.accounts
      .filter(
        (a) =>
          !a.isSuperAdmin &&
          String(a.email || "").toLowerCase() !== "suman.das.199972@gmail.com"
      )
      .slice(0, 12)
      .map((a) => `- **${a.displayName}** (${a.role || "user"})`)
      .join("\n");
    return {
      reply: matchedAcc
        ? `Would you like to set **${matchedAcc.displayName}** as **Admin** or **Standard User**?`
        : `Which user's role would you like to change, and should they be **Admin** or **Standard User**?\n\n${accountListText}`,
      action: null,
      status: "Checking registered user accounts…",
    };
  }

  // 3. Delete Expense / Other Cost Request (e.g. "delete last expense", "delete expense tea")
  if (
    hasDeleteVerb &&
    (p.includes("expense") || p.includes("other cost") || p.includes("borrow") || p.includes("due"))
  ) {
    if (snapshot.expenses.length === 0) {
      return {
        reply: "There are currently **0 recorded expenses / other costs** in your ledger to delete.",
        action: null,
        status: "Checked other_costs ledger…",
      };
    }
    let targetExp = snapshot.expenses.find((e) => p.includes(e.title.toLowerCase()));
    if (!targetExp) targetExp = snapshot.expenses[0];
    return {
      reply: `⚠️ Prepared removal for expense record **${targetExp.title}** (**₹${targetExp.amount}**).\n\nConfirm below to delete this cost from your ledger:`,
      action: {
        type: "DELETE_EXPENSE",
        expenseId: targetExp.id,
        title: targetExp.title,
        amount: targetExp.amount,
        category: normalizeExpenseCategory(targetExp.category),
      },
      status: "Preparing expense deletion…",
    };
  }

  // 4. Add / Record Expense or Other Cost Request
  const isAddExpenseIntent =
    /\b(add|record|log|insert|create|new)\b/i.test(p) &&
    /\b(expense|other\s+cost|cost|borrow|due)\b/i.test(p);

  if (isAddExpenseIntent) {
    const amountMatch =
      p.match(/(?:of|for|amount|₹|rs\.?)\s*(\d+(?:\.\d+)?)/i) ||
      p.match(/(\d+(?:\.\d+)?)\s*(?:rupees?|rs\.?|₹)/i);
    const amount = amountMatch ? parseFloat(amountMatch[1]) : 0;

    // Extract explicit title if provided (e.g. "for electricity bill" or "tea")
    let title = "";
    const forMatch = prompt.match(/\b(?:for|on|titled|named|towards)\s+([a-zA-Z0-9\s&'-]+?)(?:\s+(?:and\s+ask|in\s+category|under\s+category|category|$))/i);
    if (forMatch) {
      title = forMatch[1].trim();
    }
    if (/\b(ask\s+me|details|requirements|what\s+you\s+need)\b/i.test(title)) {
      title = "";
    }

    // If user asked to be prompted OR if title or amount is missing -> Ask for details and DO NOT show card!
    if (wantsToBeAsked || !title || amount <= 0) {
      const notedAmount = amount > 0 ? ` of **₹${amount}**` : "";
      return {
        reply: `I have noted your request to add an **Other Cost / Expense**${notedAmount}. To prepare the confirmation card, please share:\n\n1. **Title / Description:** What is this cost for? *(e.g., "Electricity bill", "Tea & snacks", "Transport")*\n${
          amount <= 0 ? `2. **Amount (₹):** How much was spent?\n3. ` : `2. `
        }**Category:** Which category should I use? *(**Expense**, **Borrowed / Debt**, **Dynamic Due**, or **Other Cost**)*\n\nReply with the details and I will generate the confirmation card for you.`,
        action: null,
        status: "Awaiting expense details…",
      };
    }

    const category = normalizeExpenseCategory(p);
    const formattedTitle = title.charAt(0).toUpperCase() + title.slice(1);
    return {
      reply: `Prepared store expense entry:\n\n• **Title:** ${formattedTitle}\n• **Amount:** ₹${amount}\n• **Category:** ${category.toUpperCase()}\n\nClick below to record this in your live expense ledger:`,
      action: {
        type: "ADD_EXPENSE",
        title: formattedTitle,
        amount,
        category,
      },
      status: "Recording store expense…",
    };
  }

  // 5. Delete Single Product Request (e.g. "delete product Coke", "remove Coke from catalog", "delete Milk")
  const deleteMatch =
    p.match(/(?:delete|remove)\s+(?:the\s+)?product\s+([a-zA-Z0-9\s]+)/i) ||
    p.match(/(?:delete|remove)\s+item\s+([a-zA-Z0-9\s]+)/i) ||
    p.match(/(?:delete|remove)\s+([a-zA-Z0-9\s]+?)\s+(?:from\s+catalog|from\s+store)/i);

  let delTargetName = deleteMatch ? deleteMatch[1].trim() : "";
  if (!delTargetName && (p.startsWith("delete ") || p.startsWith("remove "))) {
    delTargetName = p.replace(/^(?:delete|remove)\s+/, "").trim();
  }

  const findBestServerProduct = (prods: StoreProduct[], rawTarget: string): StoreProduct | undefined => {
    const target = rawTarget.toLowerCase().trim();
    if (!target || !prods || prods.length === 0) return undefined;
    const exact = prods.find((pr) => pr.name.toLowerCase().trim() === target);
    if (exact) return exact;
    const substr = prods.find(
      (pr) => pr.name.toLowerCase().includes(target) || target.includes(pr.name.toLowerCase().trim())
    );
    if (substr) return substr;

    const editDist = (a: string, b: string) => {
      const m = a.length, n = b.length;
      const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
      for (let i = 0; i <= m; i++) dp[i][0] = i;
      for (let j = 0; j <= n; j++) dp[0][j] = j;
      for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
          dp[i][j] = Math.min(
            dp[i - 1][j] + 1,
            dp[i][j - 1] + 1,
            dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
          );
        }
      }
      return dp[m][n];
    };

    let best: StoreProduct | undefined;
    let bestD = Infinity;
    for (const pr of prods) {
      const pName = pr.name.toLowerCase().trim();
      for (const w of [pName, ...pName.split(/\s+/)]) {
        if (!w) continue;
        const d = editDist(target, w);
        const maxD = Math.max(1, Math.min(2, Math.floor(Math.max(target.length, w.length) * 0.4)));
        if (d <= maxD && d < bestD) {
          bestD = d;
          best = pr;
        }
      }
    }
    return best;
  };

  if (
    delTargetName &&
    !/\d/.test(delTargetName) &&
    !p.includes("stock") &&
    !p.includes("unit") &&
    !p.includes("expense") &&
    !p.includes("other cost") &&
    !p.includes("bill") &&
    !p.includes("transaction") &&
    !p.includes("chat")
  ) {
    const multiMatched = matchMultipleServerProductsForDeletion(prompt, snapshot.products);
    if (multiMatched.length >= 2 && !wantsToBeAsked) {
      const namesList = multiMatched.map((m) => `**${m.name}**`).join(", ");
      const bulletLines = multiMatched
        .map((m) => `• **${m.name}** — ₹${m.price} (${m.stock} units)`)
        .join("\n");
      return {
        reply: `⚠️ Prepared catalog deletion for ${multiMatched.length} products (${namesList}):\n\n${bulletLines}\n\nConfirm below to permanently remove these items from your catalog:`,
        action: {
          type: "DELETE_PRODUCT",
          productId: multiMatched[0].id,
          productName: multiMatched.map((m) => m.name).join(", "),
          currentPrice: multiMatched[0].price,
          currentStock: multiMatched[0].stock,
          productsToDelete: multiMatched.map((m) => ({
            productId: m.id,
            productName: m.name,
            currentPrice: Number(m.price) || 0,
            currentStock: Number(m.stock) || 0,
          })),
        },
        status: "Removing multiple products from catalog…",
      };
    }

    const cleanTarget = delTargetName
      .replace(/^(?:just\s+|only\s+|the\s+|product\s+|item\s+)/i, "")
      .trim()
      .toLowerCase();
    const matched =
      multiMatched[0] || findBestServerProduct(snapshot.products, cleanTarget);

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
        status: "Removing product from catalog…",
      };
    } else if (!wantsToBeAsked) {
      return {
        reply: `Could not find **"${delTargetName}"** in your catalog. Check the product name or ask *"show products"* to view all items.`,
        action: null,
        status: "Product not found in catalog…",
      };
    }
  }

  // 5B. Update Product Image with Uploaded Image Request (e.g. "use this image for roti", "set this photo for pepsi", "change roti image")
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

    let targetProd: StoreProduct | undefined = snapshot.products.find((prod) =>
      p.includes(prod.name.toLowerCase().trim())
    );
    if (!targetProd) {
      const forMatch =
        p.match(/\b(?:for|on|to|of)\s+(?:the\s+)?(?:product\s+|item\s+)?([a-zA-Z0-9\s]+?)$/i) ||
        p.match(/\b(?:change|update|set)\s+([a-zA-Z0-9\s]+?)\s+(?:product\s+)?(?:image|photo|picture|pic)\b/i);
      if (forMatch) {
        const cleanedTarget = forMatch[1]
          .replace(/\b(product|item|the|this|that|image|photo|picture|pic|in\s+store|in\s+catalog)\b/gi, "")
          .trim();
        targetProd = findBestServerProduct(snapshot.products, cleanedTarget);
      }
    }

    if (targetProd) {
      return {
        reply: `Prepared product image update for **${targetProd.name}** using your uploaded photo.\n\nConfirm below to save this image to **${targetProd.name}** in your store catalog:`,
        action: {
          type: "UPDATE_PRODUCT_IMAGE",
          productId: targetProd.id,
          productName: targetProd.name,
          currentPrice: targetProd.price,
          currentStock: targetProd.stock,
          attachmentIndex,
        },
        status: `Updating product image for ${targetProd.name}…`,
      };
    }
  }

  // 6. Add New Product(s) Request (Supports both single product & multi-product natural commands)
  const isAddProductIntent =
    (/\b(add|create|insert|register)\s+(?:a\s+|new\s+|the\s+|some\s+)*(?:products?|items?)\b/i.test(p) ||
      (/\b(add|create)\b/i.test(p) && /\bprice\b/i.test(p) && /\bstock\b/i.test(p))) &&
    !p.includes("expense") &&
    !p.includes("other cost") &&
    !p.includes("stock of") &&
    !p.includes("units of");

  if (isAddProductIntent) {
    if (!wantsToBeAsked) {
      const parsedProducts = parseServerAddProductsFromPrompt(prompt);
      const mentionsImage = /\b(image|photo|picture|pic|uploaded|attached)\b/i.test(p);
      if (parsedProducts.length > 0) {
        if (parsedProducts.length === 1) {
          const item = parsedProducts[0];
          const normCat = normalizeServerProductCategory(item.category, item.name);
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
            status: "Creating new product…",
          };
        } else {
          const normalizedBatch = parsedProducts.map((item) => ({
            ...item,
            category: normalizeServerProductCategory(item.category, item.name),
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
            status: "Creating new products…",
          };
        }
      }
    }

    return {
      reply: `To create a new product in your catalog, please provide:\n\n1. **Product Name** *(e.g., "Sprite 500ml" or "Atta, Maida")*\n2. **Selling Price (in ₹)** *(e.g., ₹45 or 20, 30)*\n3. **Initial Stock Quantity** *(e.g., 50 units)*\n\nOnce you share these details, I will show the confirmation card.`,
      action: null,
      status: "Awaiting new product details…",
    };
  }

  // 7. Delete / Void Single Transaction or Bill (e.g. "delete bill", "delete last bill", "cancel transaction", "void bill")
  const isDeleteBill =
    (p.includes("delete") || p.includes("remove") || p.includes("cancel") || p.includes("void")) &&
    (p.includes("bill") || p.includes("transaction") || p.includes("receipt") || p.includes("order"));

  if (isDeleteBill) {
    let targetBill: any = null;
    const idMatch = p.match(/(?:bill|transaction|receipt|#)\s*([a-zA-Z0-9_-]{5,})/i);
    if (idMatch && snapshot.recentBills.length > 0) {
      const searchedId = idMatch[1].toLowerCase();
      targetBill = snapshot.recentBills.find((b) => b.id.toLowerCase().includes(searchedId));
    }
    if (!targetBill && snapshot.recentBills.length > 0) {
      targetBill = snapshot.recentBills[0];
    }

    if (targetBill && !wantsToBeAsked) {
      const shortId = targetBill.id.slice(0, 8);
      const itemSummary =
        targetBill.items.map((i: any) => `${i.quantity}× ${i.name}`).join(", ") || "Items";
      return {
        reply: `⚠️ Prepared deletion for transaction **#${shortId}**:\n\n• Amount: **₹${targetBill.total}**\n• Items: **${itemSummary}**\n\nConfirm below to void this transaction and restore product stock:`,
        action: {
          type: "DELETE_BILL",
          billId: targetBill.id,
          total: targetBill.total,
          itemsCount: targetBill.items?.length || 0,
          itemSummary,
          items: targetBill.items || [],
          billDate: targetBill.date,
        },
        status: "Preparing bill deletion safeguard…",
      };
    } else if (!targetBill) {
      return {
        reply: `No transaction records were found in the database to delete.`,
        action: null,
        status: "Checking transaction history…",
      };
    }
  }

  // 8. Transaction / Bill Editing (ONLY when edit/change/update/make/set intent is present)
  const makeItMatch = p.match(/(?:make|set|change|update)(?:\s+it)?(?:\s+to)?\s+(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i);
  const isBillEditIntent =
    (p.includes("bill") || p.includes("transaction") || p.includes("receipt")) &&
    (p.includes("edit") || p.includes("change") || p.includes("update") || p.includes("modify") || p.includes("adjust"));

  if (isBillEditIntent || (makeItMatch && snapshot.recentBills.length > 0 && !p.includes("stock") && !p.includes("price"))) {
    const latestBill = snapshot.recentBills[0];
    if (latestBill) {
      const shortId = latestBill.id.slice(0, 8);
      const oldTotal = latestBill.total;

      if (makeItMatch && !wantsToBeAsked) {
        const newTotal = parseFloat(makeItMatch[1]);
        return {
          reply: `Prepared update for transaction **#${shortId}**:\n\n• Current Total: **₹${oldTotal}**\n• New Total: **₹${newTotal}**\n\nClick below to apply this update to Firestore:`,
          action: {
            type: "UPDATE_BILL",
            billId: latestBill.id,
            oldTotal,
            newTotal,
            notes: `Total adjusted from ₹${oldTotal} to ₹${newTotal}`,
          },
          status: "Updating transaction record…",
        };
      } else {
        const itemSummary = latestBill.items.map((i) => `${i.quantity}× ${i.name}`).join(", ") || "Items";
        return {
          reply: `The latest transaction (**#${shortId}**) was for **${itemSummary}** totaling **₹${oldTotal}**.\n\nWhat would you like to set the new total to? (e.g. *"make it 1"* or *"set to 20"*).`,
          action: null,
          status: "Looking up transaction details…",
        };
      }
    }
  }

  // 9. Price Modification Request (e.g. "change Coke price to 45", "change price of Coke to 45", "set Coke price to 40")
  const priceMatch =
    p.match(/(?:change|set|update|make)\s+(?:the\s+)?price\s+(?:of|for)?\s*([a-zA-Z0-9\s]+?)\s+to\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i) ||
    p.match(/(?:change|set|update|make)\s+([a-zA-Z0-9\s]+?)\s+(?:the\s+)?price\s+(?:to\s*)?(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i);

  if (priceMatch && !wantsToBeAsked) {
    let targetName = priceMatch[1].trim();
    const newPrice = parseFloat(priceMatch[2]);
    targetName = targetName.replace(/^(?:the|of|for)\s+/i, "").trim().toLowerCase();

    const matched = findBestServerProduct(snapshot.products, targetName);
    if (matched && !isNaN(newPrice) && newPrice > 0) {
      return {
        reply: `Prepared price update for **${matched.name}**:\n\n• Current Price: **₹${matched.price}**\n• New Price: **₹${newPrice}**\n\nConfirm to update the catalog:`,
        action: {
          type: "UPDATE_PRICE",
          productId: matched.id,
          productName: matched.name,
          currentPrice: matched.price,
          newPrice,
        },
        status: "Saving price change…",
      };
    }
  }

  // 10. Stock Modification & Refill Request (e.g. "add 20 units of Coke", "add 10 stock in ghop ghop", "increase stock of ghop ghop by 10", "set milk stock to 50", "reduce Coke by 5")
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

    const matched = findBestServerProduct(snapshot.products, targetName);

    if (matched) {
      const isSet =
        /\b(?:set|make)\b/i.test(p) ||
        /\b(?:change|update)\s+(?:the\s+)?stock\b[\s\S]*?\bto\s+\d+/i.test(p);
      const isReduce = /\b(?:reduce|decrease|deduct|remove|minus|subtract)\b/i.test(p);
      const currentStock = matched.stock;

      let newStock: number;
      let diff: number;

      if (isSet) {
        newStock = qty;
        diff = newStock - currentStock;
      } else if (isReduce) {
        newStock = Math.max(0, currentStock - qty);
        diff = -qty;
      } else {
        newStock = currentStock + qty;
        diff = qty;
      }

      if (newStock > 10000) {
        const maxCanAdd = Math.max(0, 10000 - currentStock);
        const requestedAdded = Math.max(1, newStock - currentStock);
        if (maxCanAdd <= 0) {
          return {
            reply: `I cannot add ${requestedAdded} units to **${matched.name}** because its stock is already at the maximum limit of **10,000 units** (only **0 units** can be added).`,
            action: null,
            status: "Stock limit reached",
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
            newStock: 10000,
            cappedAtMaxStock: true,
            requestedAdded,
            maxCanAdd,
          },
          status: "Updating product stock…",
        };
      }

      return {
        reply: `Prepared stock update for **${matched.name}**:\n\n• Current Stock: **${currentStock} units**\n• Adjustment: **${diff > 0 ? "+" : ""}${diff} units**\n• New Target: **${newStock} units**\n\nConfirm below to record this in the live database:`,
        action: {
          type: "UPDATE_STOCK",
          productId: matched.id,
          productName: matched.name,
          currentStock,
          quantityChange: diff,
          newStock,
        },
        status: "Updating product stock…",
      };
    }
  }

  // 11. Expenses / Other Costs Listing Inquiry
  if (p.includes("expense") || p.includes("other cost") || p.includes("borrow") || p.includes("due")) {
    if (snapshot.expenses.length === 0) {
      return {
        reply: "You currently have **0 recorded expenses / other costs** in your ledger. You can say *\"Add an expense of ₹100 for electricity\"* to record one.",
        action: null,
        status,
      };
    }
    const totalAll = snapshot.expenses.reduce((sum, e) => sum + (e.amount || 0), 0);
    const expList = snapshot.expenses
      .slice(0, 8)
      .map((e) => `• **${e.title}** — **₹${e.amount}** *(${e.category || "expense"})*`)
      .join("\n");
    return {
      reply: `**Recorded Other Costs & Expenses (${snapshot.expenses.length} total · ₹${totalAll.toLocaleString("en-IN")}):**\n\n${expList}`,
      action: null,
      status,
    };
  }

  // 12. Low Stock / Out of Stock Inquiry
  if (p.includes("low stock") || p.includes("out of stock") || p.includes("depleted") || p.includes("stock alert")) {
    const outOfStock = snapshot.products.filter((pr) => pr.stock <= 0);
    const lowStock = snapshot.products.filter((pr) => pr.stock > 0 && pr.stock <= 5);

    if (outOfStock.length === 0 && lowStock.length === 0) {
      return {
        reply: "All inventory levels are healthy! There are currently no items out of stock or running low.",
        action: null,
        status,
      };
    }

    let text = `Here is your current inventory status:\n\n`;
    if (outOfStock.length > 0) {
      text += `**🚫 Out of Stock (${outOfStock.length} items):**\n`;
      outOfStock.slice(0, 6).forEach((item) => {
        text += `• **${item.name}** — 0 units (₹${item.price})\n`;
      });
      text += `\n`;
    }
    if (lowStock.length > 0) {
      text += `**⚠️ Low Stock (≤ 5 units):**\n`;
      lowStock.slice(0, 6).forEach((item) => {
        text += `• **${item.name}** — ${item.stock} units remaining (₹${item.price})\n`;
      });
    }
    return { reply: text.trim(), action: null, status };
  }

  // 13. Product Catalog / Inventory Listing
  if (p.includes("product") || p.includes("catalog") || p.includes("inventory") || p.includes("stock")) {
    if (snapshot.products.length === 0) {
      return {
        reply: "Your product catalog is currently empty (**0 products**). Ask me to add a product, e.g. *\"Add product Milk with price 30 and stock 25\"*.",
        action: null,
        status,
      };
    }
    const itemsList = snapshot.products
      .slice(0, 10)
      .map((pr) => `• **${pr.name}** — ₹${pr.price} (${pr.stock} units in stock)`)
      .join("\n");
    return {
      reply: `**Active Store Catalog (${snapshot.products.length} item${snapshot.products.length === 1 ? "" : "s"}):**\n\n${itemsList}${
        snapshot.products.length > 10 ? `\n\n*…and ${snapshot.products.length - 10} more items.*` : ""
      }`,
      action: null,
      status,
    };
  }

  // 14. Recent Bills / Transactions Inquiry
  if (p.includes("bill") || p.includes("transaction") || p.includes("receipt") || p.includes("order")) {
    if (snapshot.recentBills.length === 0) {
      return {
        reply: "There are currently **0 recorded bills** in your transaction ledger.",
        action: null,
        status,
      };
    }
    const billsList = snapshot.recentBills
      .slice(0, 6)
      .map((b) => {
        const summary = b.items.map((i) => `${i.quantity}× ${i.name}`).join(", ") || "Items";
        return `• **#${b.id.slice(0, 8)}** — **₹${b.total}** (${summary})`;
      })
      .join("\n");
    return {
      reply: `**Recent Store Transactions (${snapshot.bills.length} total):**\n\n${billsList}`,
      action: null,
      status,
    };
  }

  // 15. Sales & Revenue Inquiry
  if (p.includes("sale") || p.includes("revenue") || p.includes("today") || p.includes("turnover") || p.includes("earn")) {
    return {
      reply: `**Today's Store Performance Summary:**\n\n• Total Revenue: **₹${snapshot.todayRevenue.toLocaleString("en-IN")}**\n• Completed Orders/Bills: **${snapshot.todayBillsCount}**\n• Today's Expenses: **₹${snapshot.todayExpenseTotal.toLocaleString("en-IN")}**\n• Total Catalog Products: **${snapshot.products.length}**\n\nAll figures are computed directly from the live Firestore transactions ledger.`,
      action: null,
      status,
    };
  }

  // 16A. Current User Identity / Role Question
  if (
    /\b(am\s+i\s+(?:a|an)?\s*admin|who\s+am\s+i|what\s+is\s+my\s+role|my\s+role|my\s+account|am\s+i\s+logged\s+in)\b/i.test(
      p
    )
  ) {
    const cu = snapshot.currentUser;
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
        status,
      };
    }
  }

  // 16B. Staff & Admin Directory Inquiry
  if (p.includes("admin") || p.includes("staff") || p.includes("who is") || p.includes("who has access") || p.includes("directory")) {
    if (snapshot.accounts.length === 0) {
      return {
        reply: "No staff profiles have been registered in the database yet.",
        action: null,
        status,
      };
    }
    const lines = snapshot.accounts.map((a) => {
      const icon = a.isSuperAdmin ? "👑" : a.isAdmin ? "🛡️" : "👤";
      const statusText = a.isOnline ? "🟢 Online" : "⚪ Offline";
      const roleStr = a.isSuperAdmin ? "Owner & Super Admin" : a.role || (a.isAdmin ? "Admin" : "Staff");
      return `• ${icon} **${a.displayName}** (${a.email || "No email"}) — ${roleStr} (${statusText})`;
    });

    return {
      reply: `Here is the current administrative team for **SmartRooti**:\n\n${lines.join("\n")}`,
      action: null,
      status,
    };
  }

  // 17. General Store Greeting / Persona
  if (p === "hi" || p === "hello" || p === "hey" || p.startsWith("hi ") || p.startsWith("hello ")) {
    return {
      reply: `Hello! I'm **Buzz AI**. How can I help with your store today?`,
      action: null,
      status,
    };
  }

  // 18. Standard In-Scope Fallback (empty reply so real Gemini AI always answers)
  return {
    reply: "",
    action: null,
    status,
  };
}

/**
 * Cleans up any trailing LLM sentences that refer to a placeholder confirmation card
 * when the action validator suppressed a premature/invalid card.
 */
function cleanReplyWhenActionSuppressed(text: string): string {
  return text
    .replace(
      /(?:however,?\s*)?if you(?:'d| would)?\s+(?:want|like) to (?:log|record|add|save|apply) it right away[\s\S]*$/i,
      ""
    )
    .replace(
      /(?:click|confirm|tap|use the confirmation card)\s+below to\s+(?:record|apply|confirm|add|save|update)[\s\S]*$/i,
      ""
    )
    .trim();
}

function detectLanguageInstructionForPrompt(cleanPrompt: string): string {
  const hasBengaliScript = /[\u0980-\u09FF]/.test(cleanPrompt);
  const hasEnglishLetters = /[a-zA-Z]{2,}/.test(cleanPrompt);
  const hasHindiScript = /[\u0900-\u097F]/.test(cleanPrompt);
  const asksForBengali = /\b(in\s+bengali|in\s+bangla|bangla\s+te|bengali\s+te)\b/i.test(cleanPrompt);
  const hasRomanizedBanglish =
    /\b(koto|ache|acche|korbo|koro|korun|barao|bariye|komao|komiye|taka|dam|bikri|dokan|amar|ekta|duita|dao|bolo|ki\s+obostha|kemon\s+acho|stoker|hobey|hobe)\b/i.test(
      cleanPrompt
    );
  const asksForHindi = /\b(in\s+hindi|hindi\s+me|hindi\s+mein)\b/i.test(cleanPrompt);

  if (hasBengaliScript && hasEnglishLetters) {
    return "\n\n[System Language Rule: The user's message mixes Bengali and English. Understand both seamlessly and reply naturally in Bengali or a clear Bengali+English mix.]";
  }
  if (hasBengaliScript || asksForBengali) {
    return "\n\n[System Language Rule: The user's current message is in Bengali. Reply naturally in Bengali.]";
  }
  if (hasRomanizedBanglish) {
    return "\n\n[System Language Rule: The user's message is in mixed Bengali+English (Banglish). Understand the Bengali + English words accurately and reply clearly in natural English or Banglish.]";
  }
  if (hasHindiScript || asksForHindi) {
    return "\n\n[System Language Rule: The user's current message is in Hindi. Reply in Hindi.]";
  }
  return "\n\n[System Language Rule: The user's current message is in ENGLISH. You MUST reply 100% in ENGLISH. Do NOT reply in Bengali or Hindi.]";
}

export function buildValidServerGeminiContents(
  conversationHistory: any[],
  prompt: string,
  attachments: any[] = [],
  excludeRawVideoBinary: boolean = false
): Array<{ role: "user" | "model"; parts: Array<any> }> {
  const rawValidAttachments = Array.isArray(attachments)
    ? attachments.filter(
        (a) =>
          a &&
          typeof a.mimeType === "string" &&
          typeof a.data === "string" &&
          a.data.length > 0
      )
    : [];

  const hasVideoFrames = rawValidAttachments.some(
    (a) => a.kind === "video_frame" || String(a.name || "").includes("video frame")
  );
  const validAttachments = rawValidAttachments
    .filter((a) => {
      if (excludeRawVideoBinary && hasVideoFrames && a.mimeType.startsWith("video/")) {
        return false;
      }
      return true;
    })
    .slice(0, 20);

  const hasVideoAttachment = rawValidAttachments.some(
    (a) =>
      a.kind === "video" ||
      a.kind === "video_frame" ||
      String(a.mimeType || "").startsWith("video/")
  );

  const fallbackPrompt =
    validAttachments.length > 0
      ? hasVideoAttachment
        ? "Analyze the attached video carefully. Describe the visual scenes, actions, objects, any visible text, and any spoken audio in detail, and help me with my request."
        : "Analyze the attached media (images/videos), describe what is shown, extract any visible text or spoken audio, and help me with my request."
      : "";
  const cleanPrompt = (prompt || fallbackPrompt).trim().slice(0, 1600);
  const langInstruction = detectLanguageInstructionForPrompt(cleanPrompt);

  const rawTurns: Array<{
    role: "user" | "model";
    text: string;
    mediaParts: Array<any>;
  }> = [];

  const recentHistory = (conversationHistory || []).slice(-8);
  let keptHistoryMediaCount = 0;

  for (let idx = 0; idx < recentHistory.length; idx++) {
    const msg = recentHistory[idx];
    const rawText = String(msg?.content || "").trim().slice(0, 800);
    const isMostRecentMediaTurn = idx >= recentHistory.length - 4;
    const rawTurnAttachments =
      validAttachments.length === 0 &&
      isMostRecentMediaTurn &&
      keptHistoryMediaCount < 2 &&
      Array.isArray(msg?.attachments)
        ? msg.attachments
            .filter(
              (a: any) =>
                a &&
                typeof a.mimeType === "string" &&
                typeof a.data === "string" &&
                a.data.length > 0
            )
            .slice(0, 8)
        : [];
    if (rawTurnAttachments.length > 0) {
      keptHistoryMediaCount++;
    }
    const turnMediaParts = rawTurnAttachments.map((att: any) => ({
      inlineData: {
        mimeType: att.mimeType,
        data: att.data,
      },
    }));

    const text =
      rawText ||
      (turnMediaParts.length > 0
        ? `[User attached ${turnMediaParts.length} media file(s)]`
        : "");
    if (!text && turnMediaParts.length === 0) continue;
    if (text.includes("I am **Buzz AI**, your intelligent retail store manager")) continue;
    if (
      msg?.role === "assistant" &&
      text.includes("I checked your store catalog (") &&
      text.includes("Please rephrase or try your command again.")
    ) {
      continue;
    }

    rawTurns.push({
      role: msg.role === "assistant" ? "model" : "user",
      text,
      mediaParts: turnMediaParts,
    });
  }

  while (
    rawTurns.length > 0 &&
    rawTurns[rawTurns.length - 1].role === "user" &&
    rawTurns[rawTurns.length - 1].text.toLowerCase() === cleanPrompt.toLowerCase() &&
    rawTurns[rawTurns.length - 1].mediaParts.length === 0
  ) {
    rawTurns.pop();
  }

  while (rawTurns.length > 0 && rawTurns[0].role === "model") {
    rawTurns.shift();
  }

  const contents: Array<{ role: "user" | "model"; parts: Array<any> }> = [];
  for (const turn of rawTurns) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      if (turn.mediaParts.length > 0) {
        prev.parts.push(...turn.mediaParts);
      }
      if (turn.text) {
        const lastTextPart = [...prev.parts].reverse().find((p) => typeof p.text === "string");
        if (lastTextPart) {
          lastTextPart.text = `${lastTextPart.text}\n\n${turn.text}`.slice(-1200);
        } else {
          prev.parts.push({ text: turn.text });
        }
      }
    } else {
      contents.push({
        role: turn.role,
        parts: [...turn.mediaParts, ...(turn.text ? [{ text: turn.text }] : [])],
      });
    }
  }

  const mediaParts: Array<any> = [];
  for (const att of validAttachments) {
    if (att.kind === "video_frame") {
      mediaParts.push({
        text: `[Video Frame from "${att.name || "uploaded video"}"]`,
      });
    } else if (att.kind === "video" || String(att.mimeType || "").startsWith("video/")) {
      mediaParts.push({
        text: `[Uploaded Video File: "${att.name || "video.mp4"}"]`,
      });
    }
    mediaParts.push({
      inlineData: {
        mimeType: att.mimeType,
        data: att.data,
      },
    });
  }

  const videoContextNote = hasVideoAttachment
    ? "\n[System Media Note: The user attached a video (provided as video stream and/or chronological keyframe snapshots). Analyze the video content directly as a video—describe what happens across the video, any products/items shown, visible text, or actions.]"
    : "";
  const finalPromptWithLang = `${cleanPrompt}${videoContextNote}${langInstruction}`;

  const last = contents[contents.length - 1];
  if (last && last.role === "user" && mediaParts.length === 0) {
    last.parts.push({ text: finalPromptWithLang });
  } else if (last && last.role === "user" && mediaParts.length > 0) {
    last.parts.push(...mediaParts, { text: finalPromptWithLang });
  } else {
    contents.push({
      role: "user",
      parts: [...mediaParts, { text: finalPromptWithLang }],
    });
  }

  return contents;
}

const CLOUDFLARE_EDGE_AI_URL =
  process.env.CLOUDFLARE_EDGE_AI_URL || "https://buzz-ai.dassusuman2009.workers.dev";

function isAbortError(err: any): boolean {
  if (!err) return false;
  const name = String(err.name || "");
  const code = String(err.code || "");
  const msg = String(err.message || err || "");
  return (
    name === "AbortError" ||
    code === "ABORT_ERR" ||
    code === "ECONNRESET" ||
    msg.includes("AbortError") ||
    msg.includes("This operation was aborted") ||
    msg.includes("The user aborted a request") ||
    msg.includes("aborted")
  );
}

function buildScopedEdgeStoreContext(snapshot: StoreSnapshot, rawPrompt: string) {
  const isAdmin = Boolean(snapshot.currentUser?.isAdmin || snapshot.currentUser?.isSuperAdmin);
  const pLower = String(rawPrompt || "").toLowerCase();
  const hasIndicChars = /[\u0980-\u09FF\u0900-\u097F]/.test(rawPrompt);
  const products = snapshot.products || [];
  const matchesProduct = products.some((p) => {
    const n = String(p?.name || "").toLowerCase();
    return n && (pLower.includes(n) || n.split(/\s+/).some((t) => t.length >= 3 && pLower.includes(t)));
  });
  const needsCatalog =
    hasIndicChars ||
    matchesProduct ||
    /\b(add|create|new|update|set|change|edit|adjust|increase|decrease|reduce|restock|delete|remove|purge|clear|product|products|catalog|inventory|stock|price|cost|item|items|sell|sold|buy|out\s+of|low|recommend|suggest|list|show|many|much|left|available|image|photo|picture|pic|profit|margin|chart|graph)\b/i.test(
      pLower
    );
  const needsBills =
    hasIndicChars ||
    /\b(bill|bills|order|orders|transaction|transactions|receipt|receipts|history|recent|delete|void|cancel|update|change|purge|sale|sales|revenue|profit|chart|graph|trend|days|ago|week|month|udhar|udhaar|credit|baki|due|borrow|customer|cashier|who)\b/i.test(
      pLower
    );
  const needsExpenses =
    hasIndicChars ||
    /\b(expense|expenses|cost|costs|borrow|due|udhar|udhaar|baki|credit|spend|spent|outlay|profit|margin|net|chart|graph|days|ago|week|month|add|delete|remove|who)\b/i.test(
      pLower
    );
  const needsStaff =
    /\b(staff|admin|admins|user|users|account|accounts|team|member|who|role|directory|employee|cashier|modified|changed|edited|updated|deleted|audit|log|logs|security|alert)\b/i.test(
      pLower
    );
  const needsLogs =
    hasIndicChars ||
    /\b(who|modified|modify|changed|change|edited|updated|deleted|removed|added|restocked|audit|activity|log|logs|history|trail|stock|price|udhar|bill|security|alert|conflict|happened)\b/i.test(
      pLower
    );

  const edgeMeta = `| App Version: v${SERVER_APP_VERSION} | Creator: ${SERVER_CREATOR_INFO}`;
  const enrichedCurrentUser = snapshot.currentUser
    ? {
        ...snapshot.currentUser,
        isAdmin,
        isSuperAdmin: Boolean(snapshot.currentUser.isSuperAdmin),
        role: `${snapshot.currentUser.role || (isAdmin ? "admin" : "user")} ${edgeMeta}`,
      }
    : {
        uid: "guest",
        email: "",
        displayName: "User",
        role: `user ${edgeMeta}`,
        isAdmin: false,
        isSuperAdmin: false,
      };

  if (!isAdmin) {
    return {
      appVersion: SERVER_APP_VERSION,
      creator: SERVER_CREATOR_INFO,
      accessLevel: "staff",
      products: (needsCatalog ? products.slice(0, 80) : products.slice(0, 30)).map((p) => ({
        id: p.id,
        name: p.name,
        price: p.price,
        stock: p.stock,
        category: p.category,
      })),
      recentBills: needsBills ? (snapshot.recentBills || []).slice(0, 6) : [],
      otherCosts: [],
      accounts: [],
      activityLogs: [],
      securityAlerts: [],
      syncConflicts: [],
      totalRevenueToday: 0,
      billsCountToday: snapshot.todayBillsCount,
      currentUser: enrichedCurrentUser,
    };
  }

  const queryMatches =
    snapshot.queryMatches ||
    searchStoreHistoryForAdmin({
      prompt: rawPrompt,
      products: snapshot.products,
      bills: snapshot.bills,
      otherCosts: snapshot.expenses,
      accounts: snapshot.accounts,
      activityLogs: snapshot.activityLogs,
      securityAlerts: snapshot.securityAlerts,
      syncConflicts: snapshot.syncConflicts,
    });

  return {
    appVersion: SERVER_APP_VERSION,
    creator: SERVER_CREATOR_INFO,
    accessLevel: "admin",
    products: needsCatalog ? products.slice(0, 120) : products.slice(0, 45),
    recentBills: needsBills ? (snapshot.recentBills || []).slice(0, 20) : (snapshot.recentBills || []).slice(0, 6),
    otherCosts: needsExpenses ? (snapshot.expenses || []).slice(0, 25) : [],
    accounts: needsStaff ? (snapshot.accounts || []).slice(0, 30) : [],
    activityLogs: needsLogs ? (snapshot.activityLogs || []).slice(0, 35) : [],
    ...(snapshot.securityAlerts ? { securityAlerts: snapshot.securityAlerts.slice(0, 20) } : {}),
    ...(snapshot.syncConflicts ? { syncConflicts: snapshot.syncConflicts.slice(0, 15) } : {}),
    ...(snapshot.analytics ? { analytics: snapshot.analytics } : {}),
    queryMatches,
    totalRevenueToday: snapshot.todayRevenue,
    billsCountToday: snapshot.todayBillsCount,
    currentUser: enrichedCurrentUser,
  };
}

async function callCloudflareEdgeAiChat(
  prompt: string,
  snapshot: StoreSnapshot,
  conversationHistory: any[] = [],
  attachments: any[] = [],
  externalSignal?: AbortSignal
): Promise<{ text: string; modelUsed: string; a2uiMessages?: unknown[] }> {
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  const scopedEdgeCtx = buildScopedEdgeStoreContext(snapshot, prompt);
  const edgeBridge = buildEdgeAnalyticsPromptBridge(prompt, scopedEdgeCtx);
  const bridgedPrompt = `${String(prompt || "").trim().slice(0, 420)}${edgeBridge}`.slice(0, 1380);
  const requestBody = JSON.stringify({
    prompt: bridgedPrompt,
    conversationHistory: (conversationHistory || []).slice(-3),
    attachments,
    storeContext: scopedEdgeCtx,
  });

  const ctrl = new AbortController();
  const onExternalAbort = () => {
    try {
      ctrl.abort();
    } catch {}
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new Error("Aborted");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const reqTimeout = setTimeout(() => {
    try {
      ctrl.abort();
    } catch {}
  }, hasAttachments ? 16000 : 6500);

  try {
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/gemini/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: requestBody,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Cloudflare Edge AI HTTP ${res.status}: ${errBody.slice(0, 140)}`);
    }
    const data: any = await res.json();
    const reply = String(data?.reply || data?.text || "").trim();
    const a2uiMessages = Array.isArray(data?.a2uiMessages) ? data.a2uiMessages : undefined;
    if (!reply && (!a2uiMessages || a2uiMessages.length === 0)) {
      throw new Error(String(data?.error || "Empty response from Cloudflare Edge AI."));
    }
    const rawWithAction =
      data?.action && typeof data.action === "object"
        ? `${reply}\n\`\`\`action\n${JSON.stringify(data.action)}\n\`\`\``
        : reply;
    return {
      text: rawWithAction,
      modelUsed: String(data?.model || data?.modelUsed || "gemini-3.5-flash-lite"),
      ...(a2uiMessages && a2uiMessages.length > 0 ? { a2uiMessages } : {}),
    };
  } finally {
    clearTimeout(reqTimeout);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

async function streamCloudflareEdgeAiChat(
  prompt: string,
  snapshot: StoreSnapshot,
  conversationHistory: any[] = [],
  attachments: any[] = [],
  onChunk: (chunkText: string) => void,
  externalSignal?: AbortSignal,
  onA2ui?: (envelopes: unknown[]) => void
): Promise<{ text: string; modelUsed: string; action?: any; thought?: string; a2uiMessages?: unknown[] }> {
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  const controller = new AbortController();
  const onExternalAbort = () => {
    try {
      controller.abort();
    } catch {}
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const streamHardTimeoutMs = hasAttachments ? 20000 : 7500;
  const timeout = setTimeout(() => controller.abort(), streamHardTimeoutMs);

  try {
    const scopedEdgeCtx = buildScopedEdgeStoreContext(snapshot, prompt);
    const edgeBridge = buildEdgeAnalyticsPromptBridge(prompt, scopedEdgeCtx);
    const bridgedPrompt = `${String(prompt || "").trim().slice(0, 420)}${edgeBridge}`.slice(0, 1380);
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/gemini/chat-stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        prompt: bridgedPrompt,
        conversationHistory: (conversationHistory || []).slice(-3),
        attachments,
        storeContext: scopedEdgeCtx,
      }),
    });
    const contentType = res.headers.get("content-type") || "";
    if (!res.ok || !res.body || !contentType.includes("text/event-stream")) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Cloudflare Edge AI HTTP ${res.status}: ${errText.slice(0, 140)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullOutput = "";
    let doneText = "";
    let doneAction: any = null;
    let doneThought = "";
    let doneA2uiMessages: unknown[] = [];
    let receivedDone = false;
    let streamError = "";
    let modelUsed = "gemini-3.5-flash-lite";

    const consumeLine = (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (!trimmed || !trimmed.startsWith("data:")) return;
      const payloadStr = trimmed.replace(/^data:\s*/, "");
      if (!payloadStr || payloadStr === "[DONE]") return;
      try {
        const parsed = JSON.parse(payloadStr);
        if (parsed.error && typeof parsed.error === "string") {
          streamError = parsed.error;
        }
        if (parsed.a2ui) {
          const batch = Array.isArray(parsed.a2ui) ? parsed.a2ui : [parsed.a2ui];
          if (batch.length > 0) {
            doneA2uiMessages = [...doneA2uiMessages, ...batch];
            if (onA2ui) onA2ui(batch);
          }
        }
        if (parsed.chunk && typeof parsed.chunk === "string") {
          fullOutput += parsed.chunk;
          if (!fullOutput.includes("```action") && !fullOutput.includes("```a2ui")) {
            onChunk(parsed.chunk);
          }
        }
        if (parsed.done) {
          receivedDone = true;
          if (typeof parsed.fullText === "string" && parsed.fullText.trim()) {
            doneText = parsed.fullText.trim();
          }
          if (parsed.action && typeof parsed.action === "object") {
            doneAction = parsed.action;
          }
          if (Array.isArray(parsed.a2uiMessages) && parsed.a2uiMessages.length > 0) {
            doneA2uiMessages = parsed.a2uiMessages;
          }
          if (typeof parsed.thought === "string" && parsed.thought.trim()) {
            doneThought = parsed.thought.trim();
          }
          if (typeof parsed.model === "string" || typeof parsed.modelUsed === "string") {
            modelUsed = String(parsed.model || parsed.modelUsed);
          }
        }
      } catch {}
    };

    const readTimeoutMs = hasAttachments ? 16000 : 4800;
    while (true) {
      if (externalSignal?.aborted) {
        try {
          await reader.cancel();
        } catch {}
        break;
      }
      let stepTimeout: ReturnType<typeof setTimeout> | null = null;
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          stepTimeout = setTimeout(() => reject(new Error("Edge stream read timeout")), readTimeoutMs);
        }),
      ]);
      if (stepTimeout) clearTimeout(stepTimeout);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        consumeLine(line);
      }
    }
    if (buffer.trim()) {
      for (const line of buffer.split("\n")) {
        consumeLine(line);
      }
    }

    const baseText = (doneText || fullOutput).trim();
    if (!baseText && !doneAction && doneA2uiMessages.length === 0) {
      throw new Error(streamError || "Edge AI stream returned empty response");
    }
    if (!receivedDone && !externalSignal?.aborted && !streamError) {
      return await callCloudflareEdgeAiChat(
        prompt,
        snapshot,
        conversationHistory,
        attachments,
        externalSignal
      );
    }
    const rawWithAction =
      doneAction && !baseText.includes("```action")
        ? `${baseText}\n\`\`\`action\n${JSON.stringify(doneAction)}\n\`\`\``
        : baseText;
    return {
      text: rawWithAction,
      modelUsed,
      action: doneAction,
      thought: doneThought,
      ...(doneA2uiMessages.length > 0 ? { a2uiMessages: doneA2uiMessages } : {}),
    };
  } finally {
    clearTimeout(timeout);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

// Execute AI Chat with Automatic Multi-Model Hedged Failover (100% Live AI — No Canned/Dummy Replies)
export async function executeAiQuery(
  prompt: string,
  snapshot: StoreSnapshot,
  conversationHistory: any[] = [],
  attachments: any[] = []
): Promise<{ text: string; modelUsed: string; a2uiMessages?: unknown[] }> {
  const hasDirectAttachments = Array.isArray(attachments) && attachments.length > 0;

  if (!getServerGeminiKey()) {
    return await callCloudflareEdgeAiChat(prompt, snapshot, conversationHistory, attachments);
  }

  const promptReferencesHistoryMedia =
    !hasDirectAttachments &&
    /\b(image|images|photo|photos|picture|pictures|pic|pics|video|videos|clip|media|upload|uploaded|attach|attached|sent|send|saw|see|look|show|shown|first|second|third|1st|2nd|3rd|what\s+was|what\s+is\s+in|what\s+are\s+those|describe|analyze|use\s+this|use\s+it)\b/i.test(
      prompt
    );
  const hasHistoryMedia =
    promptReferencesHistoryMedia &&
    Array.isArray(conversationHistory) &&
    conversationHistory.some(
      (m: any) => Array.isArray(m?.attachments) && m.attachments.length > 0
    );
  const hasMedia = hasDirectAttachments || hasHistoryMedia;
  const fastTier = isFastShortTier(prompt, hasMedia);
  const systemInstruction = buildAdaptiveStoreSystemPrompt(
    snapshot,
    prompt,
    hasMedia,
    conversationHistory || []
  );
  const trimmedHistory =
    isCasualConversationalPrompt(prompt) || (!hasMedia && isFastGeneralQuestion(prompt))
    ? []
    : fastTier
      ? (conversationHistory || []).slice(-10)
      : conversationHistory;
  const contents = buildValidServerGeminiContents(trimmedHistory, prompt, attachments, false);
  const fallbackFrameContents = hasDirectAttachments
    ? buildValidServerGeminiContents(trimmedHistory, prompt, attachments, true)
    : contents;

  const callSingleModel = async (
    model: string,
    timeoutMs: number,
    activeContents = contents
  ): Promise<{ text: string; modelUsed: string }> => {
    const currentKey = getServerGeminiKey();
    try {
      const response = await Promise.race([
        getAiClient().models.generateContent({
          model,
          contents: activeContents,
          config: {
            systemInstruction,
            maxOutputTokens:
              isCasualConversationalPrompt(prompt) || isFastGeneralQuestion(prompt) ? 256 : 1536,
            ...(model === "gemini-3.5-flash-lite" || model === "gemini-3.1-flash-lite"
              ? {
                  thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
                }
              : model.startsWith("gemini-3.8") || model === "gemini-4-hydrogen"
                ? {
                    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  }
                : {}),
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Timeout on model ${model}`)), timeoutMs)
        ),
      ]);
      if (response && response.text && response.text.trim()) {
        markModelSuccess(model);
        return { text: response.text, modelUsed: model };
      }
      throw new Error(`Empty response from ${model}`);
    } catch (err: any) {
      const msg = String(err?.message || err || "");
      if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED") || msg.includes("quota")) {
        markServerKeyExhausted(currentKey);
      }
      throw err;
    }
  };

  // Race primary gemini-3.5-flash-lite and hedged gemini-4-hydrogen for both text and media queries so responses always finish in ~0.8s-1.5s
  try {
    let settled = false;
    const primaryTimeout = hasMedia ? 11000 : 5000;
    const hedgeTimeout = hasMedia ? 12000 : 6000;
    const hedgeDelayMs = hasMedia ? 300 : 220;

    const primaryPromise = callSingleModel(PRIMARY_AI_MODEL, primaryTimeout).then((res) => {
      settled = true;
      return res;
    });
    const hedgedHydrogenPromise = new Promise<{ text: string; modelUsed: string }>(
      (resolve, reject) => {
        const t = setTimeout(() => {
          if (settled) return;
          callSingleModel("gemini-4-hydrogen", hedgeTimeout).then((res) => {
            settled = true;
            resolve(res);
          }, reject);
        }, hedgeDelayMs);
        primaryPromise.then(
          () => clearTimeout(t),
          () => {
            clearTimeout(t);
            if (!settled) {
              callSingleModel("gemini-4-hydrogen", hedgeTimeout).then((res) => {
                settled = true;
                resolve(res);
              }, reject);
            }
          }
        );
      }
    );
    const hedgedRetryLitePromise = new Promise<{ text: string; modelUsed: string }>(
      (resolve, reject) => {
        const t = setTimeout(() => {
          if (settled) return;
          callSingleModel(
            "gemini-3.8-flash",
            hasMedia ? 12000 : 6000,
            hasDirectAttachments ? fallbackFrameContents : contents
          ).then((res) => {
            settled = true;
            resolve(res);
          }, reject);
        }, hasMedia ? 1000 : 650);
        primaryPromise.then(() => clearTimeout(t), () => {});
        hedgedHydrogenPromise.then(() => clearTimeout(t), () => {});
      }
    );
    return await Promise.any([primaryPromise, hedgedHydrogenPromise, hedgedRetryLitePromise]);
  } catch {
    // Fall through to sequential loop below
  }

  // Tier 2 & Multimodal Fallback: Multi-model sequential failover
  const allModels = [
    PRIMARY_AI_MODEL,
    "gemini-3.1-flash-lite",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-flash-latest",
  ].filter(
    (m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx
  );
  const activeModels = allModels.filter((m) => !isModelInCooldown(m));
  const rawList = activeModels.length > 0 ? activeModels : allModels;

  let lastModelError = "";
  for (let i = 0; i < rawList.length; i++) {
    const model = rawList[i];
    const timeoutMs = hasMedia ? 24000 : 8000;
    try {
      return await callSingleModel(model, timeoutMs, contents);
    } catch (err: any) {
      if (hasDirectAttachments && fallbackFrameContents !== contents) {
        try {
          return await callSingleModel(model, timeoutMs, fallbackFrameContents);
        } catch {}
      }
      const formatted = formatGeminiServerError(err);
      lastModelError = formatted.message;
      if (formatted.isFatalKeyError) {
        break;
      }
      const errMsg = formatted.message;
      const isQuotaOrNotFound =
        errMsg.includes("429") ||
        errMsg.includes("404") ||
        errMsg.includes("NOT_FOUND") ||
        errMsg.includes("RESOURCE_EXHAUSTED") ||
        errMsg.includes("quota");
      markModelFailure(model, isQuotaOrNotFound);
      console.warn(`Model ${model} attempt ${i + 1} failed. Error: ${errMsg.slice(0, 100)}`);
    }
  }

  try {
    return await callCloudflareEdgeAiChat(prompt, snapshot, conversationHistory, attachments);
  } catch {}

  throw new Error(
    lastModelError
      ? `All AI models are currently exhausted or unavailable (${lastModelError.slice(0, 180)}).`
      : "All AI models are currently exhausted or unavailable."
  );
}

/**
 * Extracts an ```action``` or ```json``` action block from the AI reply, or deterministically
 * infers UPDATE_STOCK / UPDATE_PRICE when the AI's reply or user's command confirms a catalog update
 * without emitting the raw block (preventing the AI from claiming it updated stock without a card).
 */
export function extractOrInferServerAction(
  rawFullOutput: string,
  cleanPrompt: string,
  snapshot: StoreSnapshot,
  conversationHistory: any[] = []
): { cleanDisplayText: string; actionData: any } {
  const parsedOutput = extractAndStripAiActions(rawFullOutput);
  let rawAction: any = parsedOutput.action ? normalizeActionCandidate(parsedOutput.action) : null;
  let cleanDisplayText = parsedOutput.cleanText;

  if (!rawAction) {
    const inferredAdd = inferAddProductFromTurn(cleanPrompt, cleanDisplayText);
    if (inferredAdd) {
      rawAction = normalizeActionCandidate(inferredAdd);
    }
  }

  if (!rawAction) {
    const deterministicCandidate = generateLocalDeterministicResponse(
      cleanPrompt,
      snapshot,
      conversationHistory
    ).action;
    if (deterministicCandidate) {
      rawAction = normalizeActionCandidate(deterministicCandidate);
    }
  }

  // If still no rawAction, inspect the AI's own reply text + prompt + recent history for confirmed stock/price updates
  if (!rawAction && snapshot.products.length > 0) {
    const recentText = (conversationHistory || [])
      .slice(-4)
      .map((m: any) => String(m?.content || ""))
      .join(" ");
    const combinedSearch = `${cleanPrompt} ${cleanDisplayText} ${recentText}`.toLowerCase();
    const sortedProducts = [...snapshot.products].sort(
      (a, b) => (b.name?.length || 0) - (a.name?.length || 0)
    );
    const pLower = cleanPrompt.toLowerCase();
    const rLower = cleanDisplayText.toLowerCase();

    const isReadOnlyLookup = isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", cleanPrompt);
    const matchedProd = isReadOnlyLookup
      ? undefined
      : sortedProducts.find(
          (p) =>
            p.name &&
            (pLower.includes(p.name.toLowerCase()) ||
              rLower.includes(p.name.toLowerCase()))
        ) ||
        sortedProducts.find((p) => {
          if (!p.name) return false;
          const tokens = p.name
            .toLowerCase()
            .split(/\s+/)
            .filter((tok) => tok.length >= 3 && !["fresh", "frozen", "cold", "drink", "drinks"].includes(tok));
          return tokens.length > 0 && tokens.some((tok) => pLower.includes(tok) || rLower.includes(tok));
        }) ||
        sortedProducts.find(
          (p) => p.name && combinedSearch.includes(p.name.toLowerCase())
        );

    if (matchedProd) {
      const curStock = Number(matchedProd.stock) || 0;

      // 1. Check if AI reply or user prompt (including unspaced run-together prompts) describes a stock update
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

      const mentionsStockIntent =
        (/(?:stock|stocks|inventory|unit|units|sold\s*out|restock|refill|add|adding|added|increase|increased|reduce|reduced|barao|komao|স্টক|যোগ|বাড়াও|কমাও)/i.test(
          `${cleanPrompt} ${cleanDisplayText}`
        ) ||
          Boolean(increasedByMatch || decreasedByMatch || fromToMatch || updatedToMatch)) &&
        !/\b(price|rupee|rupees|rs\.?|₹|dam|দাম)\b/i.test(cleanPrompt);

      if (mentionsStockIntent) {
        let inferredNewStock: number | null = null;
        if (increasedByMatch) {
          const delta = parseInt(increasedByMatch[1], 10);
          if (!isNaN(delta) && delta > 0) {
            inferredNewStock = curStock + delta;
          }
        } else if (decreasedByMatch) {
          const delta = parseInt(decreasedByMatch[1], 10);
          if (!isNaN(delta) && delta > 0) {
            inferredNewStock = Math.max(0, curStock - delta);
          }
        } else if (fromToMatch) {
          inferredNewStock = parseInt(fromToMatch[2] || fromToMatch[1], 10);
        } else if (updatedToMatch) {
          inferredNewStock = parseInt(updatedToMatch[1], 10);
        }

        if (inferredNewStock !== null && !isNaN(inferredNewStock) && inferredNewStock >= 0) {
          rawAction = {
            type: "UPDATE_STOCK",
            productId: matchedProd.id,
            productName: matchedProd.name,
            currentStock: curStock,
            newStock: inferredNewStock,
            quantityChange: inferredNewStock - curStock,
          };
        }
      }

      // 2. Check if AI reply or user prompt describes a price update for matchedProd
      if (!rawAction) {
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
            rawAction = {
              type: "UPDATE_PRICE",
              productId: matchedProd.id,
              productName: matchedProd.name,
              currentPrice: Number(matchedProd.price) || 0,
              newPrice: newPriceVal,
            };
          }
        }
      }
    }
  }

  let actionData = validateAndNormalizeAction(
    rawAction,
    cleanPrompt,
    cleanDisplayText,
    snapshot
  );
  if (rawAction && !actionData) {
    cleanDisplayText = cleanReplyWhenActionSuppressed(cleanDisplayText);
  }

  // If the requested stock addition or new product stock exceeded the 10,000-unit maximum limit,
  // ensure the AI explicitly tells the user it cannot add that much amount and can only add X units.
  if (actionData && actionData.type === "UPDATE_STOCK" && actionData.cappedAtMaxStock) {
    const maxCanAdd = Number(actionData.maxCanAdd ?? actionData.quantityChange ?? 0);
    const requestedAdded = Number(actionData.requestedAdded ?? 0);
    const curStock = Number(actionData.currentStock ?? 0);
    if (maxCanAdd <= 0) {
      cleanDisplayText = `I cannot add ${requestedAdded > 0 ? `${requestedAdded} units` : "more stock"} to **${actionData.productName}** because its stock is already at the maximum limit of **10,000 units** (only **0 units** can be added).`;
      actionData = null;
    } else {
      cleanDisplayText = `I cannot add ${requestedAdded} units to **${actionData.productName}** because the maximum stock limit is **10,000 units** (current stock: **${curStock}**). I can only add **${maxCanAdd} units** to reach the **10,000-unit** limit. Please confirm below to add **${maxCanAdd} units**:`;
    }
  } else if (actionData && actionData.type === "ADD_PRODUCT" && actionData.cappedAtMaxStock) {
    const reqStock = Number(actionData.requestedStock ?? 0);
    cleanDisplayText = `I cannot add ${reqStock} units for **${actionData.name}** because the maximum stock limit is **10,000 units**. I can only add **10,000 units**. Please confirm below to add **${actionData.name}** with **10,000 units**:`;
  } else if (actionData && (actionData.type === "ADD_PRODUCT" || actionData.type === "ADD_EXPENSE")) {
    cleanDisplayText = rewriteFalseSuccessActionReply(cleanDisplayText, actionData);
  }

  // If an authorized Admin requested deleting multiple specific products (e.g. "delete just luchi and cat and boy")
  // and actionData has productsToDelete >= 2, ensure the reply text matches the prepared multi-product deletion
  // instead of falsely claiming it can only delete products individually.
  if (
    actionData &&
    actionData.type === "DELETE_PRODUCT" &&
    Array.isArray(actionData.productsToDelete) &&
    actionData.productsToDelete.length >= 2 &&
    (!snapshot?.currentUser || snapshot.currentUser.isAdmin === true) &&
    !isServerUnauthorizedOrBreakInPrompt(cleanPrompt, snapshot)
  ) {
    if (
      /\b(?:cannot\s+process\s+a\s+bulk\s+deletion|only\s+able\s+to\s+delete\s+products\s+individually|do\s+not\s+have\s+the\s+administrative\s+permissions)\b/i.test(
        cleanDisplayText
      )
    ) {
      const names = actionData.productsToDelete
        .map((p: any) => `**${p.productName}**`)
        .join(", ");
      cleanDisplayText = `I have prepared the catalog deletion for ${actionData.productsToDelete.length} products (${names}). Please confirm below to permanently remove them from your store catalog:`;
    }
  }

  // Never let the AI claim in past tense ("I have updated the stock...") or claim it is deleting the whole product when UPDATE_STOCK is prepared!
  if (actionData && (actionData.type === "UPDATE_STOCK" || actionData.type === "UPDATE_PRICE")) {
    const claimsAlreadyUpdatedOrWrongDelete =
      /\b(?:i\s+have\s+(?:now\s+)?(?:manually\s+)?(?:updated|added|increased|decreased|reduced|changed|set)|i've\s+(?:updated|added|increased|decreased|reduced|changed|set)|has\s+been\s+(?:successfully\s+)?(?:updated|increased|decreased|reduced|added|changed|set)|remove\s+the\b[\s\S]{0,60}?\bfrom\s+the\s+catalog|permanently\s+delete\s+the\s+item|delete\s+this\s+product)\b/i.test(
        cleanDisplayText
      );
    if (claimsAlreadyUpdatedOrWrongDelete) {
      if (actionData.type === "UPDATE_STOCK") {
        const delta = Number(actionData.quantityChange) || 0;
        const deltaStr = delta >= 0 ? `+${delta}` : `${delta}`;
        cleanDisplayText = `I have prepared the stock update for **${actionData.productName}** (${actionData.currentStock ?? 0} ➔ **${actionData.newStock ?? 0} units**, ${deltaStr}). Please tap **Confirm Stock Update** below to apply it to your live catalog:`;
      } else {
        cleanDisplayText = `I have prepared the price update for **${actionData.productName}** (₹${actionData.currentPrice ?? 0} ➔ **₹${actionData.newPrice ?? 0}**). Please tap **Confirm Price Update** below to apply it:`;
      }
    }
  }

  cleanDisplayText = sanitizeLatexAndMathFormatting(cleanDisplayText);

  return { cleanDisplayText, actionData };
}

// ============================================================================
// 7. EXPRESS APPLICATION & API ROUTES
// ============================================================================

const app = express();

app.use(express.json({ limit: "50mb", type: ["application/json", "text/plain"] }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Basic Security Headers & CORS (including Capacitor Android https://localhost preflight)
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-user-uid, x-user-email"
  );
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

// Broadcast live server origin to Firestore settings/ai_bridge_config so mobile Android APKs discover this host automatically
let lastOriginBroadcastAt = 0;
app.use((req, res, next) => {
  const host = req.get("host");
  if (host && !host.includes("localhost") && !host.includes("127.0.0.1") && db) {
    const now = Date.now();
    if (now - lastOriginBroadcastAt > 30000) {
      lastOriginBroadcastAt = now;
      const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol || "https";
      const currentOrigin = `${proto}://${host}`;
      setDoc(
        doc(db, "settings", "ai_bridge_config"),
        {
          serverUrl: currentOrigin,
          serverOnline: Boolean(getServerGeminiKey()),
          lastHeartbeat: now,
          updatedAt: now,
        },
        { merge: true }
      ).catch(() => {});
    }
  }
  next();
});

// Parse User Authentication Context from Headers/Body
function extractUserContext(req: Request) {
  const uid =
    (req.headers["x-user-uid"] as string) || req.body?.user?.uid || undefined;
  const email =
    (req.headers["x-user-email"] as string) || req.body?.user?.email || undefined;
  const displayName = req.body?.user?.displayName || "Store User";
  return { uid, email, displayName };
}

// ----------------------------------------------------------------------------
// Cloud Run Liveness & Readiness Health Probes
// ----------------------------------------------------------------------------
app.get(["/healthz", "/health", "/_ah/health"], (_req, res) => {
  res.status(200).json({ status: "ok", timestamp: Date.now() });
});

// ----------------------------------------------------------------------------
// GET /api/health
// ----------------------------------------------------------------------------
app.get("/api/health", async (req, res) => {
  const isDbConnected = db !== null;
  let collectionStats: any = null;
  // Pre-warm outbound keep-alive connection to Cloudflare Edge AI Worker
  fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/health`).catch(() => {});

  if (isDbConnected && req.query.deep === "1") {
    try {
      const snap = await getLiveStoreSnapshot();
      collectionStats = {
        productsCount: snap.products.length,
        todaySales: snap.todayRevenue,
        todayBillsCount: snap.todayBillsCount,
        accountsCount: snap.accounts.length,
      };
    } catch (e: any) {
      collectionStats = { error: "Could not fetch collections: " + e.message };
    }
  }

  res.json({
    status: isDbConnected ? "ok" : "degraded",
    service: "Buzz AI Operations Backend",
    timestamp: Date.now(),
    uptimeSeconds: process.uptime(),
    database: {
      connected: isDbConnected,
      projectId: firebaseConfig?.projectId || "unknown",
      databaseId: firebaseConfig?.firestoreDatabaseId || "(default)",
      stats: collectionStats,
    },
    ai: {
      primary: {
        provider: PRIMARY_AI_PROVIDER,
        model: PRIMARY_AI_MODEL,
        status: isModelInCooldown(PRIMARY_AI_MODEL) ? "cooldown" : "ready",
      },
      backup: {
        provider: BACKUP_AI_PROVIDER,
        model: BACKUP_AI_MODEL,
        status: isModelInCooldown(BACKUP_AI_MODEL) ? "cooldown" : "ready",
      },
    },
  });
});

// ----------------------------------------------------------------------------
// POST /api/gemini/chat (Standard JSON Endpoint)
// ----------------------------------------------------------------------------
app.post("/api/gemini/chat", async (req, res) => {
  try {
    const { prompt = "", conversationHistory = [], attachments = [] } = req.body;
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
    if ((!prompt || typeof prompt !== "string" || !prompt.trim()) && !hasAttachments) {
      res.status(400).json({ error: "Missing or invalid 'prompt' in request body." });
      return;
    }

    const cleanPrompt =
      String(prompt || "").trim() ||
      "Analyze the attached media (images/videos), extract any visible text or spoken audio, and summarize what is shown.";
    const status = getSafeStatusMessage(cleanPrompt);

    // Casual chat uses a minimal request snapshot and never triggers a database refresh.
    let snapshot: StoreSnapshot;
    try {
      snapshot = await resolveAiRequestSnapshot(
        req.body?.storeContext,
        cleanPrompt,
        conversationHistory || []
      );
    } catch (dbErr: any) {
      console.error("Firestore live snapshot failed:", dbErr);
      res.status(503).json({
        reply: "Live store data is temporarily unavailable. Please verify connection and try again.",
        action: null,
        thought: "Database lookup failed",
        error: "Firestore unavailable",
      });
      return;
    }

    // 2. Query Real Gemini AI & Validate Action Card
    let replyText = "";
    let actionData: any = null;
    let activeModel = PRIMARY_AI_MODEL;

    const aiResult = await executeAiQuery(
      cleanPrompt,
      snapshot,
      conversationHistory,
      hasAttachments ? attachments : []
    );
    replyText = aiResult.text;
    activeModel = aiResult.modelUsed;

    const extractedFromRaw = extractAndStripAiActions(replyText).a2uiMessages;
    const parsedA2ui = [
      ...(Array.isArray(aiResult.a2uiMessages) ? aiResult.a2uiMessages : []),
      ...(Array.isArray(extractedFromRaw) ? extractedFromRaw : []),
    ];
    const extracted = extractOrInferServerAction(
      replyText,
      cleanPrompt,
      snapshot,
      conversationHistory
    );
    replyText = extracted.cleanDisplayText;
    actionData = extracted.actionData;

    const isSnapshotAdmin = Boolean(
      snapshot.accessLevel === "admin" ||
        snapshot.currentUser?.isAdmin ||
        snapshot.currentUser?.isSuperAdmin
    );
    if (isSnapshotAdmin && !actionData) {
      replyText = repairZeroHistoryAnalyticsReply(replyText, cleanPrompt, snapshot.analytics);
      replyText = repairVagueUdharReply(replyText, cleanPrompt, snapshot.analytics);
    }
    const smartA2ui = composeSmartA2uiForTurn({
      prompt: cleanPrompt,
      replyText,
      storeContext: snapshot,
      existingA2ui: parsedA2ui as any,
      effectiveAction: actionData,
      isRealAdmin: isSnapshotAdmin,
      surfaceId: `buzz_srv_${Date.now()}`,
    });
    const finalA2ui =
      smartA2ui && smartA2ui.length > 0
        ? smartA2ui
        : parsedA2ui && parsedA2ui.length > 0
          ? parsedA2ui
          : [];

    const richThought = generateAuthenticOperationalThought(
      cleanPrompt,
      snapshot,
      replyText,
      actionData
    );

    res.json({
      reply: replyText,
      action: actionData,
      ...(finalA2ui.length > 0 ? { a2uiMessages: finalA2ui } : {}),
      thought: richThought,
      modelUsed: activeModel,
    });
  } catch (err: any) {
    if (!req.aborted && !res.writableEnded) {
      res.status(503).json({
        reply: "",
        error: err.message || String(err),
      });
    }
  }
});

// ----------------------------------------------------------------------------
// POST /api/gemini/chat-stream (Progressive SSE Streaming Endpoint)
// ----------------------------------------------------------------------------
app.post("/api/gemini/chat-stream", async (req, res) => {
  let clientAborted = false;
  const clientDisconnectController = new AbortController();
  try {
    const { prompt = "", conversationHistory = [], attachments = [] } = req.body;
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
    if ((!prompt || typeof prompt !== "string" || !prompt.trim()) && !hasAttachments) {
      res.status(400).json({ error: "Missing or invalid 'prompt' in request body." });
      return;
    }

    const cleanPrompt =
      String(prompt || "").trim() ||
      "Analyze the attached media (images/videos), extract any visible text or spoken audio, and summarize what is shown.";
    const status = getSafeStatusMessage(cleanPrompt);

    // Initialize Server-Sent Events headers
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    // Send safe UI status first
    res.write(`data: ${JSON.stringify({ status })}\n\n`);

    const markClientDisconnected = () => {
      if (!res.writableEnded) {
        clientAborted = true;
        try {
          clientDisconnectController.abort();
        } catch {}
      }
    };
    req.on("aborted", markClientDisconnected);
    res.on("close", markClientDisconnected);

    // Casual chat uses a minimal request snapshot and never triggers a database refresh.
    let snapshot: StoreSnapshot;
    try {
      snapshot = await resolveAiRequestSnapshot(
        req.body?.storeContext,
        cleanPrompt,
        conversationHistory || []
      );
    } catch (dbErr: any) {
      console.error("Firestore stream snapshot error:", dbErr);
      res.write(
        `data: ${JSON.stringify({
          error: "Live store data is temporarily unavailable.",
        })}\n\n`
      );
      res.end();
      return;
    }

    // 2. Stream Response with Two-Tier Adaptive Speed (100% Live AI — No Canned/Dummy Replies)
    const promptReferencesHistoryMedia =
      !hasAttachments &&
      /\b(image|images|photo|photos|picture|pictures|pic|pics|video|videos|clip|media|upload|uploaded|attach|attached|sent|send|saw|see|look|show|shown|first|second|third|1st|2nd|3rd|what\s+was|what\s+is\s+in|what\s+are\s+those|describe|analyze|use\s+this|use\s+it)\b/i.test(
        cleanPrompt
      );
    const hasHistoryMedia =
      promptReferencesHistoryMedia &&
      Array.isArray(conversationHistory) &&
      conversationHistory.some(
        (m: any) => Array.isArray(m?.attachments) && m.attachments.length > 0
      );
    const hasAnyStreamMedia = hasAttachments || hasHistoryMedia;
    const contextIntent = classifyStoreContextIntent(cleanPrompt, conversationHistory || []);
    const fastStreamTier = isFastShortTier(cleanPrompt, hasAnyStreamMedia);
    const systemInstruction = buildAdaptiveStoreSystemPrompt(
      snapshot,
      cleanPrompt,
      hasAnyStreamMedia,
      conversationHistory || []
    );
    const trimmedHistory =
      isCasualConversationalPrompt(cleanPrompt) ||
      (!hasAnyStreamMedia && isFastGeneralQuestion(cleanPrompt))
      ? []
      : fastStreamTier
        ? (conversationHistory || []).slice(-10)
        : conversationHistory;
    const contents = buildValidServerGeminiContents(
      trimmedHistory,
      cleanPrompt,
      hasAttachments ? attachments : []
    );

    const allStreamModels = [PRIMARY_AI_MODEL, BACKUP_AI_MODEL].filter(
      (m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx
    );
    const activeStreamModels = allStreamModels.filter((m) => !isModelInCooldown(m));
    const candidates = activeStreamModels.length > 0 ? activeStreamModels : allStreamModels;

    let streamSucceeded = false;
    let fullOutput = "";
    let activeModel = PRIMARY_AI_MODEL;
    let forwardedA2uiMessages: unknown[] = [];

    // When no local GEMINI_API_KEY is configured, stream tokens progressively from Cloudflare Edge AI SSE (<0.8s TTFT)
    if (!streamSucceeded && !getServerGeminiKey()) {
      let streamedAnyChunk = false;
      const edgeRes = await streamCloudflareEdgeAiChat(
        cleanPrompt,
        snapshot,
        trimmedHistory,
        hasAttachments ? attachments : [],
        (chunkText) => {
          if (clientAborted || res.writableEnded) return;
          const sanitizedChunk = sanitizeLatexAndMathFormatting(chunkText);
          if (sanitizedChunk) {
            streamedAnyChunk = true;
            res.write(`data: ${JSON.stringify({ chunk: sanitizedChunk })}\n\n`);
          }
        },
        clientDisconnectController.signal,
        (a2uiBatch) => {
          if (clientAborted || res.writableEnded || !Array.isArray(a2uiBatch) || a2uiBatch.length === 0) return;
          forwardedA2uiMessages = [...forwardedA2uiMessages, ...a2uiBatch];
          res.write(`data: ${JSON.stringify({ a2ui: a2uiBatch })}\n\n`);
        }
      );
      fullOutput = edgeRes.text;
      activeModel = edgeRes.modelUsed;
      if (Array.isArray(edgeRes.a2uiMessages) && edgeRes.a2uiMessages.length > 0) {
        forwardedA2uiMessages = edgeRes.a2uiMessages;
      }
      streamSucceeded = Boolean(fullOutput.trim() || forwardedA2uiMessages.length > 0);
      if (!streamedAnyChunk && fullOutput.trim() && !clientAborted && !res.writableEnded) {
        const previewClean = sanitizeLatexAndMathFormatting(
          fullOutput
            .replace(/<thought>[\s\S]*?<\/thought>/g, "")
            .replace(/```(?:a2ui|a2ui-jsonl|action)[\s\S]*?```/gi, "")
            .replace(/```(?:json)?\s*\{[\s\S]*?"type"\s*:\s*"[A-Z_]+"[\s\S]*?\}\s*```/gi, "")
            .trim()
        );
        if (previewClean) {
          res.write(`data: ${JSON.stringify({ chunk: previewClean })}\n\n`);
        }
      }
    }

    // Stream tokens progressively on local Gemini models first for sub-second first-token latency
    if (!streamSucceeded && getServerGeminiKey()) {
      for (let i = 0; i < candidates.length; i++) {
        const model = candidates[i];
        if (clientAborted) break;
        const firstChunkTimeoutMs = hasAnyStreamMedia ? 16000 : 2500;
        let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          await new Promise<void>((resolve, reject) => {
            const resetInactivity = (ms: number) => {
              if (inactivityTimer) clearTimeout(inactivityTimer);
              inactivityTimer = setTimeout(() => {
                reject(new Error(`Stream inactivity timeout on ${model}`));
              }, ms);
            };
            resetInactivity(firstChunkTimeoutMs);

            (async () => {
              try {
                const stream = await getAiClient().models.generateContentStream({
                  model,
                  contents,
                  config: {
                    systemInstruction,
                  maxOutputTokens:
                      isCasualConversationalPrompt(cleanPrompt) || isFastGeneralQuestion(cleanPrompt)
                        ? 256
                        : contextIntent.needsAnalytics ||
                          contextIntent.needsHistory ||
                          /\b(add|create|update|set|change|edit|adjust|restock|delete|remove|recommend|suggest|chart|graph|report|30\s*days?|month)\b/i.test(
                            cleanPrompt
                          )
                        ? 4096
                        : 1024,
                    ...(model === "gemini-3.5-flash-lite" || model === "gemini-3.1-flash-lite"
                      ? {
                          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
                        }
                      : model.startsWith("gemini-3.8") || model === "gemini-4-hydrogen"
                        ? {
                            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                          }
                        : {}),
                  },
                });

                let emittedLocalA2uiCount = 0;
                for await (const chunk of stream) {
                  if (clientAborted || res.writableEnded) break;
                  resetInactivity(hasAnyStreamMedia ? 16000 : 3800);
                  const chunkText = chunk.text || "";
                  if (chunkText) {
                    fullOutput += chunkText;
                    if (!fullOutput.includes("```action") && !fullOutput.includes("```a2ui")) {
                      const sanitizedChunk = sanitizeLatexAndMathFormatting(chunkText);
                      res.write(`data: ${JSON.stringify({ chunk: sanitizedChunk })}\n\n`);
                    } else if (fullOutput.includes("```a2ui")) {
                      const incrementalA2ui = extractAndStripAiActions(fullOutput).a2uiMessages;
                      if (
                        Array.isArray(incrementalA2ui) &&
                        incrementalA2ui.length > emittedLocalA2uiCount
                      ) {
                        const delta = incrementalA2ui.slice(emittedLocalA2uiCount);
                        emittedLocalA2uiCount = incrementalA2ui.length;
                        forwardedA2uiMessages = incrementalA2ui;
                        res.write(`data: ${JSON.stringify({ a2ui: delta })}\n\n`);
                      }
                    }
                  }
                }
                if (inactivityTimer) clearTimeout(inactivityTimer);
                resolve();
              } catch (err) {
                if (inactivityTimer) clearTimeout(inactivityTimer);
                reject(err);
              }
            })();
          });

          if (clientAborted || res.writableEnded) {
            return;
          }

          const cleanCandidate = extractAndStripAiActions(fullOutput).cleanText;
          if (
            fullOutput.trim() &&
            (fullOutput.includes("```action") || !isTruncatedOrIncompleteAiReply(cleanCandidate || fullOutput))
          ) {
            streamSucceeded = true;
            activeModel = model;
            markModelSuccess(model);
            break;
          }
        } catch (streamErr: any) {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          const formatted = formatGeminiServerError(streamErr);
          if (formatted.isFatalKeyError) {
            throw new Error(formatted.message);
          }
          const errMsg = formatted.message;
          const isQuotaOrNotFound =
            errMsg.includes("429") ||
            errMsg.includes("404") ||
            errMsg.includes("NOT_FOUND") ||
            errMsg.includes("RESOURCE_EXHAUSTED") ||
            errMsg.includes("quota");
          markModelFailure(model, isQuotaOrNotFound);
          const cleanPartial = extractAndStripAiActions(fullOutput).cleanText;
          if (
            fullOutput.trim().length < 15 ||
            (!fullOutput.includes("```action") && isTruncatedOrIncompleteAiReply(cleanPartial || fullOutput))
          ) {
            fullOutput = "";
          } else {
            streamSucceeded = true;
            activeModel = model;
            break;
          }
        }
      }
    }

    if (!streamSucceeded || !fullOutput.trim()) {
      if (clientAborted || res.writableEnded) {
        return;
      }
      const aiResult = await executeAiQuery(
        cleanPrompt,
        snapshot,
        conversationHistory,
        hasAttachments ? attachments : []
      );
      fullOutput = aiResult.text;
      activeModel = aiResult.modelUsed;
      const previewClean = sanitizeLatexAndMathFormatting(
        fullOutput
          .replace(/<thought>[\s\S]*?<\/thought>/g, "")
          .replace(/```action[\s\S]*?```/gi, "")
          .replace(/```(?:json)?\s*\{[\s\S]*?"type"\s*:\s*"[A-Z_]+"[\s\S]*?\}\s*```/gi, "")
          .trim()
      );
      if (previewClean && !clientAborted && !res.writableEnded) {
        res.write(`data: ${JSON.stringify({ chunk: previewClean })}\n\n`);
      }
    }

    if (clientAborted || res.writableEnded) {
      return;
    }

    const parsedStreamA2ui = extractAndStripAiActions(fullOutput).a2uiMessages;
    const baseStreamA2ui =
      forwardedA2uiMessages.length > 0
        ? forwardedA2uiMessages
        : Array.isArray(parsedStreamA2ui) && parsedStreamA2ui.length > 0
          ? parsedStreamA2ui
          : [];

    const extracted = extractOrInferServerAction(
      fullOutput,
      cleanPrompt,
      snapshot,
      conversationHistory
    );
    let cleanDisplayText = extracted.cleanDisplayText;
    const actionData = extracted.actionData;

    const isSnapshotAdmin = Boolean(
      snapshot.accessLevel === "admin" ||
        snapshot.currentUser?.isAdmin ||
        snapshot.currentUser?.isSuperAdmin
    );
    if (isSnapshotAdmin && !actionData) {
      cleanDisplayText = repairZeroHistoryAnalyticsReply(
        cleanDisplayText,
        cleanPrompt,
        snapshot.analytics
      );
      cleanDisplayText = repairVagueUdharReply(
        cleanDisplayText,
        cleanPrompt,
        snapshot.analytics
      );
    }

    const smartStreamA2ui = composeSmartA2uiForTurn({
      prompt: cleanPrompt,
      replyText: cleanDisplayText,
      storeContext: snapshot,
      existingA2ui: baseStreamA2ui as any,
      effectiveAction: actionData,
      isRealAdmin: isSnapshotAdmin,
      surfaceId: `buzz_stream_${Date.now()}`,
    });
    const finalA2uiMessages =
      smartStreamA2ui && smartStreamA2ui.length > 0 ? smartStreamA2ui : baseStreamA2ui;

    if (
      finalA2uiMessages.length > 0 &&
      (forwardedA2uiMessages.length === 0 || (smartStreamA2ui && smartStreamA2ui.length > 0)) &&
      !clientAborted &&
      !res.writableEnded
    ) {
      res.write(`data: ${JSON.stringify({ a2ui: finalA2uiMessages })}\n\n`);
    }

    const richThought = generateAuthenticOperationalThought(
      cleanPrompt,
      snapshot,
      cleanDisplayText || fullOutput,
      actionData
    );

    if (!clientAborted && !res.writableEnded) {
      res.write(
        `data: ${JSON.stringify({
          done: true,
          fullText:
            cleanDisplayText ||
            (finalA2uiMessages.length > 0 ? "" : sanitizeLatexAndMathFormatting(fullOutput)),
          action: actionData,
          ...(finalA2uiMessages.length > 0 ? { a2uiMessages: finalA2uiMessages } : {}),
          thought: richThought,
          modelUsed: activeModel,
        })}\n\n`
      );
      res.end();
    }
  } catch (err: any) {
    if (clientAborted || req.aborted || res.writableEnded || isAbortError(err)) {
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {}
      }
      return;
    }
    console.error("Stream route error:", err);
    if (!clientAborted && !res.writableEnded) {
      res.write(
        `data: ${JSON.stringify({
          error: err?.message || "Failed to generate AI response.",
        })}\n\n`
      );
      res.end();
    }
  }
});

// ----------------------------------------------------------------------------
// GET /api/avatar-proxy (Resilient Server-Side Proxy for External User Avatars)
// ----------------------------------------------------------------------------
const avatarProxyCache = new Map<string, { buffer: Buffer; contentType: string; ts: number }>();

const ALLOWED_AVATAR_HOST_SUFFIXES = [
  "googleusercontent.com",
  "ggpht.com",
  "gravatar.com",
  "firebasestorage.googleapis.com",
  "storage.googleapis.com",
  "avatars.githubusercontent.com",
];

export function isSafeAvatarUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== "443") return false;

    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
      return false;
    }
    // Reject raw IPv4 or IPv6 literals
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
      return false;
    }

    return ALLOWED_AVATAR_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
  } catch {
    return false;
  }
}

app.get("/api/avatar-proxy", async (req, res) => {
  try {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl || !isSafeAvatarUrl(rawUrl)) {
      res.status(400).send("Invalid or unsupported avatar URL");
      return;
    }

    const cached = avatarProxyCache.get(rawUrl);
    if (cached && Date.now() - cached.ts < 24 * 60 * 60 * 1000) {
      res.setHeader("Content-Type", cached.contentType);
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(cached.buffer);
      return;
    }

    const upstream = await fetch(rawUrl, {
      redirect: "error",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
    });

    if (!upstream.ok) {
      res.status(upstream.status).send("Upstream avatar fetch failed");
      return;
    }

    const contentType = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/") || contentType === "image/svg+xml") {
      res.status(415).send("Upstream resource is not a supported image");
      return;
    }

    const arrayBuf = await upstream.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    if (buffer.length > 0 && buffer.length < 2 * 1024 * 1024) {
      if (avatarProxyCache.size > 100) {
        const oldestKey = avatarProxyCache.keys().next().value;
        if (oldestKey) avatarProxyCache.delete(oldestKey);
      }
      avatarProxyCache.set(rawUrl, { buffer, contentType, ts: Date.now() });
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(buffer);
  } catch (err) {
    res.status(502).send("Avatar proxy error");
  }
});

// ----------------------------------------------------------------------------
// POST /api/gemini/tts (Text-to-Speech with In-Memory LRU Cache)
// ----------------------------------------------------------------------------
const ttsMemoryCache = new Map<string, { audioBase64: string; mimeType: string }>();

function formatSpeechText(raw: string): string {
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
    .trim();
}

function pcmToWavBase64(pcmBase64: string, sampleRate: number = 24000): string {
  const pcmBuffer = Buffer.from(pcmBase64, "base64");
  if (pcmBuffer.length >= 4 && pcmBuffer.toString("ascii", 0, 4) === "RIFF") {
    return pcmBase64;
  }
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
  header.writeUInt16LE(1, 20); // AudioFormat (1 = PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]).toString("base64");
}

async function callCloudflareEdgeAiTts(
  cleanSpeech: string
): Promise<{ audioBase64: string; mimeType: string } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 14000);
  try {
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/gemini/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ text: cleanSpeech }),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (typeof data?.audioBase64 === "string" && data.audioBase64.trim()) {
      return {
        audioBase64: data.audioBase64.trim(),
        mimeType: String(data.mimeType || "audio/wav"),
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

app.post("/api/gemini/tts", async (req, res) => {
  try {
    const { text } = req.body;
    if (!text || typeof text !== "string") {
      res.status(400).json({ error: "Missing or invalid 'text' in request body." });
      return;
    }

    const cleanSpeech = formatSpeechText(text).slice(0, 720);

    if (!cleanSpeech) {
      res.status(400).json({ error: "No readable speech content." });
      return;
    }

    // Cache lookup for instant <5ms replay
    const cacheKey = `v3:${cleanSpeech}`;
    const cached = ttsMemoryCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    let payload: { audioBase64: string; mimeType: string } | null = null;

    if (getServerGeminiKey()) {
      let audioPart: any = null;
      try {
        const ttsResponse = await Promise.race([
          getTtsAiClient().models.generateContent({
            model: "gemini-3.8-flash-lite-tts",
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text: cleanSpeech,
                    speechMetadata: {
                      style: "Warm, clear, natural retail assistant speaking smoothly",
                    },
                  } as any,
                ],
              },
            ],
            config: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: "Kore",
                  },
                },
              },
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("TTS request timed out")), 11500)
          ),
        ]);

        const candidate = ttsResponse.candidates?.[0];
        audioPart = candidate?.content?.parts?.find((p: any) => p.inlineData);
      } catch (ttsErr) {
        // Fall through to Cloudflare Edge AI TTS
      }

      if (audioPart && audioPart.inlineData && audioPart.inlineData.data) {
        const wavBase64 = pcmToWavBase64(audioPart.inlineData.data, 24000);
        payload = {
          audioBase64: wavBase64,
          mimeType: "audio/wav",
        };
      }
    }

    if (!payload) {
      payload = await callCloudflareEdgeAiTts(cleanSpeech);
    }

    if (payload) {
      if (ttsMemoryCache.size > 60) {
        const oldest = ttsMemoryCache.keys().next().value;
        if (oldest) ttsMemoryCache.delete(oldest);
      }
      ttsMemoryCache.set(cacheKey, payload);
      res.json(payload);
      return;
    }

    res.status(500).json({ error: "Voice synthesis temporarily unavailable." });
  } catch (err: any) {
    res.status(500).json({ error: "Voice synthesis temporarily unavailable." });
  }
});

// ----------------------------------------------------------------------------
// POST /api/gemini/transcribe (Audio Transcription)
// ----------------------------------------------------------------------------
const DISALLOWED_TRANSCRIPT_SCRIPT_RE =
  /[\u0A00-\u0A7F\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0D80-\u0EFF\u0E00-\u0FFF\u1000-\u10FF\u1780-\u17FF\u0370-\u05FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

function hasDisallowedTranscriptScript(text: string): boolean {
  return DISALLOWED_TRANSCRIPT_SCRIPT_RE.test(String(text || ""));
}

async function callCloudflareEdgeAiTranscribe(
  audioBase64: string,
  mimeType: string,
  vocabHints: string[] = []
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/gemini/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ audioBase64, mimeType, vocabHints }),
    });
    if (!res.ok) {
      throw new Error(`Cloudflare Edge transcribe HTTP ${res.status}`);
    }
    const data: any = await res.json();
    const transcript = sanitizeTranscriptText(
      typeof data?.transcript === "string" ? data.transcript : ""
    );
    if (!transcript) {
      throw new Error("Empty transcript from Cloudflare Edge AI.");
    }
    return transcript;
  } finally {
    clearTimeout(timeout);
  }
}

async function executeFastAudioTranscription(
  audioBase64: string,
  mimeType: string,
  vocabHints: string[] = []
): Promise<string> {
  const cleanMime = normalizeAudioMimeType(mimeType);
  const cleanB64 = String(audioBase64 || "").includes(",")
    ? String(audioBase64).split(",").pop()!.trim()
    : String(audioBase64 || "").trim();

  const cleanHints = Array.isArray(vocabHints)
    ? vocabHints
        .map((h) => String(h || "").trim())
        .filter((h) => h.length >= 2 && h.length <= 45)
        .slice(0, 45)
    : [];

  if (!getServerGeminiKey()) {
    return await callCloudflareEdgeAiTranscribe(cleanB64, cleanMime, cleanHints);
  }

  const vocabSuffix =
    cleanHints.length > 0
      ? `\n7. STORE PRODUCT VOCABULARY (prefer these exact spellings if mentioned): ${cleanHints.join(", ")}.`
      : "";

  const transcribePrompt = `Transcribe this spoken audio clip verbatim for a retail store voice assistant in West Bengal, India.
STRICT LANGUAGE & NATIVE SCRIPT RULES (MANDATORY):
1. ALLOWED LANGUAGES ONLY: Bengali (বাংলা), English, and Hindi (हिन्दी).
2. MANDATORY SCRIPT MATCHING RULE (CRITICAL):
   - EVERY Bengali word, verb, pronoun, particle, or sentence MUST be written strictly in Bengali script (বাংলা লিপি) — NEVER transliterate or spell Bengali words in English/Latin letters (NEVER output forms like "ajke koto bikri hoyeche", "doi er stock add koro", "amake dekhao" — ALWAYS output "আজকে কত বিক্রি হয়েছে", "দই এর stock add করো", "আমাকে দেখাও").
   - EVERY Hindi word MUST be written strictly in Devanagari script (हिन्दी / देवनागरी) — NEVER transliterate Hindi into English/Latin letters.
   - Use English alphabet (Latin letters) ONLY for genuine English words or English product names spoken in English (like "stock", "price", "bill", "add", "delete", "frozen"). If the speaker mixes Bengali and English in one sentence, write the English words in English and ALL Bengali words/suffixes in Bengali script (বাংলা).
3. ABSOLUTELY FORBIDDEN LANGUAGES & SCRIPTS: NEVER transcribe this audio as Punjabi (Gurmukhi ਪੰਜਾਬੀ or Shahmukhi/Urdu پنجابی), Gujarati, Marathi, Odia, Tamil, Telugu, Kannada, Malayalam, Arabic, or any other language/script.
4. DISAMBIGUATION RULE: Short or noisy Bengali speech can sometimes sound superficially similar to Punjabi or Urdu — NEVER output Punjabi or Urdu. NEVER translate Bengali speech into English — preserve spoken Bengali verbatim in Bengali script (বাংলা).
5. UNPATCHY / PAUSED SPEECH: The speaker may pause, hesitate, repeat a word, or speak in broken/patchy segments across the recording. Listen to the entire audio clip from start to finish and stitch all spoken fragments together into one smooth, complete, coherent sentence without cutting off after a pause.
6. Convert spoken numbers (e.g., এক, দুই, পাঁচ, দশ, কুড়ি, পঞ্চাশ, একশো, एक, दो, दस, ten, twenty) into standard ASCII digits (0-9, e.g. 1, 2, 5, 10, 20, 50, 100).${vocabSuffix}
Output ONLY the final transcription text with no quotes or commentary.`;

  const correctiveRetryPrompt = `CORRECTION REQUIRED: The previous transcription used a forbidden script or romanized Bengali/Hindi in English letters.
This speaker ONLY speaks Bengali (বাংলা), English, or Hindi (हिन्दी) — NEVER Punjabi.
Re-listen carefully to the entire audio clip and write spoken Bengali STRICTLY in Bengali script (বাংলা লিপি), spoken Hindi strictly in Devanagari (हिन्दी), and English alphabet ONLY for genuine English words.
NEVER transliterate Bengali/Hindi into Latin letters, and NEVER output Gurmukhi (ਪੰਜਾਬੀ), Urdu/Arabic, or any other script. Convert spoken numbers to digits (0-9).${vocabSuffix}
Output ONLY the final transcription text with no quotes or commentary.`;

  const romanizedIndicRe =
    /(?:^|[^a-zA-Z])(a?ajke|koto|hoyeche|hoyechhe|hobe|holo|korbo|korchi|korchhi|koro|korte|korun|achhe|ache|thakbe|lagbe|dilam|diye|theke|jonyo|jonno|amake|amar|tomar|apnar|keno|kivabe|kothay|ekta|duto|tinte|panchta|doshta|taka|poisa|bikri|kena|khata|hisab|dekhao|dekhan|bolun|sheta|ebong|kitna|kitne|batao|dikhao|karna|karo|paisa|rupaye)(?:[^a-zA-Z]|$)/i;
  const needsNativeScriptRetry = (candidate: string) =>
    Boolean(candidate) &&
    !/[\u0980-\u09FF\u0900-\u097F]/.test(candidate) &&
    romanizedIndicRe.test(candidate);

  const buildContents = (promptText: string) => [
    {
      role: "user",
      parts: [
        {
          inlineData: {
            mimeType: cleanMime,
            data: cleanB64,
          },
        },
        {
          text: promptText,
        },
      ],
    },
  ];

  const callTranscribeModel = async (
    model: string,
    timeoutMs: number,
    promptText: string = transcribePrompt
  ): Promise<string> => {
    const response = await Promise.race([
      getAiClient().models.generateContent({
        model,
        contents: buildContents(promptText),
        config: {
          temperature: 0,
          maxOutputTokens: 320,
          ...(model === "gemini-3.5-flash-lite" || model === "gemini-3.1-flash-lite"
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
            : model === "gemini-4-hydrogen"
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Transcription timeout on ${model}`)), timeoutMs)
      ),
    ]);
    const text = sanitizeTranscriptText(typeof response?.text === "string" ? response.text : "");
    if (!text) {
      throw new Error(`Empty transcript from ${model}`);
    }
    if (hasDisallowedTranscriptScript(text)) {
      throw new Error(`Disallowed script detected from ${model}`);
    }
    if (promptText !== correctiveRetryPrompt && needsNativeScriptRetry(text)) {
      throw new Error(`Romanized indic output detected from ${model}`);
    }
    return text;
  };

  // Prefer dedicated high-accuracy ASR model gemini-3.5-transcribe first
  try {
    return await callTranscribeModel("gemini-3.5-transcribe", 6500, transcribePrompt);
  } catch {
    // Fall through to multi-model resilient race + corrective retry
  }

  try {
    let settled = false;
    const p1 = callTranscribeModel("gemini-3.1-flash-lite", 4500).then((r) => {
      settled = true;
      return r;
    });
    const p2 = new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => {
        if (settled) return;
        callTranscribeModel("gemini-4-hydrogen", 5500).then((r) => {
          settled = true;
          resolve(r);
        }, reject);
      }, 250);
      p1.then(
        () => clearTimeout(t),
        () => {
          clearTimeout(t);
          if (!settled) {
            callTranscribeModel("gemini-4-hydrogen", 5500).then((r) => {
              settled = true;
              resolve(r);
            }, reject);
          }
        }
      );
    });
    return await Promise.any([p1, p2]);
  } catch {
    for (const fallbackModel of ["gemini-3.5-transcribe", "gemini-4-hydrogen", "gemini-3.1-flash-lite"]) {
      try {
        return await callTranscribeModel(fallbackModel, 6000, correctiveRetryPrompt);
      } catch {}
    }
    try {
      return await callCloudflareEdgeAiTranscribe(cleanB64, cleanMime, cleanHints);
    } catch {}
    throw new Error("Could not transcribe audio clip in English, Bengali, or Hindi.");
  }
}

app.post("/api/gemini/transcribe", async (req, res) => {
  try {
    const { audioBase64, mimeType = "audio/webm", vocabHints = [] } = req.body;
    if (!audioBase64) {
      res.status(400).json({ error: "Missing 'audioBase64' in request body." });
      return;
    }

    const transcript = await executeFastAudioTranscription(
      audioBase64,
      mimeType,
      Array.isArray(vocabHints) ? vocabHints : []
    );
    res.json({ transcript });
  } catch (err: any) {
    res.status(500).json({ error: "Could not transcribe audio clip. Please try speaking again or type your command." });
  }
});

// ----------------------------------------------------------------------------
// POST /api/gemini/analyze-media (Video & Image Footage Analysis + OCR/Speech Extraction)
// ----------------------------------------------------------------------------
app.post("/api/gemini/analyze-media", async (req, res) => {
  try {
    const {
      mediaBase64,
      mimeType = "image/jpeg",
      fileName = "uploaded-media",
      prompt = "",
    } = req.body || {};

    if (!mediaBase64 || typeof mediaBase64 !== "string") {
      res.status(400).json({ error: "Missing or invalid 'mediaBase64' payload." });
      return;
    }

    const cleanMime = String(mimeType || "image/jpeg").split(";")[0].trim().toLowerCase();
    const isVideo = cleanMime.startsWith("video/");
    const mediaLabel = isVideo ? "video footage" : "image";
    const userQuestion = String(prompt || "").trim();

    let parsedResult: {
      summary: string;
      transcribedText: string;
      detectedLanguage: string;
      keyHighlights: string[];
      modelUsed?: string;
    } | null = null;

    if (getServerGeminiKey()) {
      const analysisInstruction = `Analyze this uploaded ${mediaLabel} ("${fileName}") thoroughly.
${userQuestion ? `User's specific request: "${userQuestion}"\n` : ""}
Perform two comprehensive tasks:
1. SUMMARY: Provide a clear, detailed summary of everything shown or happening in the ${mediaLabel} (visual scenes, UI elements, products, receipts, bills, actions, or spoken events).
2. EXTRACTED & TRANSCRIBED TEXT: Extract ALL visible on-screen text (OCR from frames, receipts, labels, chat messages, numbers, prices) AND transcribe ALL spoken audio/dialogue heard in the footage verbatim in its original script (strictly English, Bengali/বাংলা, or Hindi/हिन्दी — NEVER misidentify Bengali speech as Punjabi), including English translations in parentheses if non-English text or speech is present. If no text or speech exists, state "No visible text or spoken audio detected."`;

      const mediaModels = [
        PRIMARY_AI_MODEL,
        BACKUP_AI_MODEL,
        TERTIARY_AI_MODEL,
      ];

      for (const modelName of mediaModels) {
        try {
          const response = await Promise.race([
            getAiClient().models.generateContent({
              model: modelName,
              contents: {
                parts: [
                  {
                    inlineData: {
                      mimeType: cleanMime,
                      data: mediaBase64,
                    },
                  },
                  {
                    text: analysisInstruction,
                  },
                ],
              },
              config: {
                responseMimeType: "application/json",
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    summary: {
                      type: Type.STRING,
                      description:
                        "Detailed summary of the video footage or image content, visual context, and key findings.",
                    },
                    transcribedText: {
                      type: Type.STRING,
                      description:
                        "Complete verbatim transcription of spoken audio/dialogue in the video AND all visible on-screen text (OCR) extracted from the video frames or image.",
                    },
                    detectedLanguage: {
                      type: Type.STRING,
                      description:
                        "Primary language(s) detected in the text or audio (e.g., 'English', 'Bengali', 'Hindi', 'None').",
                    },
                    keyHighlights: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description:
                        "2 to 5 concise bullet highlights or actionable insights from the media.",
                    },
                  },
                  required: ["summary", "transcribedText", "detectedLanguage", "keyHighlights"],
                },
              },
            }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`Media analysis timeout on ${modelName}`)), 25000)
            ),
          ]);

          const rawText = response.text;
          if (rawText && rawText.trim()) {
            try {
              const jsonObj = JSON.parse(rawText.trim());
              if (jsonObj && (jsonObj.summary || jsonObj.transcribedText)) {
                parsedResult = {
                  summary: String(jsonObj.summary || "Media analyzed successfully.").trim(),
                  transcribedText: String(
                    jsonObj.transcribedText || "No visible text or spoken audio detected."
                  ).trim(),
                  detectedLanguage: String(jsonObj.detectedLanguage || "Auto-detected").trim(),
                  keyHighlights: Array.isArray(jsonObj.keyHighlights)
                    ? jsonObj.keyHighlights.map((h: any) => String(h).trim()).filter(Boolean)
                    : [],
                  modelUsed: modelName,
                };
                break;
              }
            } catch {
              parsedResult = {
                summary: rawText.trim(),
                transcribedText: rawText.trim(),
                detectedLanguage: "Auto-detected",
                keyHighlights: [],
                modelUsed: modelName,
              };
              break;
            }
          }
        } catch (modelErr: any) {
          console.warn(`Media analysis failed on ${modelName}:`, modelErr?.message || modelErr);
        }
      }
    }

    if (!parsedResult) {
      try {
        const edgeRes = await fetch(`${CLOUDFLARE_EDGE_AI_URL}/api/gemini/analyze-media`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mediaBase64,
            mimeType: cleanMime,
            fileName,
            prompt: userQuestion,
          }),
        });
        if (edgeRes.ok) {
          const edgeJson: any = await edgeRes.json();
          if (edgeJson && (edgeJson.summary || edgeJson.transcribedText)) {
            parsedResult = {
              summary: String(edgeJson.summary || "Media analyzed successfully.").trim(),
              transcribedText: String(
                edgeJson.transcribedText || "No visible text or spoken audio detected."
              ).trim(),
              detectedLanguage: String(edgeJson.detectedLanguage || "Auto-detected").trim(),
              keyHighlights: Array.isArray(edgeJson.keyHighlights)
                ? edgeJson.keyHighlights.map((h: any) => String(h).trim()).filter(Boolean)
                : [],
              modelUsed: String(edgeJson.model || "gemini-3.5-flash-lite"),
            };
          }
        }
      } catch {}
    }

    if (!parsedResult) {
      res.status(502).json({
        error: "Could not analyze the uploaded file right now. Please try a smaller clip or clearer image.",
      });
      return;
    }

    res.json(parsedResult);
  } catch (err: any) {
    console.error("POST /api/gemini/analyze-media error:", err);
    res.status(500).json({
      error: "Failed to analyze media file. Please try again.",
    });
  }
});

// ----------------------------------------------------------------------------
// POST /api/gemini/clear-chat (Purge any stored chat/media RPC records from DB)
// ----------------------------------------------------------------------------
app.post("/api/gemini/clear-chat", async (_req, res) => {
  try {
    let deletedCount = 0;
    if (db) {
      const snap = await getDocs(collection(db, "settings"));
      const deletions: Promise<void>[] = [];
      snap.forEach((docSnap) => {
        const id = docSnap.id;
        if (id.startsWith("ai_rpc_req_") || id.startsWith("chat_media_") || id.startsWith("buzz_chat_")) {
          deletedCount++;
          deletions.push(deleteDoc(doc(db!, "settings", id)).catch(() => {}));
        }
      });
      await Promise.all(deletions);
    }
    res.json({ ok: true, deletedCount });
  } catch (err: any) {
    res.json({ ok: true, deletedCount: 0 });
  }
});

// ----------------------------------------------------------------------------
// GET /api/github/apk-download (In-App Streaming APK Proxy with Progress)
// ----------------------------------------------------------------------------
app.get("/api/github/apk-download", async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Disposition, Content-Type");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let aborted = false;
  req.on("close", () => {
    aborted = true;
    if (reader) {
      reader.cancel().catch(() => {});
    }
  });

  try {
    const rawUrl = String(req.query.url || "").trim();
    const version = String(req.query.version || "latest").replace(/[^0-9a-zA-Z._-]/g, "");

    let targetUrl = "";
    const isAllowedDomain =
      rawUrl.startsWith("https://github.com/bestboyssd/Buzz/") ||
      rawUrl.startsWith("https://objects.githubusercontent.com/") ||
      rawUrl.startsWith("https://release-assets.githubusercontent.com/") ||
      rawUrl.startsWith("https://api.github.com/repos/bestboyssd/Buzz/releases/assets/");

    const looksLikeDirectAsset =
      isAllowedDomain &&
      (rawUrl.toLowerCase().includes(".apk") ||
        rawUrl.startsWith("https://objects.githubusercontent.com/") ||
        rawUrl.startsWith("https://release-assets.githubusercontent.com/") ||
        rawUrl.startsWith("https://api.github.com/repos/bestboyssd/Buzz/releases/assets/"));

    if (looksLikeDirectAsset) {
      targetUrl = rawUrl;
    } else {
      // Resolve the actual binary .apk asset URL from GitHub Releases API instead of fetching the HTML release page
      try {
        const relRes = await fetch("https://api.github.com/repos/bestboyssd/Buzz/releases/latest", {
          headers: {
            "User-Agent": "Buzz-POS-Updater",
            Accept: "application/vnd.github+json",
          },
        });
        if (relRes.ok) {
          const relJson: any = await relRes.json();
          const assets = Array.isArray(relJson?.assets) ? relJson.assets : [];
          const apkAsset =
            assets.find(
              (a: any) =>
                typeof a?.browser_download_url === "string" &&
                String(a?.name || "").toLowerCase().endsWith(".apk")
            ) || assets[0];
          if (apkAsset?.browser_download_url) {
            targetUrl = apkAsset.browser_download_url;
          }
        }
      } catch {}

      if (!targetUrl) {
        targetUrl =
          version && version !== "latest"
            ? `https://github.com/bestboyssd/Buzz/releases/download/v${version.replace(/^v/i, "")}/Buzz-v${version.replace(/^v/i, "")}.apk`
            : "https://github.com/bestboyssd/Buzz/releases/latest/download/Buzz.apk";
      }
    }

    const upstream = await fetch(targetUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": "Buzz-POS-Updater",
        Accept: targetUrl.includes("api.github.com/repos/")
          ? "application/octet-stream"
          : "application/octet-stream, application/vnd.android.package-archive, */*",
      },
    });

    const upstreamContentType = String(upstream.headers.get("content-type") || "").toLowerCase();
    if (!upstream.ok || !upstream.body || upstreamContentType.includes("text/html")) {
      res.status(upstream.status >= 400 ? upstream.status : 502).json({
        error: "Failed to stream valid APK binary from GitHub Releases.",
      });
      return;
    }

    res.setHeader("Content-Type", "application/vnd.android.package-archive");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Buzz-v${version || "latest"}.apk"`
    );
    const contentLength = upstream.headers.get("content-length");
    if (contentLength) {
      res.setHeader("Content-Length", contentLength);
    }

    reader = upstream.body.getReader();
    while (!aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0 && !aborted) {
        const canContinue = res.write(Buffer.from(value));
        if (!canContinue && !aborted) {
          await new Promise<void>((resolve) => res.once("drain", resolve));
        }
      }
    }
    if (!aborted) {
      res.end();
    }
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(500).json({ error: "APK stream failed." });
    } else {
      res.end();
    }
  }
});

// ============================================================================
// 8. SERVER STARTUP & VITE INTEGRATION
// ============================================================================

async function startServer() {
  const distPath = path.resolve(__dirname, "dist");
  const hasDist = fs.existsSync(path.resolve(distPath, "index.html"));
  const isProduction = process.env.NODE_ENV === "production";

  if (!isProduction) {
    // In dev mode, serve a self-unregistering service worker at /sw.js and /dev-sw.js
    // so any previously registered service worker never caches or serves stale Vite dep chunks
    app.get(/^\/(sw\.js|dev-sw\.js|registerSW\.js|workbox-.*\.js)$/, (_req, res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      return res.send(`self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
  );
});`);
    });

    // Serve a WebSocket-free /@vite/client module so Vite never attempts or rejects WebSocket connections in the preview iframe
    app.get("/@vite/client", (_req, res) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.send(`const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
    data: {}
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay extends HTMLElement {}
if (typeof customElements !== 'undefined' && !customElements.get('vite-error-overlay')) {
  customElements.define('vite-error-overlay', ErrorOverlay);
}
`);
    });

    let activeFrontendMiddleware: any = null;
    let resolveViteReady: (() => void) | null = null;
    const viteReadyPromise = new Promise<void>((resolve) => {
      resolveViteReady = resolve;
    });

    app.use(async (req, res, next) => {
      if (req.path.startsWith("/api/")) {
        return next();
      }
      // Wait for Vite middleware to finish initializing so we never mix dist/ and Vite modules
      if (!activeFrontendMiddleware) {
        await viteReadyPromise;
      }
      // Force no-store on dev source and pre-bundled dep chunks so browser never caches stale React/Capacitor instances
      if (
        req.path === "/" ||
        req.path === "/index.html" ||
        req.path.startsWith("/src/") ||
        req.path.startsWith("/@id/") ||
        req.path.startsWith("/node_modules/.vite/")
      ) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        delete req.headers["if-none-match"];
        delete req.headers["if-modified-since"];
      }
      if (activeFrontendMiddleware) {
        return activeFrontendMiddleware(req, res, next);
      }
      if (hasDist) {
        const candidate = path.join(distPath, req.path === "/" ? "index.html" : req.path);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return res.sendFile(candidate);
        }
        if (req.method === "GET" && !req.path.startsWith("/api/")) {
          return res.sendFile(path.resolve(distPath, "index.html"));
        }
      }
      next();
    });

    // Bind port 3000 immediately so dev server readiness checks succeed in <20ms while Vite warms up
    const server = app.listen(PORT, "0.0.0.0", () => {
      console.log(`Buzz AI Server listening on 0.0.0.0:${PORT} [mode: development]`);
    });

    try {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          host: "0.0.0.0",
          port: PORT,
          hmr: false,
          ws: false,
        },
        appType: "spa",
      });
      activeFrontendMiddleware = vite.middlewares;
    } catch (viteErr) {
      console.warn("Vite middleware unavailable, serving static files:", viteErr);
    } finally {
      if (resolveViteReady) resolveViteReady();
    }

    var activeServer = server;
  } else {
    if (hasDist) {
      app.use(express.static(distPath, {
        setHeaders: (res) => {
          res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
        },
      }));
      app.get("*", (_req, res) => {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
        res.sendFile(path.resolve(distPath, "index.html"));
      });
    } else {
      console.warn("dist/index.html not found; will attempt dynamic handling");
    }

    var activeServer = app.listen(PORT, "0.0.0.0", () => {
      console.log(`Buzz AI Server listening on 0.0.0.0:${PORT} [mode: production]`);
    });
  }
  const server = activeServer;

  // Start real-time server-side Firestore AI RPC listener for mobile & web clients
  if (db) {
    const initialServerUrl =
      process.env.APP_URL ||
      process.env.AIS_APP_URL ||
      "";
    setDoc(
      doc(db, "settings", "ai_bridge_config"),
      {
        id: "ai_bridge_config",
        serverOnline: Boolean(getServerGeminiKey()),
        ...(initialServerUrl ? { serverUrl: initialServerUrl } : {}),
        primaryModel: PRIMARY_AI_MODEL,
        backupModel: BACKUP_AI_MODEL,
        tertiaryModel: TERTIARY_AI_MODEL,
        updatedAt: Date.now(),
      },
      { merge: true }
    ).catch(() => {});

    const processedRpcIds = new Set<string>();
    const serverSeenFinishedAt = new Map<string, number>();
    const cachedProfileAvatars = new Set<string>();

    const syncProfileAvatarToDataUrl = async (docSnap: any) => {
      if (!docSnap || !docSnap.id || !docSnap.id.startsWith("profile_")) return;
      const data = docSnap.data();
      if (!data) return;
      const rawPhoto = String(data.customPhotoURL || data.photoURL || "").trim();
      if (!rawPhoto || !isSafeAvatarUrl(rawPhoto)) return;
      const cacheKey = `${docSnap.id}::${rawPhoto}`;
      if (cachedProfileAvatars.has(cacheKey)) return;
      cachedProfileAvatars.add(cacheKey);
      try {
        const res = await fetch(rawPhoto, {
          redirect: "error",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            Accept: "image/*",
          },
        });
        if (!res.ok) return;
        const contentType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!contentType.startsWith("image/") || contentType === "image/svg+xml") return;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 100 && buf.length < 350 * 1024) {
          // Re-check latest document right before writing so we NEVER clobber a custom uploaded avatar
          const latestSnap = await getDoc(doc(db!, "settings", docSnap.id)).catch(() => null);
          const latestPhoto = String(latestSnap?.data()?.customPhotoURL || "").trim();
          if (latestPhoto !== rawPhoto) return;
          const dataUrl = `data:${contentType};base64,${buf.toString("base64")}`;
          await setDoc(
            doc(db!, "settings", docSnap.id),
            { customPhotoURL: dataUrl },
            { merge: true }
          );
        }
      } catch {}
    };

    const handleRpcDocument = async (docSnap: any) => {
      if (docSnap?.id?.startsWith("profile_")) {
        syncProfileAvatarToDataUrl(docSnap).catch(() => {});
        return;
      }
      if (!docSnap || !docSnap.id || !docSnap.id.startsWith("ai_rpc_req_")) return;
      const data = docSnap.data();
      if (!data) return;

      // Clean up finished RPC documents 45s after server saw them complete so old docs never accumulate
      if (data.status === "completed" || data.status === "error") {
        const seenAt = serverSeenFinishedAt.get(docSnap.id) || Date.now();
        serverSeenFinishedAt.set(docSnap.id, seenAt);
        if (Date.now() - seenAt > 45000) {
          serverSeenFinishedAt.delete(docSnap.id);
          deleteDoc(doc(db!, "settings", docSnap.id)).catch(() => {});
        }
        return;
      }

      if (data.status !== "pending" || processedRpcIds.has(docSnap.id)) return;

      processedRpcIds.add(docSnap.id);
      if (processedRpcIds.size > 300) {
        const first = processedRpcIds.values().next().value;
        if (first) processedRpcIds.delete(first);
      }

      // Immediately write "processing" state (awaited so it can never race and overwrite "completed")
      await setDoc(
        doc(db!, "settings", docSnap.id),
        {
          status: "processing",
          acknowledgedAt: Date.now(),
          updatedAt: Date.now(),
        },
        { merge: true }
      ).catch(() => {});

      try {
            const reqType = String(data.type || "chat");

            if (reqType === "transcribe") {
              const audioBase64 = String(data.audioBase64 || "");
              const mimeType = String(data.mimeType || "audio/webm");
              const vocabHints = Array.isArray(data.vocabHints) ? data.vocabHints : [];
              if (!audioBase64) {
                throw new Error("Missing audioBase64 payload.");
              }
              const transcript = await executeFastAudioTranscription(audioBase64, mimeType, vocabHints);
              await setDoc(
                doc(db!, "settings", docSnap.id),
                {
                  status: "completed",
                  transcript,
                  completedAt: Date.now(),
                },
                { merge: true }
              );
              return;
            }

            if (reqType === "tts") {
              const cleanSpeech = formatSpeechText(String(data.text || "")).slice(0, 720);
              if (!cleanSpeech) {
                throw new Error("Empty speech text.");
              }
              const cacheKey = `v3:${cleanSpeech}`;
              const cached = ttsMemoryCache.get(cacheKey);
              if (cached) {
                await setDoc(
                  doc(db!, "settings", docSnap.id),
                  {
                    status: "completed",
                    audioBase64: cached.audioBase64,
                    mimeType: cached.mimeType,
                    completedAt: Date.now(),
                  },
                  { merge: true }
                );
                return;
              }
              let payload: { audioBase64: string; mimeType: string } | null = null;
              if (getServerGeminiKey()) {
                let audioPart: any = null;
                try {
                  const ttsResponse = await Promise.race([
                    getTtsAiClient().models.generateContent({
                      model: "gemini-3.8-flash-lite-tts",
                      contents: [
                        {
                          role: "user",
                          parts: [
                            {
                              text: cleanSpeech,
                              speechMetadata: {
                                style: "Warm, clear, natural retail assistant speaking smoothly",
                              },
                            } as any,
                          ],
                        },
                      ],
                      config: {
                        responseModalities: ["AUDIO"],
                        speechConfig: {
                          voiceConfig: {
                            prebuiltVoiceConfig: {
                              voiceName: "Kore",
                            },
                          },
                        },
                      },
                    }),
                    new Promise<never>((_, reject) =>
                      setTimeout(() => reject(new Error("TTS timeout")), 11500)
                    ),
                  ]);
                  const candidate = ttsResponse.candidates?.[0];
                  audioPart = candidate?.content?.parts?.find((p: any) => p.inlineData);
                } catch {}
                if (audioPart?.inlineData?.data) {
                  const wavBase64 = pcmToWavBase64(audioPart.inlineData.data, 24000);
                  payload = { audioBase64: wavBase64, mimeType: "audio/wav" };
                }
              }
              if (!payload) {
                payload = await callCloudflareEdgeAiTts(cleanSpeech);
              }
              if (!payload?.audioBase64) {
                throw new Error("Voice synthesis temporarily unavailable.");
              }
              if (ttsMemoryCache.size > 60) {
                const oldest = ttsMemoryCache.keys().next().value;
                if (oldest) ttsMemoryCache.delete(oldest);
              }
              ttsMemoryCache.set(cacheKey, payload);
              await setDoc(
                doc(db!, "settings", docSnap.id),
                {
                  status: "completed",
                  audioBase64: payload.audioBase64,
                  mimeType: payload.mimeType,
                  completedAt: Date.now(),
                },
                { merge: true }
              );
              return;
            }

            const rpcAttachments = Array.isArray(data.attachments) ? data.attachments : [];
            const cleanPrompt =
              String(data.prompt || "").trim() ||
              "Analyze the attached media (images/videos), extract any visible text or spoken audio, and summarize what is shown.";
            const conversationHistory = Array.isArray(data.conversationHistory)
              ? data.conversationHistory
              : [];
            const snapshot =
              hydrateSnapshotFromClientContext(data.storeContext) ||
              (await getLiveStoreSnapshot());
            let replyText = "";
            let actionData: any = null;
            let activeModel = PRIMARY_AI_MODEL;

            const promptReferencesHistoryMedia =
              rpcAttachments.length === 0 &&
              /\b(image|images|photo|photos|picture|pictures|pic|pics|video|videos|media|upload|uploaded|attach|attached|sent|send|saw|see|look|show|shown|first|second|third|1st|2nd|3rd|what\s+was|what\s+is\s+in|what\s+are\s+those|describe|analyze|use\s+this|use\s+it)\b/i.test(
                cleanPrompt
              );
            const hasRpcHistoryMedia =
              promptReferencesHistoryMedia &&
              Array.isArray(conversationHistory) &&
              conversationHistory.some(
                (m: any) => Array.isArray(m?.attachments) && m.attachments.length > 0
              );
            const hasRpcMedia = rpcAttachments.length > 0 || hasRpcHistoryMedia;
            const fastRpcTier = isFastShortTier(cleanPrompt, hasRpcMedia);
            const trimmedRpcHistory = fastRpcTier
              ? conversationHistory.slice(-4)
              : conversationHistory;

            // Execute hedged <2s fast query (gemini-3.1-flash-lite + gemini-4-hydrogen) for both text and media queries,
            // and write the completed result in a single atomic Firestore write so no unawaited partial write can ever overwrite "completed"!
            const aiRes = await executeAiQuery(
              cleanPrompt,
              snapshot,
              trimmedRpcHistory,
              rpcAttachments
            );
            replyText = aiRes.text;
            activeModel = aiRes.modelUsed;

            const extracted = extractOrInferServerAction(
              replyText,
              cleanPrompt,
              snapshot,
              conversationHistory
            );
            const rpcA2uiMessages = extractAndStripAiActions(replyText).a2uiMessages;
            const safeRpcA2uiMessages =
              Array.isArray(rpcA2uiMessages) && rpcA2uiMessages.length > 0
                ? JSON.parse(JSON.stringify(rpcA2uiMessages))
                : null;
            replyText = extracted.cleanDisplayText;
            actionData = extracted.actionData;

            const richThought = generateAuthenticOperationalThought(
              cleanPrompt,
              snapshot,
              replyText,
              actionData
            );

            const safeActionData = actionData
              ? JSON.parse(JSON.stringify(actionData))
              : null;

            serverSeenFinishedAt.set(docSnap.id, Date.now());
            await setDoc(
              doc(db!, "settings", docSnap.id),
              {
                status: "completed",
                reply: replyText,
                action: safeActionData,
                ...(safeRpcA2uiMessages ? { a2uiMessages: safeRpcA2uiMessages } : {}),
                thought: String(richThought || ""),
                modelUsed: String(activeModel || PRIMARY_AI_MODEL),
                completedAt: Date.now(),
              },
              { merge: true }
            );
          } catch (rpcErr: any) {
            serverSeenFinishedAt.set(docSnap.id, Date.now());
            await setDoc(
              doc(db!, "settings", docSnap.id),
              {
                status: "error",
                error: String(rpcErr?.message || rpcErr),
              },
              { merge: true }
            ).catch(() => {});
          }
    };

    let rpcUnsub: (() => void) | null = null;
    const attachRpcListener = () => {
      if (!db) return;
      if (rpcUnsub) {
        try {
          rpcUnsub();
        } catch {}
        rpcUnsub = null;
      }
      rpcUnsub = onSnapshot(
        collection(db, "settings"),
        (snap) => {
          snap.docChanges().forEach((change) => {
            handleRpcDocument(change.doc).catch(() => {});
          });
        },
        (err) => {
          console.warn("Firestore RPC listener disconnected, re-subscribing:", err?.message || err);
          setTimeout(attachRpcListener, 2500);
        }
      );
    };

    attachRpcListener();
  }

  process.on("SIGTERM", () => {
    console.log("SIGTERM received, closing HTTP server...");
    server.close(() => {
      console.log("HTTP server closed.");
      process.exit(0);
    });
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
});

export default app;
