import test from "node:test";
import assert from "node:assert/strict";
import {
  build30DayProfitChartA2ui,
  buildAddExpenseDialogA2ui,
  buildAddProductDialogA2ui,
  buildAddStockDialogA2ui,
  buildLatestUdharDetailCardA2ui,
  buildUpdatePriceDialogA2ui,
  composeSmartA2uiForTurn,
  is30DayOrMonthlyChartPrompt,
  isSpuriousActionOnReadOnlyPrompt,
  isUdharLookupPrompt,
  repairVagueUdharReply,
  repairZeroHistoryAnalyticsReply,
  type SmartA2uiProductLike,
} from "./a2uiSmartComposer";
import {
  buildEdgeAnalyticsPromptBridge,
  computeAdminStoreAnalytics,
  type AdminStoreAnalytics,
} from "./buzzAiStoreIntelligence";
import {
  BUZZ_A2UI_CATALOG_ID,
  BUZZ_A2UI_PROTOCOL_VERSION,
  classifyAndValidateA2uiAction,
  type A2uiEnvelope,
} from "./a2uiProtocol";

const SAMPLE_PRODUCTS: SmartA2uiProductLike[] = [
  { id: "p1", name: "ReadyMade Roti", price: 50, costPrice: 35, stock: 10, category: "fresh" },
  { id: "p2", name: "Dalpuri", price: 40, costPrice: 28, stock: 40, category: "fresh" },
  { id: "p3", name: "Luchi", price: 30, costPrice: 20, stock: 4, category: "fresh" },
  { id: "p4", name: "Laccha Paratha", price: 60, costPrice: 42, stock: 18, category: "frozen" },
];

function buildSampleAnalytics(): AdminStoreAnalytics {
  // Anchor at 2026-12-14 12:00 local time
  const anchorMs = new Date(2026, 11, 14, 12, 0, 0).getTime();
  const dayMs = 24 * 60 * 60 * 1000;

  // Create bills spread across the last 30 days (including 14 distinct days, 0 today)
  const bills: Array<Record<string, unknown>> = [];
  for (let d = 1; d <= 14; d++) {
    const ts = anchorMs - d * dayMs;
    bills.push({
      id: `b-${d}`,
      total: 1000 + d * 100,
      timestamp: ts,
      items: [
        {
          productId: "p1",
          name: "ReadyMade Roti",
          price: 50,
          quantity: 10 + d,
        },
        {
          productId: "p3",
          name: "Luchi",
          price: 30,
          quantity: 10,
        },
      ],
      paymentMethod: "cash",
      createdBy: "Susuman",
    });
  }

  // Udhar / Other cost records (including two on the same day with different timestamps)
  const otherCosts = [
    {
      id: "c1",
      title: "madhu kaka",
      amount: 40,
      category: "borrow",
      customerPhone: "9830011223",
      note: "Morning roti udhar",
      timestamp: new Date(2026, 11, 10, 9, 15, 0).getTime(),
      recordedBy: "Susuman",
    },
    {
      id: "c2",
      title: "PRADIP DA NAGENDRANAGAR",
      amount: 20,
      category: "due",
      customerPhone: "9830099887",
      note: "Balance due",
      timestamp: new Date(2026, 11, 7, 17, 30, 0).getTime(),
      recordedBy: "Susuman",
    },
    {
      id: "c3",
      title: "Ramesh Da",
      amount: 75,
      category: "borrow",
      customerPhone: "9000012345",
      note: "Evening udhar (newest)",
      timestamp: new Date(2026, 11, 10, 19, 45, 0).getTime(),
      recordedBy: "Susuman",
    },
  ];

  return computeAdminStoreAnalytics({
    products: SAMPLE_PRODUCTS,
    bills,
    otherCosts,
    accounts: [],
    nowMs: anchorMs,
  });
}

function getComponents(envelopes: readonly A2uiEnvelope[]): Array<Record<string, unknown>> {
  const update = envelopes.find(
    (e) => Boolean((e as unknown as Record<string, unknown>).updateComponents)
  ) as { updateComponents?: { components?: Array<Record<string, unknown>> } } | undefined;
  return update?.updateComponents?.components || [];
}

