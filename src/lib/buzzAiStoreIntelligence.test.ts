import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRoleAwareStoreContext,
  computeAdminStoreAnalytics,
  parseHistoricalQueryIntent,
  resolveEffectiveUnitCost,
  searchStoreHistoryForAdmin,
} from "./buzzAiStoreIntelligence";
import { buildGeminiChatPayload } from "../../cloudflare-worker/buzz-ai.mjs";
import {
  generateClientStoreResponse,
  validateClientAction,
  ROLE_MODIFICATION_REFUSAL_REPLY,
} from "./geminiApi";
import { extractAndStripAiActions } from "./aiActionParser";

const MS_PER_DAY = 86_400_000;

// Fixed reference timestamp: 2026-12-14 15:22:00 local time
const NOW_MS = new Date(2026, 11, 14, 15, 22, 0).getTime();
const daysAgoMs = (days: number, hour = 14, minute = 30) => {
  const d = new Date(NOW_MS - days * MS_PER_DAY);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
};

const ADMIN_USER = {
  uid: "uid_admin",
  displayName: "Suman Das",
  email: "suman.das.199972@gmail.com",
  isAdmin: true,
  isSuperAdmin: true,
  role: "Owner & Super Admin",
};

const STAFF_USER = {
  uid: "uid_ravi",
  displayName: "Ravi Staff",
  email: "ravi@smartrooti.in",
  isAdmin: false,
  isSuperAdmin: false,
  role: "Standard User (Staff)",
};

const SAMPLE_ACCOUNTS = [
  {
    uid: "uid_admin",
    displayName: "Suman Das",
    email: "suman.das.199972@gmail.com",
    role: "Owner & Super Admin",
    isAdmin: true,
    isSuperAdmin: true,
    isOnline: true,
    isBlocked: false,
  },
  {
    uid: "uid_ravi",
    displayName: "Ravi Staff",
    email: "ravi@smartrooti.in",
    role: "Standard User",
    isAdmin: false,
    isSuperAdmin: false,
    isOnline: true,
    isBlocked: false,
  },
  {
    uid: "uid_anita",
    displayName: "Anita Counter",
    email: "anita@smartrooti.in",
    role: "Standard User",
    isAdmin: false,
    isSuperAdmin: false,
    isOnline: false,
    isBlocked: false,
  },
];

const SAMPLE_PRODUCTS = [
  {
    id: "p_paratha",
    name: "Lachha Paratha",
    price: 25,
    costPrice: 15,
    stock: 80,
    category: "frozen",
    soldCount: 240,
    costBatches: [{ id: "b1", costPrice: 14, remainingQty: 30, quantity: 30 }],
  },
  {
    id: "p_roti",
    name: "ReadyMade Roti",
    price: 15,
    costPrice: 9,
    stock: 10,
    category: "fresh",
    soldCount: 410,
  },
  {
    id: "p_cola",
    name: "Cold Cola",
    price: 40,
    costPrice: 28,
    stock: 45,
    category: "cold drinks",
    soldCount: 95,
  },
];

const SAMPLE_BILLS = [
  // Bill from 1 day ago (Today has ₹0 sales! Reproduces user screenshot!)
  {
    id: "bill_yesterday",
    date: daysAgoMs(1, 18, 10),
    total: 500,
    status: "completed",
    userId: "uid_ravi",
    userName: "Ravi Staff",
    userEmail: "ravi@smartrooti.in",
    items: [
      { productId: "p_paratha", name: "Lachha Paratha", price: 25, costPrice: 15, quantity: 20 },
    ],
  },
  // Partial Udhar bill from 5 days ago (Total 200, Paid 100, Udhar 100)
  {
    id: "bill_partial_5d",
    date: daysAgoMs(5, 11, 20),
    total: 200,
    status: "on_udhar",
    isUdhar: true,
    udharAmount: 100,
    udharPaidAmount: 100,
    customerName: "Ramesh Tea Stall",
    customerPhone: "9876543210",
    udhaarNote: "Will pay Monday",
    userId: "uid_anita",
    userName: "Anita Counter",
    userEmail: "anita@smartrooti.in",
    items: [
      { productId: "p_cola", name: "Cold Cola", price: 40, costPrice: 28, quantity: 5 },
    ],
  },
  // Exact ₹40 Udhar bill from 7 days ago made by Anita Counter for customer Bikash
  {
    id: "bill_udhar_40_7d",
    date: daysAgoMs(7, 16, 45),
    total: 40,
    status: "on_udhar",
    isUdhar: true,
    udharAmount: 40,
    udharPaidAmount: 0,
    customerName: "Bikash Mondal",
    udhaarNote: "1 bottle cold cola udhar",
    userId: "uid_anita",
    userName: "Anita Counter",
    userEmail: "anita@smartrooti.in",
    items: [
      { productId: "p_cola", name: "Cold Cola", price: 40, costPrice: 28, quantity: 1 },
    ],
  },
  // Bill from 15 days ago
  {
    id: "bill_15d",
    date: daysAgoMs(15, 13, 0),
    total: 300,
    status: "completed",
    userId: "uid_admin",
    userName: "Suman Das",
    userEmail: "suman.das.199972@gmail.com",
    items: [
      { productId: "p_roti", name: "ReadyMade Roti", price: 15, costPrice: 9, quantity: 20 },
    ],
  },
  // Bill made EXACTLY 30 days ago!
  {
    id: "bill_30d_ago",
    date: daysAgoMs(30, 10, 15),
    total: 750,
    status: "completed",
    customerName: "Debu Catering",
    userId: "uid_ravi",
    userName: "Ravi Staff",
    userEmail: "ravi@smartrooti.in",
    items: [
      { productId: "p_paratha", name: "Lachha Paratha", price: 25, costPrice: 15, quantity: 30 },
    ],
  },
];

const SAMPLE_OTHER_COSTS = [
  // Operating expense 2 days ago
  {
    id: "exp_ice_2d",
    title: "Ice & Packaging",
    amount: 50,
    category: "expense",
    date: daysAgoMs(2, 9, 0),
    ownerId: "uid_admin",
  },
  // Standalone ₹40 Udhar recorded 7 days ago via Other Costs (only ownerId set, must resolve to Ravi Staff!)
  {
    id: "udhar_standalone_40_7d",
    title: "Suresh Udhar",
    amount: 40,
    category: "due",
    customerName: "Suresh Ghosh",
    udhaarNote: "Short 40 rupees on snacks",
    date: daysAgoMs(7, 19, 15),
    ownerId: "uid_ravi",
  },
];

const SAMPLE_ACTIVITY_LOGS = [
  {
    id: "log_stock_1",
    eventType: "STOCK_UPDATED",
    description: "Modified stock for Lachha Paratha from 50 to 80 (+30 units)",
    userId: "uid_ravi",
    userName: "Ravi Staff",
    userEmail: "ravi@smartrooti.in",
    timestamp: daysAgoMs(3, 12, 0),
  },
  {
    id: "log_price_2",
    eventType: "PRODUCT_EDITED",
    description: "Updated selling price of Cold Cola from ₹35 to ₹40",
    userId: "uid_admin",
    userName: "Suman Das",
    userEmail: "suman.das.199972@gmail.com",
    timestamp: daysAgoMs(6, 15, 0),
  },
];

const SAMPLE_SECURITY_ALERTS = [
  {
    id: "sec_1",
    userName: "Unknown Device",
    timestamp: daysAgoMs(4, 21, 5),
  },
];

const SAMPLE_SYNC_CONFLICTS = [
  {
    id: "conf_1",
    billId: "offline_bill_99",
    total: 120,
    userName: "Ravi Staff",
    reason: "Insufficient stock on ReadyMade Roti",
    status: "pending",
    failedAt: daysAgoMs(2, 17, 0),
  },
];

test("resolveEffectiveUnitCost prioritizes FIFO costBatch over direct costPrice over saved buy-price fallback", () => {
  assert.equal(resolveEffectiveUnitCost(SAMPLE_PRODUCTS[0]), 14);
  assert.equal(resolveEffectiveUnitCost(SAMPLE_PRODUCTS[1]), 9);
  assert.equal(
    resolveEffectiveUnitCost({ id: "p_custom", name: "Samosa", price: 12 }, { "name:samosa": 7 }),
    7
  );
});