test("build30DayProfitChartA2ui produces a full 30-day Chart with 2x2 KPIs and Modal Table", () => {
  const analytics = buildSampleAnalytics();
  assert.equal(analytics.dailySeries30d.length, 30);

  const envs = build30DayProfitChartA2ui(analytics, {
    prompt: "Show me the profit chart for the last 30 days with key insights",
  });
  assert.ok(envs.length >= 2);

  const comps = getComponents(envs);
  const chart = comps.find((c) => c.component === "Chart");
  assert.ok(chart, "Expected a Chart component");
  assert.equal(chart.chartType, "area");
  assert.ok(Array.isArray(chart.data), "Expected chart.data array");
  assert.equal(chart.data.length, 30, "Chart must cover all 30 calendar days");

  const kpis = comps.filter((c) => c.component === "KpiCard");
  assert.equal(kpis.length, 4, "Expected 4 KpiCards in a 2x2 grid");

  const modal = comps.find((c) => c.component === "Modal");
  const table = comps.find((c) => c.component === "Table");
  assert.ok(modal, "Expected Modal for inspecting daily breakdown");
  assert.ok(table, "Expected Table inside daily breakdown Modal");
});

test("composeSmartA2uiForTurn hydrates truncated LLM 30-day chart to all 30 real days", () => {
  const analytics = buildSampleAnalytics();
  const truncatedFromLlm: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: { surfaceId: "llm_chart", catalogId: BUZZ_A2UI_CATALOG_ID },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: "llm_chart",
        components: [
          {
            id: "root",
            component: "Card",
            title: "30-Day Profit",
            child: "ch",
          },
          {
            id: "ch",
            component: "Chart",
            chartType: "line",
            xKey: "day",
            series: [{ key: "netProfit", label: "Net Profit", tone: "emerald" }],
            data: [
              { day: "Dec 1", netProfit: 100 },
              { day: "Dec 2", netProfit: 200 },
              { day: "Dec 3", netProfit: 150 },
            ],
          },
        ],
      },
    },
  ];

  const upgraded = composeSmartA2uiForTurn({
    prompt: "Show me the profit chart for the last 30 days with key insights",
    replyText: "Here is your 30-day profit chart.",
    storeContext: { accessLevel: "admin", products: SAMPLE_PRODUCTS, analytics },
    existingA2ui: truncatedFromLlm,
    isRealAdmin: true,
  });

  assert.ok(upgraded && upgraded.length >= 2, "Expected hydrated envelopes");
  const chart = getComponents(upgraded).find((c) => c.component === "Chart");
  assert.ok(chart && Array.isArray(chart.data));
  assert.equal(chart.data.length, 30, "Truncated 3-day chart must be upgraded to all 30 real days");
});