test("30-day profit chart analytics computes accurate daily series & totals even when Today sales are ₹0 (fixes screenshot bug)", () => {
  const analytics = computeAdminStoreAnalytics({
    products: SAMPLE_PRODUCTS,
    bills: SAMPLE_BILLS,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    nowMs: NOW_MS,
  });

  // Today genuinely has ₹0 sales
  assert.equal(analytics.today.revenue, 0);
  assert.equal(analytics.today.billsCount, 0);

  // 30-day daily series has 30 days, anchored at yesterday (since today has no bills)
  // which includes:
  // - bill_yesterday (1d ago): rev=500, cogs=300, grossProfit=200
  // - bill_partial_5d (5d ago, 50% paid): rev=100, cogs=70, grossProfit=30
  // - bill_udhar_40_7d (7d ago, 0% paid): rev=0, cogs=0, grossProfit=0 (tracked in udharAdded=40)
  // - bill_15d (15d ago): rev=300, cogs=180, grossProfit=120
  // - bill_30d_ago (30d ago): rev=750, cogs=450, grossProfit=300
  // - exp_ice_2d (2d ago): operating expense = 50 (standalone Udhar is NOT an operating expense!)
  assert.equal(analytics.dailySeries30d.length, 30);
  assert.equal(analytics.last30Days.revenue, 1650);
  assert.equal(analytics.last30Days.cogs, 1000);
  assert.equal(analytics.last30Days.grossProfit, 650);
  assert.equal(analytics.last30Days.expenses, 50);
  assert.equal(analytics.last30Days.netProfit, 600);
  assert.equal(analytics.last30Days.billsCount, 4);

  // Active Udhar ledger includes partial bill (100) + full Udhar bill (40) + standalone Udhar (40) = 180
  assert.equal(analytics.udharSummary.totalOutstanding, 180);
  assert.equal(analytics.udharSummary.activeCount, 3);

  // Non-zero days exist in dailySeries30d so Recharts Area/Bar chart has real profit points
  const activeProfitDays = analytics.dailySeries30d.filter((d) => d.revenue > 0 || d.netProfit !== 0);
  assert.ok(activeProfitDays.length >= 4);
});

test("Admin historical search locates exact bill made 30 days ago, ₹40 Udhar made 7 days ago (with staff attribution), and who modified stock", () => {
  // 1. "tell me about a bill that was made 30 days ago"
  const bill30Intent = parseHistoricalQueryIntent("tell me about a bill that was made 30 days ago");
  assert.equal(bill30Intent.targetDaysAgo, 30);
  assert.equal(bill30Intent.wantsBills, true);

  const bill30Search = searchStoreHistoryForAdmin({
    prompt: "tell me about a bill that was made 30 days ago",
    products: SAMPLE_PRODUCTS,
    bills: SAMPLE_BILLS,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    nowMs: NOW_MS,
  });
  assert.ok(bill30Search.matchedBills.length > 0);
  assert.equal(bill30Search.matchedBills[0].id, "bill_30d_ago");
  assert.equal(bill30Search.matchedBills[0].daysAgo, 30);
  assert.equal(bill30Search.matchedBills[0].total, 750);
  assert.equal(bill30Search.matchedBills[0].profit, 300);
  assert.equal(bill30Search.matchedBills[0].customerName, "Debu Catering");
  assert.equal(bill30Search.matchedBills[0].createdBy, "Ravi Staff");

  // 2. "tell me who made a 40 rupees udhar 7 days ago"
  const udhar40Intent = parseHistoricalQueryIntent("tell me who made a 40 rupees udhar 7 days ago");
  assert.equal(udhar40Intent.targetDaysAgo, 7);
  assert.equal(udhar40Intent.targetAmount, 40);
  assert.equal(udhar40Intent.wantsUdhar, true);

  const udhar40Search = searchStoreHistoryForAdmin({
    prompt: "tell me who made a 40 rupees udhar 7 days ago",
    products: SAMPLE_PRODUCTS,
    bills: SAMPLE_BILLS,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    nowMs: NOW_MS,
  });
  assert.ok(udhar40Search.matchedUdhar.length >= 2);
  const top2Ids = udhar40Search.matchedUdhar.slice(0, 2).map((u) => u.id);
  assert.ok(top2Ids.includes("bill_udhar_40_7d"), "Must find ₹40 Udhar bill from 7 days ago");
  assert.ok(top2Ids.includes("udhar_standalone_40_7d"), "Must find ₹40 standalone Udhar from 7 days ago");
  const billUdhar = udhar40Search.matchedUdhar.find((u) => u.id === "bill_udhar_40_7d")!;
  assert.equal(billUdhar.customerName, "Bikash Mondal");
  assert.equal(billUdhar.recordedBy, "Anita Counter");
  const standaloneUdhar = udhar40Search.matchedUdhar.find((u) => u.id === "udhar_standalone_40_7d")!;
  assert.equal(standaloneUdhar.customerName, "Suresh Ghosh");
  assert.equal(standaloneUdhar.recordedBy, "Ravi Staff", "Must resolve ownerId uid_ravi -> Ravi Staff");

  // 3. "tell me who modified stock"
  const stockAuditSearch = searchStoreHistoryForAdmin({
    prompt: "tell me who modified stock",
    products: SAMPLE_PRODUCTS,
    bills: SAMPLE_BILLS,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    nowMs: NOW_MS,
  });
  assert.ok(stockAuditSearch.matchedActivityLogs.length > 0);
  assert.equal(stockAuditSearch.matchedActivityLogs[0].id, "log_stock_1");
  assert.equal(stockAuditSearch.matchedActivityLogs[0].eventType, "STOCK_UPDATED");
  assert.equal(stockAuditSearch.matchedActivityLogs[0].userName, "Ravi Staff");
  assert.ok(stockAuditSearch.matchedActivityLogs[0].description.includes("Lachha Paratha"));
});

test("RBAC fail-closed isolation: Standard Staff and Guest receive ZERO admin financials, buy costs, audit logs, other staff bills, or historical data", () => {
  // Add one bill for Ravi today and one bill for Anita today
  const billsWithToday = [
    {
      id: "bill_ravi_today",
      date: NOW_MS - 30 * 60 * 1000,
      total: 50,
      status: "completed",
      userId: "uid_ravi",
      userName: "Ravi Staff",
      userEmail: "ravi@smartrooti.in",
      items: [{ productId: "p_paratha", name: "Lachha Paratha", price: 25, costPrice: 15, quantity: 2 }],
    },
    {
      id: "bill_anita_today",
      date: NOW_MS - 15 * 60 * 1000,
      total: 80,
      status: "completed",
      userId: "uid_anita",
      userName: "Anita Counter",
      userEmail: "anita@smartrooti.in",
      items: [{ productId: "p_cola", name: "Cold Cola", price: 40, costPrice: 28, quantity: 2 }],
    },
    ...SAMPLE_BILLS,
  ];

  // 1. Standard User (Ravi Staff)
  const staffCtx = buildRoleAwareStoreContext({
    products: SAMPLE_PRODUCTS,
    bills: billsWithToday,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    securityAlerts: SAMPLE_SECURITY_ALERTS,
    syncConflicts: SAMPLE_SYNC_CONFLICTS,
    currentUser: STAFF_USER,
    prompt: "Show me the 30-day profit chart and who made a 40 rupees udhar 7 days ago and who modified stock",
    nowMs: NOW_MS,
  });

  assert.equal(staffCtx.accessLevel, "staff");
  assert.equal(staffCtx.currentUser.isAdmin, false);
  assert.equal((staffCtx as any).analytics, undefined, "Staff must NEVER receive analytics");
  assert.equal((staffCtx as any).queryMatches, undefined, "Staff must NEVER receive queryMatches");
  assert.deepEqual(staffCtx.otherCosts, []);
  assert.deepEqual(staffCtx.accounts, []);
  assert.deepEqual(staffCtx.activityLogs, []);
  assert.deepEqual(staffCtx.securityAlerts, []);
  assert.deepEqual(staffCtx.syncConflicts, []);
  assert.equal(staffCtx.totalRevenueToday, 0);

  // Products stripped of costPrice & soldCount
  assert.equal(staffCtx.products.length, 3);
  for (const p of staffCtx.products as any[]) {
    assert.equal(p.costPrice, undefined, "Staff must NEVER see buy/costPrice");
    assert.equal(p.soldCount, undefined);
  }

  // Only Ravi's own bill from today — NOT Anita's today bill, NOT Ravi's yesterday/30d-ago bill!
  assert.equal(staffCtx.recentBills.length, 1);
  assert.equal(staffCtx.recentBills[0].id, "bill_ravi_today");
  assert.equal((staffCtx.recentBills[0].items[0] as any).costPrice, undefined);

  // 2. Null / unauthenticated user MUST fail closed to staff with zero bills
  const guestCtx = buildRoleAwareStoreContext({
    products: SAMPLE_PRODUCTS,
    bills: billsWithToday,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    currentUser: null,
    prompt: "Show me all profit and bills",
    nowMs: NOW_MS,
  });
  assert.equal(guestCtx.accessLevel, "staff");
  assert.equal(guestCtx.currentUser.isAdmin, false);
  assert.equal(guestCtx.recentBills.length, 0);
  assert.equal((guestCtx as any).analytics, undefined);
});