test("composeSmartA2uiForTurn builds interactive Add Stock dialog sorted lowest-stock-first and validates through A2UI router", () => {
  const analytics = buildSampleAnalytics();
  const envs = composeSmartA2uiForTurn({
    prompt: "I need to add stock",
    replyText: "Select a product and quantity below to add stock.",
    storeContext: { accessLevel: "admin", products: SAMPLE_PRODUCTS, analytics },
    isRealAdmin: true,
  });

  assert.ok(envs && envs.length === 3, "Expected createSurface + updateComponents + updateDataModel");
  const comps = getComponents(envs);
  const picker = comps.find((c) => c.component === "ChoicePicker") as {
    options?: Array<{ label: string; value: string }>;
  };
  assert.ok(picker && Array.isArray(picker.options));
  // Luchi has stock=4 (lowest), so it must appear first
  assert.equal(picker.options[0].value, "Luchi");

  const btn = comps.find((c) => c.component === "Button") as {
    action?: { event?: { name?: string } };
  };
  assert.equal(btn?.action?.event?.name, "update_stock");

  // Simulate submitting the Add Stock form through classifyAndValidateA2uiAction
  const routedAdmin = classifyAndValidateA2uiAction(
    {
      name: "update_stock",
      surfaceId: "buzz_smart_ui_add_stock",
      sourceComponentId: "submit_btn",
      context: { product: ["Luchi"], quantity: "25" },
    },
    {
      isRealAdmin: true,
      storeContext: { products: SAMPLE_PRODUCTS },
    }
  );
  assert.equal(routedAdmin.kind, "pos_mutation");
  if (routedAdmin.kind === "pos_mutation") {
    assert.equal(routedAdmin.action.type, "UPDATE_STOCK");
    assert.equal(routedAdmin.action.productName, "Luchi");
    assert.equal(routedAdmin.action.currentStock, 4);
    assert.equal(routedAdmin.action.newStock, 29);
    assert.equal(routedAdmin.action.quantityChange, 25);
  }

  // Enforces 10,000 stock cap
  const routedOverCap = classifyAndValidateA2uiAction(
    {
      name: "update_stock",
      surfaceId: "buzz_smart_ui_add_stock",
      sourceComponentId: "submit_btn",
      context: { product: ["Luchi"], quantity: "15000" },
    },
    {
      isRealAdmin: true,
      storeContext: { products: SAMPLE_PRODUCTS },
    }
  );
  assert.equal(routedOverCap.kind, "blocked");

  // Fail-closed for Staff
  const routedStaff = classifyAndValidateA2uiAction(
    {
      name: "update_stock",
      surfaceId: "buzz_smart_ui_add_stock",
      sourceComponentId: "submit_btn",
      context: { product: ["Luchi"], quantity: "25" },
    },
    {
      isRealAdmin: false,
      storeContext: { products: SAMPLE_PRODUCTS },
    }
  );
  assert.equal(routedStaff.kind, "blocked");
});

test("composeSmartA2uiForTurn builds Update Price, Add Product, and Add Expense dialogs when fields are missing", () => {
  const analytics = buildSampleAnalytics();
  const ctx = { accessLevel: "admin", products: SAMPLE_PRODUCTS, analytics };

  const priceEnvs = composeSmartA2uiForTurn({
    prompt: "I want to update price of Luchi",
    replyText: "Choose the new price below.",
    storeContext: ctx,
    isRealAdmin: true,
  });
  assert.ok(priceEnvs && priceEnvs.length === 3);
  const priceBtn = getComponents(priceEnvs).find((c) => c.component === "Button") as {
    action?: { event?: { name?: string } };
  };
  assert.equal(priceBtn?.action?.event?.name, "update_price");

  const productEnvs = composeSmartA2uiForTurn({
    prompt: "I need to add a new product",
    replyText: "Enter the product details below.",
    storeContext: ctx,
    isRealAdmin: true,
  });
  assert.ok(productEnvs && productEnvs.length === 3);
  const productBtn = getComponents(productEnvs).find((c) => c.component === "Button") as {
    action?: { event?: { name?: string } };
  };
  assert.equal(productBtn?.action?.event?.name, "add_product");

  const expenseEnvs = composeSmartA2uiForTurn({
    prompt: "I need to record an udhaar",
    replyText: "Enter the udhaar details below.",
    storeContext: ctx,
    isRealAdmin: true,
  });
  assert.ok(expenseEnvs && expenseEnvs.length === 3);
  const expenseBtn = getComponents(expenseEnvs).find((c) => c.component === "Button") as {
    action?: { event?: { name?: string } };
  };
  assert.equal(expenseBtn?.action?.event?.name, "add_expense");

  // Direct builders also produce valid envelopes
  assert.ok(buildAddStockDialogA2ui(SAMPLE_PRODUCTS).length === 3);
  assert.ok(buildUpdatePriceDialogA2ui(SAMPLE_PRODUCTS).length === 3);
  assert.ok(buildAddProductDialogA2ui().length === 3);
  assert.ok(buildAddExpenseDialogA2ui({ defaultCategory: "borrow" }).length === 3);
});