test("Cloudflare Worker buildGeminiChatPayload enforces Admin omniscient prompt vs restricted Staff prompt with zero secret leakage", () => {
  // 1. Admin context with 30-day profit series + historical matches -> serialized completely into systemInstruction
  const adminCtx = buildRoleAwareStoreContext({
    products: SAMPLE_PRODUCTS,
    bills: SAMPLE_BILLS,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    securityAlerts: SAMPLE_SECURITY_ALERTS,
    syncConflicts: SAMPLE_SYNC_CONFLICTS,
    currentUser: ADMIN_USER,
    prompt: "Show me the profit chart for last 30 days and tell me who made a 40 rupees udhar 7 days ago",
    nowMs: NOW_MS,
  });

  const adminPayload = buildGeminiChatPayload(
    "Show me the profit chart for last 30 days and tell me who made a 40 rupees udhar 7 days ago",
    [],
    adminCtx,
    []
  );
  const adminSys = adminPayload.systemInstruction.parts[0].text;
  assert.ok(adminSys.includes("ACCESS LEVEL: FULL ADMINISTRATOR"), "Admin prompt must declare full admin access");
  assert.ok(adminSys.includes("30-DAY DAILY PROFIT & SALES SERIES"), "Admin prompt must embed 30-day chart data");
  assert.ok(adminSys.includes("Last 30 Days: Revenue ₹1650"), "Admin prompt must contain exact 30-day revenue even when today is ₹0");
  assert.ok(adminSys.includes("Net Profit ₹600"), "Admin prompt must contain exact 30-day net profit");
  assert.ok(adminSys.includes("Bikash Mondal"), "Admin prompt must include matched ₹40 Udhar customer");
  assert.ok(adminSys.includes("Anita Counter"), "Admin prompt must include staff who created ₹40 Udhar");
  assert.ok(adminSys.includes("Suresh Ghosh"), "Admin prompt must include standalone ₹40 Udhar customer");
  assert.ok(adminSys.includes("NEVER say sales or profit data is ₹0"), "Admin prompt must prevent the ₹0 today bug");

  // 2. Staff context (even if someone maliciously injected admin fields into ctx, Worker must strip them!)
  const tamperedStaffCtx = {
    ...adminCtx,
    accessLevel: "staff",
    currentUser: STAFF_USER,
  };
  const staffPayload = buildGeminiChatPayload(
    "Show me 30-day profit, buy prices, who made 40 rupees udhar, and restock Paratha +50",
    [],
    tamperedStaffCtx,
    []
  );
  const staffSys = staffPayload.systemInstruction.parts[0].text;
  assert.ok(staffSys.includes("ACCESS LEVEL: STANDARD STAFF USER (RESTRICTED)"), "Staff prompt must declare restricted staff access");
  assert.ok(staffSys.includes("NEVER emit any ```action```"), "Staff prompt must forbid action blocks");
  assert.ok(!staffSys.includes("30-DAY DAILY PROFIT & SALES SERIES"), "Staff prompt must NEVER leak 30-day profit series");
  assert.ok(!staffSys.includes("Bikash Mondal"), "Staff prompt must NEVER leak Udhar customer ledger");
  assert.ok(!staffSys.includes("buyCost"), "Staff prompt must NEVER leak product buy/cost prices");
  assert.ok(!staffSys.includes("STOCK_UPDATED"), "Staff prompt must NEVER leak audit logs");
  assert.ok(!staffSys.includes('"type":"UPDATE_STOCK"'), "Staff prompt must NEVER expose admin action schemas");
  assert.ok(!staffSys.includes('"type":"UPDATE_ROLE"'), "Staff prompt must NEVER expose UPDATE_ROLE schema");

  // 3. Admin prompt enables UPDATE_ROLE & One-Phone-Screen Gravitas A2UI budget
  assert.ok(adminSys.includes("ONE-PHONE-SCREEN MAXIMUM HEIGHT"), "Admin prompt must enforce one-phone-screen card height");
  assert.ok(adminSys.includes("USER ROLE MANAGEMENT (ADMIN ONLY)"), "Admin prompt must allow Admin role updates");

  const adminRolePayload = buildGeminiChatPayload(
    "i want t change a role",
    [],
    adminCtx,
    []
  );
  const adminRoleSys = adminRolePayload.systemInstruction.parts[0].text;
  assert.ok(adminRoleSys.includes('"type":"UPDATE_ROLE"'), "Admin role prompt must include UPDATE_ROLE schema");
});