test("composeSmartA2uiForTurn renders Most Recent Udhar detail Card (with all saved fields + Modal) when AI omitted A2UI, preserves AI custom card, and respects plain-text-only requests", () => {
  const analytics = buildSampleAnalytics();
  const ctx = { accessLevel: "admin", products: SAMPLE_PRODUCTS, analytics };

  assert.equal(isUdharLookupPrompt("Who made the last udhaar?"), true);
  assert.equal(isUdharLookupPrompt("tell me who made the recent udhar"), true);
  assert.equal(is30DayOrMonthlyChartPrompt("Who made the last udhaar?"), false);

  // Case 1: AI replied without A2UI -> renders sleek MOST RECENT UDHAR detail Card with all saved fields + Modal
  const udharCard = composeSmartA2uiForTurn({
    prompt: "tell me who made the recent udhar",
    replyText: "Ramesh Da made the last udhaar of ₹75 on Dec 10, 2026.",
    storeContext: ctx,
    isRealAdmin: true,
  });
  assert.ok(udharCard && udharCard.length >= 2, "Expected Most Recent Udhar A2UI detail Card");
  const cardComps = getComponents(udharCard);
  const rootCard = cardComps.find((c) => c.id === "root") as { kicker?: string; title?: string };
  assert.equal(rootCard?.kicker, "MOST RECENT UDHAR");
  assert.equal(rootCard?.title, "Ramesh Da");
  const rows = cardComps.filter((c) => c.component === "MetricRow") as Array<{
    label?: string;
    value?: string;
  }>;
  assert.ok(rows.some((r) => r.label === "Udhar Amount" && r.value === "₹75"));
  assert.ok(rows.some((r) => r.label === "Phone" && r.value === "9000012345"));
  assert.ok(rows.some((r) => r.label === "Note" && r.value === "Evening udhar (newest)"));
  assert.ok(cardComps.some((c) => c.component === "Modal"), "Expected Modal for all recent udhar records");
  assert.ok(buildLatestUdharDetailCardA2ui(analytics).length >= 2);

  // Case 2: AI chose to render its own Udhaar detail Card -> composer returns undefined so existing AI card is preserved untouched
  const aiCustomCard: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: { surfaceId: "last_udhar_card", catalogId: BUZZ_A2UI_CATALOG_ID },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: "last_udhar_card",
        components: [
          { id: "root", component: "Card", title: "Ramesh Da", child: "m1" },
          { id: "m1", component: "MetricRow", label: "Amount", value: "₹75" },
        ],
      },
    },
  ];
  const cardChoice = composeSmartA2uiForTurn({
    prompt: "Who made the last udhaar?",
    replyText: "Here are the latest udhaar details:",
    storeContext: ctx,
    existingA2ui: aiCustomCard,
    isRealAdmin: true,
  });
  assert.equal(cardChoice, undefined);

  // Case 3: Explicit plain text only -> returns undefined
  assert.equal(
    composeSmartA2uiForTurn({
      prompt: "Who made the last udhaar in plain text only?",
      replyText: "Ramesh Da (₹75).",
      storeContext: ctx,
      isRealAdmin: true,
    }),
    undefined
  );
});

test("reproduces screenshot bug: blocks phantom Stock Adjustment on 'tell me who made the recent udhar' and repairs vague Udhar reply", () => {
  const analytics = buildSampleAnalytics();
  const prompt = "tell me who made the recent udhar";

  // 1. Hard intent guard strictly blocks phantom UPDATE_STOCK / DELETE_PRODUCT / ADD_EXPENSE on read-only Udhar lookups
  assert.equal(isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", prompt), true);
  assert.equal(isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", "who made the last udhaar?"), true);
  assert.equal(isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", "who modified stock yesterday?"), true);
  assert.equal(isSpuriousActionOnReadOnlyPrompt("DELETE_PRODUCT", prompt), true);

  // Real stock mutations and multi-turn wizard replies MUST still pass through
  assert.equal(isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", "remove 2 Matarsuti Kachori"), false);
  assert.equal(isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", "add 25 stock to Luchi"), false);
  assert.equal(isSpuriousActionOnReadOnlyPrompt("UPDATE_STOCK", "25"), false);
  assert.equal(isSpuriousActionOnReadOnlyPrompt("ADD_PRODUCT", "Put cat in frozen category"), false);

  // 2. Vague chatty reply ("keeping a little running tab!") is repaired to state MOST RECENT customer + exact amount & date FIRST
  const vagueReply =
    "Ah, it looks like Madhu Kaka and Pradip Da from Nagendranagar have been keeping a little running tab with us recently! How can I help you manage SmartRooti today?";
  const repaired = repairVagueUdharReply(vagueReply, prompt, analytics);
  assert.notEqual(repaired, vagueReply);
  assert.ok(repaired.includes("Ramesh Da"), "Must name the MOST RECENT udhar customer first");
  assert.ok(repaired.includes("₹75"), "Must state exact udhar amount");
  assert.ok(repaired.includes("Dec 10, 2026"), "Must include exact date");

  // Accurate reply with latest name + amount is preserved untouched
  const accurateReply = "The most recent udhar was made by Ramesh Da for ₹75 on Dec 10, 2026.";
  assert.equal(repairVagueUdharReply(accurateReply, prompt, analytics), accurateReply);
});

test("composeSmartA2uiForTurn returns undefined for greetings, simple Q&A, and non-admin Staff (strict RBAC)", () => {
  const analytics = buildSampleAnalytics();
  const adminCtx = { accessLevel: "admin", products: SAMPLE_PRODUCTS, analytics };

  assert.equal(
    composeSmartA2uiForTurn({
      prompt: "Hi",
      replyText: "Hello! How can I help you today?",
      storeContext: adminCtx,
      isRealAdmin: true,
    }),
    undefined
  );

  assert.equal(
    composeSmartA2uiForTurn({
      prompt: "How many Luchi are left in stock?",
      replyText: "There are 4 Luchi left in stock.",
      storeContext: adminCtx,
      isRealAdmin: true,
    }),
    undefined
  );

  // Non-admin Staff MUST NEVER receive 30-day profit charts or mutation dialogs
  assert.equal(
    composeSmartA2uiForTurn({
      prompt: "Show me the profit chart for the last 30 days with key insights",
      replyText: "Access denied.",
      storeContext: adminCtx,
      isRealAdmin: false,
    }),
    undefined
  );

  assert.equal(
    composeSmartA2uiForTurn({
      prompt: "I need to add stock",
      replyText: "Only admins can update stock.",
      storeContext: adminCtx,
      isRealAdmin: false,
    }),
    undefined
  );

  // buildEdgeAnalyticsPromptBridge MUST return empty string for Staff
  const staffBridge = buildEdgeAnalyticsPromptBridge(
    "Show me the profit chart for the last 30 days",
    {
      accessLevel: "staff",
      analytics,
      currentUser: { isAdmin: false, isSuperAdmin: false },
    }
  );
  assert.equal(staffBridge, "");

  // And MUST return verified 30-day figures (<= 960 chars) for Admin
  const adminBridge = buildEdgeAnalyticsPromptBridge(
    "Show me the profit chart for the last 30 days",
    {
      accessLevel: "admin",
      analytics,
      currentUser: { isAdmin: true, isSuperAdmin: false },
    }
  );
  assert.ok(adminBridge.includes("[VERIFIED STORE DATA]"));
  assert.ok(adminBridge.includes("30d Window"));
  assert.ok(adminBridge.length <= 960);
});

test("repairZeroHistoryAnalyticsReply fixes bogus 'empty archive / flat ₹0' prose while leaving accurate replies intact", () => {
  const analytics = buildSampleAnalytics();
  const prompt = "Show me the profit chart for the last 30 days with key insights";

  const bogusReply =
    "Since today's sales stand at ₹0 and historical transaction archives are currently empty, your profit chart for the last 30 days is flat at ₹0.";
  const repaired = repairZeroHistoryAnalyticsReply(bogusReply, prompt, analytics);
  assert.notEqual(repaired, bogusReply);
  assert.ok(repaired.includes("Full-Month Performance"));
  assert.ok(repaired.includes("14 bills"));
  assert.ok(!/archives are currently empty/i.test(repaired));

  const accurateReply =
    "Over the last 30 days, SmartRooti generated ₹24,500 in revenue across 14 bills with ₹6,120 net profit.";
  assert.equal(
    repairZeroHistoryAnalyticsReply(accurateReply, prompt, analytics),
    accurateReply
  );
});

test("computeAdminStoreAnalytics sorts udharSummary.records by exact timestamp descending (same-day tie-breaking) and preserves saved fields", () => {
  const analytics = buildSampleAnalytics();
  const recs = analytics.udharSummary.records;
  assert.equal(recs.length, 3);
  // Both Ramesh Da (19:45) and madhu kaka (09:15) were on 2026-12-10; Ramesh Da MUST come first!
  assert.equal(recs[0].customerName, "Ramesh Da");
  assert.equal(recs[0].amount, 75);
  assert.equal(recs[0].category, "borrow");
  assert.equal(recs[0].customerPhone, "9000012345");
  assert.equal(recs[0].note, "Evening udhar (newest)");
  assert.ok(recs[0].timeStr && recs[0].timeStr.length > 0);
  assert.equal(recs[1].customerName, "madhu kaka");
  assert.equal(recs[2].customerName, "PRADIP DA NAGENDRANAGAR");
});

test("composeSmartA2uiForTurn upgrades legacy 2-option shorthand pickers on 'I need to add stock' to a full one-screen Add Stock Dialog", () => {
  const analytics = buildSampleAnalytics();
  const legacyShorthand = [
    {
      kicker: "STOCK MANAGEMENT",
      title: "Select Product to Restock",
      options: [{ label: "ReadyMade Roti", value: "id1" }],
      sendTemplate: "I want to add stock for {choice}",
    },
  ] as unknown as A2uiEnvelope[];

  const upgraded = composeSmartA2uiForTurn({
    prompt: "I need to add stock",
    replyText: "Which product's stock would you like to update?",
    storeContext: { accessLevel: "admin", products: SAMPLE_PRODUCTS, analytics },
    existingA2ui: legacyShorthand,
    isRealAdmin: true,
  });

  assert.ok(upgraded && upgraded.length === 3, "Expected full 3-envelope Add Stock Dialog");
  const comps = getComponents(upgraded);
  const picker = comps.find((c) => c.component === "ChoicePicker") as { options?: unknown[] };
  const btn = comps.find((c) => c.component === "Button") as {
    action?: { event?: { name?: string } };
  };
  assert.equal(picker?.options?.length, SAMPLE_PRODUCTS.length);
  assert.equal(btn?.action?.event?.name, "update_stock");
});

test("composeSmartA2uiForTurn builds a prefilled Add New Product dialog for named incomplete requests like 'Add ghop ghop' when AI omits A2UI", () => {
  const analytics = buildSampleAnalytics();
  const envs = composeSmartA2uiForTurn({
    prompt: "Add ghop ghop",
    replyText:
      "Sure! Please provide the Selling Price, Initial Stock, and Category (Fresh, Frozen, or Cold Drinks) for ghop ghop.",
    storeContext: { accessLevel: "admin", products: SAMPLE_PRODUCTS, analytics },
    isRealAdmin: true,
  });

  assert.ok(envs && envs.length === 3, "Expected prefilled 3-envelope Add New Product dialog");
  const comps = getComponents(envs);
  const btn = comps.find((c) => c.component === "Button") as {
    action?: { event?: { name?: string } };
  };
  assert.equal(btn?.action?.event?.name, "add_product");

  const dataEnv = envs.find((e) => "updateDataModel" in e) as
    | { updateDataModel?: { value?: { form?: { name?: string; category?: string[] } } } }
    | undefined;
  assert.equal(dataEnv?.updateDataModel?.value?.form?.name, "Ghop Ghop");
  assert.deepEqual(dataEnv?.updateDataModel?.value?.form?.category, ["fresh"]);
});

test("buildEdgeAnalyticsPromptBridge handles partial analytics objects missing last30Days safely without throwing", () => {
  const partialAnalytics = {
    allTime: { totalRecordedBills: 1 },
  } as unknown as AdminStoreAnalytics;

  const result = buildEdgeAnalyticsPromptBridge("Show me profit chart for last 30 days", {
    accessLevel: "admin",
    analytics: partialAnalytics,
    currentUser: { isAdmin: true, isSuperAdmin: false },
  });
  assert.equal(typeof result, "string");
});