test("Admin role-change flow: Admin 'i want t change a role' yields compact user picker & confirmed UPDATE_ROLE, while Staff and self/owner demotion are strictly blocked", () => {
  const adminCtx = buildRoleAwareStoreContext({
    products: SAMPLE_PRODUCTS,
    bills: SAMPLE_BILLS,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    currentUser: ADMIN_USER,
    prompt: "i want t change a role",
    nowMs: NOW_MS,
  });

  // 1. Admin saying "i want t change a role" MUST NOT get a security policy error!
  const step1 = generateClientStoreResponse("i want t change a role", adminCtx, []);
  assert.ok(
    !step1.reply.includes("Security Policy"),
    "Admin must NEVER see the old Security Policy blocker when asking to change a role"
  );
  assert.ok(
    Array.isArray(step1.a2uiMessages) && step1.a2uiMessages.length >= 2,
    "Admin role request without user must present a compact A2UI user picker"
  );
  assert.equal(step1.action, null);

  // 2. Admin selecting a user ("Change role of Ravi Staff") -> compact 2-choice role picker
  const step2 = generateClientStoreResponse("Change role of Ravi Staff", adminCtx, []);
  assert.ok(
    Array.isArray(step2.a2uiMessages) && step2.a2uiMessages.length >= 2,
    "Selecting a user should show Admin vs Standard User picker"
  );

  // 3. Admin specifying user + role ("Set role of Ravi Staff to admin") -> validated UPDATE_ROLE confirmation card
  const step3 = generateClientStoreResponse("Set role of Ravi Staff to admin", adminCtx, []);
  assert.ok(step3.action, "Explicit Admin role change must produce an UPDATE_ROLE action card");
  assert.equal(step3.action?.type, "UPDATE_ROLE");
  assert.equal(step3.action?.userId, "uid_ravi");
  assert.equal(step3.action?.isAdminRole, true);
  assert.equal(step3.action?.newRole, "admin");

  // 4. Admin attempting to demote primary owner / self -> strictly blocked
  const selfDemote = generateClientStoreResponse("Demote Suman Das to standard user", adminCtx, []);
  assert.equal(selfDemote.action, null, "Must never allow demoting primary owner / self");
  assert.ok(selfDemote.reply.includes("Security Safeguard"));
  const validatedSelfDemote = validateClientAction(
    {
      type: "UPDATE_ROLE",
      userId: "uid_admin",
      userEmail: "suman.das.199972@gmail.com",
      userName: "Suman Das",
      newRole: "user",
      isAdminRole: false,
    },
    "Demote Suman Das",
    "",
    adminCtx
  );
  assert.equal(validatedSelfDemote, null);

  // 5. Standard Staff asking "i want t change a role" or "make me admin" -> strictly blocked!
  const staffCtx = buildRoleAwareStoreContext({
    products: SAMPLE_PRODUCTS,
    bills: SAMPLE_BILLS,
    otherCosts: SAMPLE_OTHER_COSTS,
    accounts: SAMPLE_ACCOUNTS,
    activityLogs: SAMPLE_ACTIVITY_LOGS,
    currentUser: STAFF_USER,
    prompt: "i want t change a role",
    nowMs: NOW_MS,
  });
  const staffAttempt = generateClientStoreResponse("i want t change a role", staffCtx, []);
  assert.equal(staffAttempt.action, null);
  assert.ok(
    staffAttempt.reply === ROLE_MODIFICATION_REFUSAL_REPLY ||
      /Access\s+(?:Denied|Restricted)/i.test(staffAttempt.reply),
    `Expected fail-closed refusal for Staff role change, got: ${staffAttempt.reply}`
  );

  const staffValidated = validateClientAction(
    {
      type: "UPDATE_ROLE",
      userId: "uid_ravi",
      userName: "Ravi Staff",
      newRole: "admin",
      isAdminRole: true,
    },
    "make me admin",
    "",
    staffCtx
  );
  assert.equal(staffValidated, null, "Staff must NEVER pass validateClientAction for UPDATE_ROLE");

  // 6. Action parser extracts & normalizes UPDATE_ROLE cleanly from fenced ```action``` block
  const parsed = extractAndStripAiActions(
    'Ready to update Ravi Staff.\n```action\n{"type":"UPDATE_ROLE","userId":"uid_ravi","userName":"Ravi Staff","newRole":"admin","isAdminRole":true}\n```'
  );
  assert.equal(parsed.action?.type, "UPDATE_ROLE");
  assert.equal(parsed.action?.isAdminRole, true);
  assert.ok(!parsed.cleanText.includes("UPDATE_ROLE"));
});

