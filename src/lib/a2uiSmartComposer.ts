/**
 * Buzz AI Smart Adaptive A2UI Composer
 *
 * Pure, decoupled, unit-tested module implementing Buzz POS's adaptive A2UI policy:
 *
 * 1. INTERACTIVE ACTION DIALOGS (Show A2UI when really necessary — saves manual typing):
 *    When a permanent Admin asks to perform a store mutation without supplying all parameters
 *    (e.g. "I need to add stock", "update price", "add an expense", "add a new product"),
 *    composes a compact, one-phone-screen interactive A2UI v0.9 dialog Card using real store
 *    products so the user can pick & submit directly without typing names/fields manually.
 *
 * 2. FULL-MONTH (30-DAY) ANALYTICS & CHARTS (Always cover at least the full 30-day month):
 *    When an Admin asks for a profit/revenue/sales chart or 30-day/monthly visualization:
 *    - If the LLM emitted a Chart with truncated/sample points (<15 pts), automatically
 *      hydrates all 30 real daily points from `analytics.dailySeries30d`.
 *    - If the LLM omitted A2UI completely, composes a sleek 2x2 KPI Grid + full 30-day
 *      Recharts Area Chart + "View Daily Breakdown" Modal Table.
 *
 * 3. LOOKUP / DETAIL QUERIES (e.g. "Who made the last udhaar?"):
 *    Intentionally returns `undefined` so the AI chooses autonomously between clean plain
 *    text OR its own compact A2UI detail Card with the saved udhaar fields.
 *
 * 4. SIMPLE Q&A / GREETINGS / STAFF USERS:
 *    Returns `undefined` (plain text only; fail-closed RBAC for non-admin staff).
 */

import {
  BUZZ_A2UI_CATALOG_ID,
  BUZZ_A2UI_PROTOCOL_VERSION,
  normalizeA2uiEnvelopes,
  type A2uiEnvelope,
} from "./a2uiProtocol";
import type { AdminStoreAnalytics, DailyAnalyticsPoint } from "./buzzAiStoreIntelligence";

export interface SmartA2uiProductLike {
  id?: string;
  name: string;
  price?: number;
  costPrice?: number;
  stock?: number;
  category?: string;
}

export interface SmartA2uiStoreContextLike {
  accessLevel?: "admin" | "staff" | string;
  products?: SmartA2uiProductLike[];
  analytics?: AdminStoreAnalytics;
  currentUser?: {
    isAdmin?: boolean;
    isSuperAdmin?: boolean;
  } | null;
}

export interface ComposeSmartA2uiInput {
  prompt: string;
  replyText: string;
  storeContext?: SmartA2uiStoreContextLike;
  existingA2ui?: readonly A2uiEnvelope[];
  effectiveAction?: unknown;
  isRealAdmin: boolean;
  surfaceId?: string;
}

function formatInr(amount: number): string {
  const rounded = Math.round((Number(amount) || 0) * 100) / 100;
  const sign = rounded < 0 ? "-" : "";
  return `${sign}₹${Math.abs(rounded).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function is30DayOrMonthlyChartPrompt(prompt: string): boolean {
  const lower = String(prompt || "").toLowerCase();
  if (!lower) return false;
  const asksVisual =
    /\b(chart|charts|graph|graphs|plot|visual|visualize|visualise|curve|sparkline|trend\s+chart|line\s+chart|bar\s+chart|area\s+chart)\b/i.test(
      lower
    ) ||
    /\b(dashboard|breakdown\s+chart|profit\s+trend|sales\s+trend|revenue\s+trend)\b/i.test(lower);
  const asksStoreMetric =
    /\b(profit|profits|net\s+profit|gross\s+profit|margin|revenue|sales?|income|earning|earnings|expense|expenses|30\s*days?|last\s+month|this\s+month|monthly|full\s+month|whole\s+month|daily)\b/i.test(
      lower
    );
  return asksVisual && asksStoreMetric;
}

export function isUdharLookupPrompt(prompt: string): boolean {
  const lower = String(prompt || "").toLowerCase();
  if (!lower) return false;
  const mentionsUdhar = /\b(udhar|udhaar|baki|baaki|credit|due|dues|borrow|borrowed)\b/i.test(lower);
  const isMutation =
    /\b(add|record|log|create|set|put|delete|remove|clear|mark\s+paid)\b/i.test(lower) &&
    !/\b(who|last|lastly|latest|recent|recently|show|check|tell|details|made)\b/i.test(lower);
  return mentionsUdhar && !isMutation;
}

/**
 * Fail-closed guard preventing hallucinated or stale-history POS mutation action cards
 * (like a phantom "Stock Adjustment: Matarsuti Kachori -2") from ever attaching to
 * read-only lookup / analytics / udhaar questions.
 */
export function isSpuriousActionOnReadOnlyPrompt(
  actionType: string | undefined | null,
  prompt: string
): boolean {
  const type = String(actionType || "").trim().toUpperCase();
  const clean = String(prompt || "").trim();
  if (!type || !clean) return false;
  const lower = clean.toLowerCase();

  // Strip read-only "who added / who updated / who deleted / who made" audit phrasings before testing for imperative verbs
  const withoutWhoAudit = lower.replace(
    /\bwho\s+(?:has\s+|had\s+)?(?:made|added|updated|modified|changed|edited|deleted|removed|restocked|created|logged|recorded|billed|sold)\b/gi,
    "who_audit"
  );

  const hasExplicitImperativeVerb =
    /\b(?:add|create|insert|update|set|change|edit|adjust|increase|decrease|reduce|deduct|remove|delete|void|cancel|purge|wipe|clear|refill|restock|record|log|promote|demote|barao|komao)\b/i.test(
      withoutWhoAudit
    ) || /(?:যোগ|বাড়া|বাড়া|কমা|ডিলিট|মুছ|আপডেট|जोड़|बढ़ा|घटा|हटा|डिलीट|अपडेट)/i.test(clean);

  const isReadOnlyQuestion =
    /\b(?:who_audit|who\s+(?:is|was|did|has|took|borrowed|owes)|tell\s+me\s+who|show\s+me|what\s+(?:is|was|are|were)|how\s+(?:much|many)|recent\s+udhar|last\s+udhar|lastly|latest\s+udhar|profit\s+chart|sales\s+chart|revenue\s+chart)\b/i.test(
      withoutWhoAudit
    ) || isUdharLookupPrompt(clean) || is30DayOrMonthlyChartPrompt(clean);

  if (isReadOnlyQuestion && !hasExplicitImperativeVerb) {
    return true;
  }

  // Extra hard guard for UPDATE_STOCK: never allow a stock adjustment card unless the prompt
  // actually mentions stock/inventory/restock/quantity/digits or an explicit stock-mutation verb.
  if (type === "UPDATE_STOCK") {
    const hasStockOrQtyCue =
      /\d/.test(clean) ||
      /\b(?:stock|stocks|inventory|unit|units|qty|quantity|restock|refill|sold\s*out|out\s+of\s+stock|add|increase|reduce|decrease|deduct|remove|set|update|change|adjust|barao|komao)\b/i.test(
        withoutWhoAudit
      ) ||
      /(?:স্টক|যোগ|বাড়া|বাড়া|কমা|स्टॉक|जोड़|घटा)/i.test(clean);
    if (!hasStockOrQtyCue) {
      return true;
    }
  }

  return false;
}

function findMentionedProduct(
  prompt: string,
  products: readonly SmartA2uiProductLike[]
): SmartA2uiProductLike | undefined {
  const lower = String(prompt || "").toLowerCase();
  if (!lower || products.length === 0) return undefined;
  const byLen = [...products].sort((a, b) => (b.name?.length || 0) - (a.name?.length || 0));
  return (
    byLen.find((p) => p.name && lower.includes(p.name.toLowerCase())) ||
    byLen.find((p) => {
      if (!p.name) return false;
      const tokens = p.name
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !["fresh", "frozen", "cold", "drink", "drinks"].includes(t));
      return tokens.some((t) => lower.includes(t));
    })
  );
}

/**
 * Builds a compact, one-phone-screen interactive A2UI v0.9 "Add Stock" dialog Card
 * using real catalog products (sorted lowest stock first) so the admin never has to
 * manually type product names or go through multi-turn Q&A.
 */
export function buildAddStockDialogA2ui(
  products: readonly SmartA2uiProductLike[],
  options: { surfaceId?: string; preselectedProductName?: string } = {}
): A2uiEnvelope[] {
  const surfaceId = options.surfaceId || "buzz_add_stock_dialog";
  const sorted = [...products]
    .filter((p) => p && String(p.name || "").trim().length > 0)
    .sort((a, b) => (Number(a.stock) || 0) - (Number(b.stock) || 0))
    .slice(0, 40);

  if (sorted.length === 0) return [];

  const preselected =
    (options.preselectedProductName &&
      sorted.find(
        (p) => p.name.toLowerCase() === options.preselectedProductName!.toLowerCase()
      )?.name) ||
    sorted[0].name;

  const pickerOptions = sorted.map((p) => ({
    label: p.name,
    value: p.name,
    hint: `${Math.max(0, Number(p.stock) || 0)} in stock${p.category ? ` · ${p.category}` : ""}`,
  }));

  const raw: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId,
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId,
        components: [
          {
            id: "root",
            component: "Card",
            kicker: "INVENTORY",
            title: "Add Stock",
            subtitle: "Pick a product and enter units to add",
            icon: "package",
            tone: "emerald",
            child: "col",
          },
          {
            id: "col",
            component: "Column",
            children: ["prod_pick", "qty_input", "submit_btn"],
          },
          {
            id: "prod_pick",
            component: "ChoicePicker",
            label: "Product",
            variant: "mutuallyExclusive",
            filterable: pickerOptions.length > 5,
            options: pickerOptions,
            value: { path: "/form/product" },
          },
          {
            id: "qty_input",
            component: "TextField",
            label: "Units to add",
            variant: "number",
            value: { path: "/form/quantity" },
          },
          {
            id: "submit_btn_txt",
            component: "Text",
            text: "Add Stock",
          },
          {
            id: "submit_btn",
            component: "Button",
            child: "submit_btn_txt",
            variant: "primary",
            tone: "emerald",
            fullWidth: true,
            action: {
              event: {
                name: "update_stock",
                context: {
                  product: { path: "/form/product" },
                  quantity: { path: "/form/quantity" },
                },
              },
            },
          },
        ],
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateDataModel: {
        surfaceId,
        value: {
          form: {
            product: [preselected],
            quantity: "25",
          },
        },
      },
    },
  ];

  return normalizeA2uiEnvelopes(raw, surfaceId);
}

/**
 * Builds a compact interactive A2UI v0.9 "Update Price" dialog Card.
 */
export function buildUpdatePriceDialogA2ui(
  products: readonly SmartA2uiProductLike[],
  options: { surfaceId?: string; preselectedProductName?: string } = {}
): A2uiEnvelope[] {
  const surfaceId = options.surfaceId || "buzz_update_price_dialog";
  const list = [...products]
    .filter((p) => p && String(p.name || "").trim().length > 0)
    .slice(0, 40);
  if (list.length === 0) return [];

  const matched =
    (options.preselectedProductName &&
      list.find(
        (p) => p.name.toLowerCase() === options.preselectedProductName!.toLowerCase()
      )) ||
    list[0];

  const pickerOptions = list.map((p) => ({
    label: p.name,
    value: p.name,
    hint: `Now ${formatInr(Number(p.price) || 0)}`,
  }));

  const raw: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId,
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId,
        components: [
          {
            id: "root",
            component: "Card",
            kicker: "PRICING",
            title: "Update Selling Price",
            subtitle: "Choose a product and set its new price",
            icon: "tag",
            tone: "indigo",
            child: "col",
          },
          {
            id: "col",
            component: "Column",
            children: ["prod_pick", "price_input", "submit_btn"],
          },
          {
            id: "prod_pick",
            component: "ChoicePicker",
            label: "Product",
            variant: "mutuallyExclusive",
            filterable: pickerOptions.length > 5,
            options: pickerOptions,
            value: { path: "/form/product" },
          },
          {
            id: "price_input",
            component: "TextField",
            label: "New selling price (₹)",
            variant: "number",
            value: { path: "/form/newPrice" },
          },
          {
            id: "submit_btn_txt",
            component: "Text",
            text: "Update Price",
          },
          {
            id: "submit_btn",
            component: "Button",
            child: "submit_btn_txt",
            variant: "primary",
            tone: "indigo",
            fullWidth: true,
            action: {
              event: {
                name: "update_price",
                context: {
                  product: { path: "/form/product" },
                  newPrice: { path: "/form/newPrice" },
                },
              },
            },
          },
        ],
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateDataModel: {
        surfaceId,
        value: {
          form: {
            product: [matched.name],
            newPrice: String(Number(matched.price) || ""),
          },
        },
      },
    },
  ];

  return normalizeA2uiEnvelopes(raw, surfaceId);
}

/**
 * Builds a compact interactive A2UI v0.9 "Add New Product" dialog Card.
 */
export function buildAddProductDialogA2ui(
  options: { surfaceId?: string; preselectedName?: string } = {}
): A2uiEnvelope[] {
  const surfaceId = options.surfaceId || "buzz_add_product_dialog";
  const initialName = String(options.preselectedName || "").trim();
  const raw: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId,
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId,
        components: [
          {
            id: "root",
            component: "Card",
            kicker: "CATALOG",
            title: "Add New Product",
            subtitle: "Fill in details to add directly to inventory",
            icon: "package",
            tone: "indigo",
            child: "col",
          },
          {
            id: "col",
            component: "Column",
            children: ["name_input", "nums_grid", "cat_pick", "submit_btn"],
          },
          {
            id: "name_input",
            component: "TextField",
            label: "Product name",
            variant: "shortText",
            value: { path: "/form/name" },
          },
          {
            id: "nums_grid",
            component: "Grid",
            columns: 2,
            gap: "sm",
            children: ["price_input", "stock_input"],
          },
          {
            id: "price_input",
            component: "TextField",
            label: "Price (₹)",
            variant: "number",
            value: { path: "/form/price" },
          },
          {
            id: "stock_input",
            component: "TextField",
            label: "Initial stock",
            variant: "number",
            value: { path: "/form/stock" },
          },
          {
            id: "cat_pick",
            component: "ChoicePicker",
            label: "Category",
            variant: "mutuallyExclusive",
            options: [
              { label: "Fresh", value: "fresh" },
              { label: "Frozen", value: "frozen" },
              { label: "Cold Drinks", value: "cold drinks" },
            ],
            value: { path: "/form/category" },
          },
          {
            id: "submit_btn_txt",
            component: "Text",
            text: "Add Product",
          },
          {
            id: "submit_btn",
            component: "Button",
            child: "submit_btn_txt",
            variant: "primary",
            tone: "indigo",
            fullWidth: true,
            action: {
              event: {
                name: "add_product",
                context: {
                  name: { path: "/form/name" },
                  price: { path: "/form/price" },
                  stock: { path: "/form/stock" },
                  category: { path: "/form/category" },
                },
              },
            },
          },
        ],
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateDataModel: {
        surfaceId,
        value: {
          form: {
            name: initialName,
            price: "",
            stock: "25",
            category: ["fresh"],
          },
        },
      },
    },
  ];

  return normalizeA2uiEnvelopes(raw, surfaceId);
}

/**
 * Builds a compact interactive A2UI v0.9 "Record Expense / Udhar" dialog Card.
 */
export function buildAddExpenseDialogA2ui(
  options: { surfaceId?: string; defaultCategory?: "expense" | "borrow" | "due" | "other" } = {}
): A2uiEnvelope[] {
  const surfaceId = options.surfaceId || "buzz_add_expense_dialog";
  const defaultCategory = options.defaultCategory || "expense";
  const raw: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId,
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId,
        components: [
          {
            id: "root",
            component: "Card",
            kicker: "OTHER COSTS",
            title: defaultCategory === "borrow" ? "Record Udhar Entry" : "Record Expense / Udhar",
            subtitle: "Enter title or customer name and amount",
            icon: "expense",
            tone: "amber",
            child: "col",
          },
          {
            id: "col",
            component: "Column",
            children: ["title_input", "amt_input", "cat_pick", "submit_btn"],
          },
          {
            id: "title_input",
            component: "TextField",
            label: "Title or Customer Name",
            variant: "shortText",
            value: { path: "/form/title" },
          },
          {
            id: "amt_input",
            component: "TextField",
            label: "Amount (₹)",
            variant: "number",
            value: { path: "/form/amount" },
          },
          {
            id: "cat_pick",
            component: "ChoicePicker",
            label: "Category",
            variant: "mutuallyExclusive",
            options: [
              { label: "Expense", value: "expense" },
              { label: "Udhar", value: "borrow" },
              { label: "Due", value: "due" },
            ],
            value: { path: "/form/category" },
          },
          {
            id: "submit_btn_txt",
            component: "Text",
            text: "Save Entry",
          },
          {
            id: "submit_btn",
            component: "Button",
            child: "submit_btn_txt",
            variant: "primary",
            tone: "amber",
            fullWidth: true,
            action: {
              event: {
                name: "add_expense",
                context: {
                  title: { path: "/form/title" },
                  amount: { path: "/form/amount" },
                  category: { path: "/form/category" },
                },
              },
            },
          },
        ],
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateDataModel: {
        surfaceId,
        value: {
          form: {
            title: "",
            amount: "",
            category: [defaultCategory],
          },
        },
      },
    },
  ];

  return normalizeA2uiEnvelopes(raw, surfaceId);
}

/**
 * Builds a complete, one-phone-screen A2UI v0.9 30-Day Profit & Sales Chart Card
 * covering ALL 30 calendar days (`analytics.dailySeries30d`) with KPI summary
 * and a Modal trigger for inspecting the full daily table.
 */
export function build30DayProfitChartA2ui(
  analytics: AdminStoreAnalytics,
  options: { surfaceId?: string; prompt?: string } = {}
): A2uiEnvelope[] {
  const surfaceId = options.surfaceId || "buzz_30d_profit_chart";
  const series: DailyAnalyticsPoint[] = Array.isArray(analytics.dailySeries30d)
    ? analytics.dailySeries30d
    : [];
  if (series.length === 0) return [];

  const firstLabel = series[0]?.label || series[0]?.date || "";
  const lastLabel = series[series.length - 1]?.label || analytics.anchorDateIso;
  const activeDays = series.filter((d) => d.billsCount > 0 || d.revenue > 0 || d.expenses > 0);
  const peakDay = activeDays.reduce<DailyAnalyticsPoint | null>(
    (best, d) => (!best || d.netProfit > best.netProfit ? d : best),
    null
  );

  const lowerPrompt = String(options.prompt || "").toLowerCase();
  const wantsBar = /\bbar\s+chart\b/i.test(lowerPrompt);
  const wantsLine = /\bline\s+chart\b/i.test(lowerPrompt);
  const chartType = wantsBar ? "bar" : wantsLine ? "line" : "area";

  const chartData = series.map((d) => ({
    day: d.label,
    netProfit: Math.round(d.netProfit * 100) / 100,
    revenue: Math.round(d.revenue * 100) / 100,
  }));

  const tableRows = [...activeDays]
    .reverse()
    .slice(0, 30)
    .map((d) => ({
      day: d.label,
      bills: d.billsCount,
      revenue: Math.round(d.revenue * 100) / 100,
      profit: Math.round(d.netProfit * 100) / 100,
    }));

  const kpis = analytics.last30Days;
  const components: Array<Record<string, unknown>> = [
    {
      id: "root",
      component: "Card",
      kicker: `30-DAY ANALYTICS · ${series.length} DAYS`,
      title: "Profit & Revenue (Full Month)",
      subtitle: `${firstLabel} – ${lastLabel} · ${activeDays.length} active days`,
      icon: "sales",
      tone: "emerald",
      child: "col",
    },
    {
      id: "col",
      component: "Column",
      children: tableRows.length > 0 ? ["kpis", "profit_chart", "detail_modal"] : ["kpis", "profit_chart"],
    },
    {
      id: "kpis",
      component: "Grid",
      columns: 2,
      gap: "sm",
      children: ["k_profit", "k_rev", "k_bills", "k_peak"],
    },
    {
      id: "k_profit",
      component: "KpiCard",
      label: "30-Day Net Profit",
      value: formatInr(kpis.netProfit),
      delta: `${kpis.marginPct}% margin`,
      trend: kpis.netProfit > 0 ? "up" : "flat",
      tone: "emerald",
    },
    {
      id: "k_rev",
      component: "KpiCard",
      label: "30-Day Revenue",
      value: formatInr(kpis.revenue),
      subtitle: `COGS ${formatInr(kpis.cogs)}`,
      tone: "indigo",
    },
    {
      id: "k_bills",
      component: "KpiCard",
      label: "Bills & Expenses",
      value: `${kpis.billsCount} bills`,
      subtitle:
        kpis.expenses > 0
          ? `Exp ${formatInr(kpis.expenses)}`
          : analytics.udharSummary.totalOutstanding > 0
            ? `Udhar ${formatInr(analytics.udharSummary.totalOutstanding)}`
            : "₹0 expenses",
      tone: "neutral",
    },
    {
      id: "k_peak",
      component: "KpiCard",
      label: "Peak Profit Day",
      value: peakDay ? formatInr(peakDay.netProfit) : "₹0",
      subtitle: peakDay ? `${peakDay.label} (${peakDay.billsCount} bills)` : "No active days",
      tone: "blue",
    },
    {
      id: "profit_chart",
      component: "Chart",
      chartType,
      title: `Daily Net Profit & Revenue (${firstLabel} – ${lastLabel})`,
      xKey: "day",
      series: [
        { key: "netProfit", label: "Net Profit", tone: "emerald" },
        { key: "revenue", label: "Revenue", tone: "indigo" },
      ],
      valuePrefix: "₹",
      height: 180,
      showLegend: true,
      showGrid: true,
      data: chartData,
    },
  ];

  if (tableRows.length > 0) {
    components.push(
      {
        id: "detail_btn_txt",
        component: "Text",
        text: `Inspect Daily Breakdown (${tableRows.length} active days)`,
      },
      {
        id: "detail_btn",
        component: "Button",
        child: "detail_btn_txt",
        variant: "default",
        fullWidth: true,
      },
      {
        id: "detail_tbl",
        component: "Table",
        columns: [
          { key: "day", label: "Date", align: "left", format: "text" },
          { key: "bills", label: "Bills", align: "right", format: "number" },
          { key: "revenue", label: "Revenue", align: "right", format: "currency" },
          { key: "profit", label: "Net Profit", align: "right", format: "currency" },
        ],
        rows: tableRows,
        sortable: true,
        searchable: tableRows.length > 8,
      },
      {
        id: "detail_modal",
        component: "Modal",
        title: `30-Day Daily Breakdown (${firstLabel} – ${lastLabel})`,
        size: "md",
        trigger: "detail_btn",
        content: "detail_tbl",
      }
    );
  }

  const raw: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId,
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId,
        components,
      },
    },
  ];

  return normalizeA2uiEnvelopes(raw, surfaceId);
}

/**
 * If the LLM emitted a 30-day Chart A2UI block with truncated/sample points (e.g. only 3–10 days),
 * hydrates the Chart's `data` array with all 30 real daily points from `analytics.dailySeries30d`.
 */
function hydratePartial30DayChartEnvelopes(
  envelopes: readonly A2uiEnvelope[],
  analytics: AdminStoreAnalytics
): A2uiEnvelope[] | null {
  const series = Array.isArray(analytics.dailySeries30d) ? analytics.dailySeries30d : [];
  if (series.length < 15) return null;

  let mutated = false;
  const next = envelopes.map((env) => {
    const updateComp = (env as unknown as Record<string, unknown>).updateComponents as
      | { surfaceId?: string; components?: Array<Record<string, unknown>> }
      | undefined;
    if (!updateComp || !Array.isArray(updateComp.components)) return env;

    const updatedComponents = updateComp.components.map((comp) => {
      if (comp.component !== "Chart") return comp;
      const existingData = Array.isArray(comp.data) ? comp.data : [];
      if (existingData.length >= 25) return comp;

      mutated = true;
      const xKey = typeof comp.xKey === "string" && comp.xKey.trim() ? comp.xKey.trim() : "day";
      const compSeries = Array.isArray(comp.series)
        ? (comp.series as Array<{ key?: string; label?: string; tone?: string }>)
        : [];
      const hasRevenueSeries = compSeries.some((s) =>
        /rev|sale/i.test(String(s.key || s.label || ""))
      );
      const hasProfitSeries = compSeries.some((s) =>
        /prof|net|margin/i.test(String(s.key || s.label || ""))
      );

      if (hasProfitSeries && hasRevenueSeries) {
        const profKey =
          compSeries.find((s) => /prof|net/i.test(String(s.key || s.label || "")))?.key ||
          "netProfit";
        const revKey =
          compSeries.find((s) => /rev|sale/i.test(String(s.key || s.label || "")))?.key ||
          "revenue";
        return {
          ...comp,
          height: 180,
          data: series.map((d) => ({
            [xKey]: d.label,
            [profKey]: Math.round(d.netProfit * 100) / 100,
            [revKey]: Math.round(d.revenue * 100) / 100,
          })),
        };
      }

      if (hasRevenueSeries && !hasProfitSeries) {
        const revKey = compSeries[0]?.key || "revenue";
        return {
          ...comp,
          height: 180,
          data: series.map((d) => ({
            [xKey]: d.label,
            [revKey]: Math.round(d.revenue * 100) / 100,
          })),
        };
      }

      const primaryKey = compSeries[0]?.key || "netProfit";
      return {
        ...comp,
        height: 180,
        data: series.map((d) => ({
          [xKey]: d.label,
          [primaryKey]: Math.round(d.netProfit * 100) / 100,
        })),
      };
    });

    return {
      ...env,
      updateComponents: {
        ...updateComp,
        components: updatedComponents,
      },
    } as A2uiEnvelope;
  });

  return mutated ? normalizeA2uiEnvelopes(next) : null;
}

/**
 * Guards against legacy backend replies that falsely claim historical transaction archives
 * are empty / 30-day profit is flat at ₹0 when real 30-day Firestore data exists.
 */
export function repairZeroHistoryAnalyticsReply(
  replyText: string,
  prompt: string,
  analytics?: AdminStoreAnalytics
): string {
  const reply = String(replyText || "").trim();
  if (!analytics || analytics.last30Days.billsCount <= 0) return reply;
  if (!is30DayOrMonthlyChartPrompt(prompt)) return reply;

  const claimsEmptyOrZeroMonth =
    /\b(?:historical\s+transaction\s+archives?\s+(?:are|is)\s+(?:currently\s+)?empty|flat\s+at\s+₹?\s*0|chart\s+(?:for\s+the\s+last\s+30\s+days\s+)?is\s+(?:currently\s+)?flat|no\s+sales\s+have\s+been\s+recorded\s+yet\s+in\s+this\s+period|haven't\s+recorded\s+any\s+sales\s+or\s+expenses\s+yet\s+this\s+month|total\s+sales\s+stand\s+at\s+₹\s*0\s+with\s+0\s+bills)\b/i.test(
      reply
    );

  if (!claimsEmptyOrZeroMonth) return reply;

  const kpis = analytics.last30Days;
  const series = analytics.dailySeries30d || [];
  const firstLabel = series[0]?.label || "";
  const lastLabel = series[series.length - 1]?.label || analytics.anchorDateIso;
  const activeDays = series.filter((d) => d.billsCount > 0 || d.revenue > 0);
  const peakDay = activeDays.reduce<DailyAnalyticsPoint | null>(
    (best, d) => (!best || d.netProfit > best.netProfit ? d : best),
    null
  );
  const topProd = analytics.topProducts30d?.[0];
  const avgActiveProfit =
    activeDays.length > 0 ? Math.round((kpis.netProfit / activeDays.length) * 100) / 100 : 0;

  const insightBullets: string[] = [
    `- **Full-Month Performance (${firstLabel} – ${lastLabel}):** ${formatInr(kpis.revenue)} revenue across **${kpis.billsCount} bills**, yielding **${formatInr(kpis.netProfit)} net profit** (**${kpis.marginPct}%** margin).`,
  ];
  if (peakDay) {
    insightBullets.push(
      `- **Peak Day:** **${peakDay.label}** led the month with **${formatInr(peakDay.netProfit)}** net profit from **${formatInr(peakDay.revenue)}** in sales (${peakDay.billsCount} bills).`
    );
  }
  insightBullets.push(
    `- **Daily Consistency:** Active across **${activeDays.length} of 30 days**, averaging **${formatInr(avgActiveProfit)}** net profit per active day.${analytics.today.billsCount === 0 ? " (Today currently has 0 bills logged so far.)" : ""}`
  );
  if (topProd) {
    insightBullets.push(
      `- **Top Profit Driver:** **${topProd.name}** generated **${formatInr(topProd.profit)}** profit (${topProd.unitsSold} units sold).`
    );
  }
  if (analytics.udharSummary.totalOutstanding > 0) {
    insightBullets.push(
      `- **Pending Udhar:** ${formatInr(analytics.udharSummary.totalOutstanding)} outstanding across ${analytics.udharSummary.activeCount} record(s).`
    );
  }

  return `Here is your full 30-day profit & revenue chart for **SmartRooti** with key insights:\n\n${insightBullets.join("\n")}`;
}

function formatReadableDateFromIso(dateIso: string): string {
  if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return dateIso || "Recent";
  const [y, m, d] = dateIso.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[(m || 1) - 1] || "Jan"} ${d}, ${y}`;
}

function formatUdharCategoryLabel(category?: string, source?: string): string {
  const c = String(category || "").trim().toLowerCase();
  if (c === "borrow" || c === "udhar" || c === "udhaar") return "Borrow (Udhar)";
  if (c === "due") return "Due";
  if (source === "bill") return "Udhar Bill";
  return c ? c.charAt(0).toUpperCase() + c.slice(1) : "Udhar";
}

function isHumanActorLabel(name?: string): boolean {
  const n = String(name || "").trim();
  if (!n) return false;
  return !/^user\s*\([a-z0-9_-]+\)$/i.test(n) && n.toLowerCase() !== "staff";
}

/**
 * Builds a sleek, compact A2UI v0.9 detail Card for the MOST RECENT Udhar record,
 * displaying every saved field entered when that udhar was created, plus a Modal Table
 * to inspect earlier recent udhar entries without overflowing one phone screen.
 */
export function buildLatestUdharDetailCardA2ui(
  analytics: AdminStoreAnalytics,
  options: { surfaceId?: string } = {}
): A2uiEnvelope[] {
  const records = Array.isArray(analytics?.udharSummary?.records)
    ? analytics.udharSummary.records
    : [];
  if (records.length === 0) return [];

  const surfaceId = options.surfaceId || "buzz_latest_udhar_card";
  const latest = records[0];
  const dateLabel = formatReadableDateFromIso(latest.dateIso);
  const daysAgoLabel =
    latest.daysAgo === 0 ? "Today" : latest.daysAgo === 1 ? "Yesterday" : `${latest.daysAgo} days ago`;
  const categoryLabel = formatUdharCategoryLabel(latest.category, latest.source);

  const metricRows: Array<Record<string, unknown>> = [
    {
      id: "m_amount",
      component: "MetricRow",
      label: "Udhar Amount",
      value: formatInr(latest.amount),
      tone: "amber",
    },
    {
      id: "m_category",
      component: "MetricRow",
      label: "Type",
      value: categoryLabel,
      tone: "neutral",
    },
    {
      id: "m_date",
      component: "MetricRow",
      label: "Date",
      value: latest.timeStr ? `${dateLabel} · ${latest.timeStr}` : dateLabel,
      tone: "neutral",
    },
  ];

  if (latest.customerPhone) {
    metricRows.push({
      id: "m_phone",
      component: "MetricRow",
      label: "Phone",
      value: latest.customerPhone,
      tone: "blue",
    });
  }
  if (latest.billTotal && latest.billTotal > 0) {
    metricRows.push({
      id: "m_bill",
      component: "MetricRow",
      label: "Bill Total / Paid",
      value: `${formatInr(latest.billTotal)} · Paid ${formatInr(latest.paidAmount || 0)}`,
      tone: "indigo",
    });
  }
  if (latest.itemsSummary) {
    metricRows.push({
      id: "m_items",
      component: "MetricRow",
      label: "Items",
      value: latest.itemsSummary,
      tone: "neutral",
    });
  }
  if (latest.note) {
    metricRows.push({
      id: "m_note",
      component: "MetricRow",
      label: "Note",
      value: latest.note,
      tone: "neutral",
    });
  }
  if (isHumanActorLabel(latest.recordedBy)) {
    metricRows.push({
      id: "m_by",
      component: "MetricRow",
      label: "Recorded By",
      value: latest.recordedBy,
      tone: "neutral",
    });
  }

  const colChildren: string[] = metricRows.map((m) => String(m.id));
  const components: Array<Record<string, unknown>> = [
    {
      id: "root",
      component: "Card",
      kicker: "MOST RECENT UDHAR",
      title: latest.customerName,
      subtitle: `${dateLabel} · ${daysAgoLabel}`,
      icon: "receipt",
      tone: "amber",
      child: "col",
    },
    {
      id: "col",
      component: "Column",
      children: colChildren,
    },
    ...metricRows,
  ];

  if (records.length > 1) {
    colChildren.push("all_udhar_modal");
    const tableRows = records.slice(0, 20).map((r) => ({
      customer: r.customerName,
      type: formatUdharCategoryLabel(r.category, r.source),
      date: formatReadableDateFromIso(r.dateIso),
      amount: Math.round(r.amount * 100) / 100,
    }));
    components.push(
      {
        id: "all_udhar_btn_txt",
        component: "Text",
        text: `View All Recent Udhar (${records.length} · ${formatInr(analytics.udharSummary.totalOutstanding)})`,
      },
      {
        id: "all_udhar_btn",
        component: "Button",
        child: "all_udhar_btn_txt",
        variant: "default",
        fullWidth: true,
      },
      {
        id: "all_udhar_tbl",
        component: "Table",
        columns: [
          { key: "customer", label: "Customer", align: "left", format: "text" },
          { key: "type", label: "Type", align: "left", format: "badge" },
          { key: "date", label: "Date", align: "left", format: "text" },
          { key: "amount", label: "Amount", align: "right", format: "currency" },
        ],
        rows: tableRows,
        sortable: true,
        searchable: tableRows.length > 6,
      },
      {
        id: "all_udhar_modal",
        component: "Modal",
        title: `Recent Udhar Ledger (${records.length} records)`,
        size: "md",
        trigger: "all_udhar_btn",
        content: "all_udhar_tbl",
      }
    );
  }

  const raw: A2uiEnvelope[] = [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId,
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId,
        components,
      },
    },
  ];

  return normalizeA2uiEnvelopes(raw, surfaceId);
}

/**
 * Guards against vague or chatty Udhar lookup replies (e.g. "Madhu Kaka and Pradip Da have been
 * keeping a little running tab!") that fail to identify WHO made the MOST RECENT udhar along with
 * their exact saved amount & date.
 */
export function repairVagueUdharReply(
  replyText: string,
  prompt: string,
  analytics?: AdminStoreAnalytics
): string {
  const reply = String(replyText || "").trim();
  if (!analytics || !isUdharLookupPrompt(prompt)) return reply;
  const records = Array.isArray(analytics.udharSummary?.records)
    ? analytics.udharSummary.records
    : [];
  if (records.length === 0) return reply;

  const latest = records[0];
  const lowerReply = reply.toLowerCase();
  const hasLatestName =
    latest.customerName.length > 0 && lowerReply.includes(latest.customerName.toLowerCase());
  const amtInt = String(Math.round(latest.amount));
  const hasLatestAmount =
    new RegExp(`(?:₹|rs\\.?|inr|\\s|^)${amtInt}(?:\\.\\d+)?\\b`, "i").test(reply);
  const looksFluffy = /\b(running\s+tab|keeping\s+a\s+(?:little\s+)?tab|how\s+can\s+i\s+help\s+you\s+manage)\b/i.test(
    reply
  );

  // If the AI already clearly stated the most recent customer + amount without fluff, keep its prose!
  if (hasLatestName && hasLatestAmount && !looksFluffy) {
    return reply;
  }

  const dateLabel = formatReadableDateFromIso(latest.dateIso);
  const daysAgoLabel =
    latest.daysAgo === 0 ? "today" : latest.daysAgo === 1 ? "yesterday" : `${latest.daysAgo} days ago`;
  const catLabel = formatUdharCategoryLabel(latest.category, latest.source);

  const extraBits: string[] = [];
  if (latest.customerPhone) extraBits.push(`Phone: ${latest.customerPhone}`);
  if (latest.billTotal && latest.billTotal > 0) {
    extraBits.push(`Bill: ${formatInr(latest.billTotal)} (Paid: ${formatInr(latest.paidAmount || 0)})`);
  }
  if (latest.itemsSummary) extraBits.push(`Items: ${latest.itemsSummary}`);
  if (latest.note) extraBits.push(`Note: ${latest.note}`);
  if (isHumanActorLabel(latest.recordedBy)) extraBits.push(`Recorded by: ${latest.recordedBy}`);

  const detailSuffix = extraBits.length > 0 ? ` (${extraBits.join(" · ")})` : "";
  const lines: string[] = [
    `The most recent udhar was made by **${latest.customerName}** for **${formatInr(latest.amount)}** (**${catLabel}**) on **${dateLabel}** (${daysAgoLabel})${detailSuffix}.`,
  ];

  if (records.length > 1) {
    const prev = records[1];
    lines.push(
      `Before that, **${prev.customerName}** had **${formatInr(prev.amount)}** (${formatUdharCategoryLabel(prev.category, prev.source)}) on **${formatReadableDateFromIso(prev.dateIso)}** (${records.length} total active records · ${formatInr(analytics.udharSummary.totalOutstanding)} outstanding).`
    );
  }

  return lines.join("\n\n");
}

function hasInteractiveMutationForm(
  envelopes: readonly A2uiEnvelope[] | undefined,
  actionNames: readonly string[]
): boolean {
  if (!Array.isArray(envelopes) || envelopes.length === 0) return false;
  const targets = new Set(actionNames.map((n) => n.toLowerCase()));
  return envelopes.some((env) => {
    const updateComp = (env as unknown as Record<string, unknown>).updateComponents as
      | { components?: Array<Record<string, unknown>> }
      | undefined;
    if (!updateComp || !Array.isArray(updateComp.components)) return false;
    return updateComp.components.some((c) => {
      if (c.component !== "Button") return false;
      const evtName = String(
        (c.action as { event?: { name?: string } } | undefined)?.event?.name || ""
      )
        .trim()
        .toLowerCase();
      return targets.has(evtName);
    });
  });
}

/**
 * Decides & composes adaptive A2UI envelopes for a completed Buzz AI turn.
 *
 * Returns:
 * - Upgraded / hydrated A2UI envelopes when a 30-day chart had truncated points
 * - A compact interactive A2UI dialog Card when an Admin asked to add stock / update price /
 *   add a new product / log an expense without providing all fields (so they don't type manually)
 * - A full 30-day Profit Chart Card when an Admin asked for a monthly/30-day profit chart and
 *   the model omitted A2UI
 * - `undefined` when A2UI is unnecessary OR when the AI should choose autonomously
 *   (e.g. "Who made the last udhaar?", simple Q&A, greetings).
 */
export function composeSmartA2uiForTurn(
  input: ComposeSmartA2uiInput
): A2uiEnvelope[] | undefined {
  const {
    prompt,
    replyText,
    storeContext,
    existingA2ui,
    effectiveAction,
    isRealAdmin,
    surfaceId = "buzz_smart_ui",
  } = input;

  // Fail-closed: staff users never get admin analytics charts or store mutation dialogs
  if (!isRealAdmin) return undefined;

  // Never emit A2UI alongside an already-validated POS confirmation action card
  if (effectiveAction) return undefined;

  const cleanPrompt = String(prompt || "").trim();
  const pLower = cleanPrompt.toLowerCase();
  if (!cleanPrompt) return undefined;

  // Never override on refusals
  if (/\b(access\s+denied|not\s+authorized|permission\s+denied|cannot\s+modify)\b/i.test(replyText)) {
    return undefined;
  }

  const analytics = storeContext?.analytics;
  const products = Array.isArray(storeContext?.products) ? storeContext!.products! : [];
  const hasExisting = Array.isArray(existingA2ui) && existingA2ui.length > 0;

  // 1. Full-Month (30-Day) Profit / Sales Chart
  if (is30DayOrMonthlyChartPrompt(cleanPrompt) && analytics && analytics.dailySeries30d.length > 0) {
    if (hasExisting) {
      const hydrated = hydratePartial30DayChartEnvelopes(existingA2ui!, analytics);
      return hydrated || undefined;
    }
    return build30DayProfitChartA2ui(analytics, {
      surfaceId: `${surfaceId}_chart30d`,
      prompt: cleanPrompt,
    });
  }

  // 2. Lookup queries like "Who made the last udhaar?" / "tell me who made the recent udhar"
  //    - If the AI already designed its own custom Udhaar A2UI Card -> preserve it untouched.
  //    - If user explicitly requested plain text only -> return undefined.
  //    - Otherwise -> emit a sleek compact Most Recent Udhar detail Card showing all saved fields!
  if (isUdharLookupPrompt(cleanPrompt)) {
    if (hasExisting) return undefined;
    if (/\b(plain\s+text|no\s+card|text\s+only|without\s+card)\b/i.test(pLower)) {
      return undefined;
    }
    if (analytics && analytics.udharSummary.records.length > 0) {
      return buildLatestUdharDetailCardA2ui(analytics, {
        surfaceId: `${surfaceId}_latest_udhar`,
      });
    }
    return undefined;
  }

  // 3. Interactive Store Action Dialogs (show ONLY when genuinely helpful so user doesn't type manually)
  const hasNumberInPrompt = /\d/.test(cleanPrompt);
  const mentionedProduct = findMentionedProduct(cleanPrompt, products);

  // 3a. Add / Restock Stock Dialog ("I need to add stock", "add stock", "restock", "add stock to Luchi")
  const wantsAddStockDialog =
    products.length > 0 &&
    !hasNumberInPrompt &&
    (/\b(?:need\s+to\s+(?:add|update|increase|refill|restock)\s+stock|want\s+to\s+(?:add|update|increase|refill|restock)\s+stock|(?:add|increase|refill|update)\s+(?:more\s+)?stock|restock(?:\s+(?:items?|products?|inventory|stock))?)\b/i.test(
      pLower
    ) ||
      /(?:স্টক\s*(?:যোগ|অ্যাড|বাড়া|বাড়া|আপডেট)|स्टॉक\s*(?:जोड़|ऐड|बढ़ा|अपडेट))/i.test(
        cleanPrompt
      )) &&
    !/\b(who|history|audit|log|logs|check|how\s+much|how\s+many|what\s+is|show\s+me|list|low\s+stock\s+report|out\s+of\s+stock\s+list)\b/i.test(
      pLower
    );

  if (wantsAddStockDialog) {
    if (hasInteractiveMutationForm(existingA2ui, ["update_stock", "add_stock", "restock", "submit_restock"])) {
      return undefined;
    }
    return buildAddStockDialogA2ui(products, {
      surfaceId: `${surfaceId}_add_stock`,
      preselectedProductName: mentionedProduct?.name,
    });
  }

  // 3b. Update Price Dialog ("I need to update a price", "change price", "update price of Luchi")
  const wantsUpdatePriceDialog =
    products.length > 0 &&
    !hasNumberInPrompt &&
    /\b(?:need\s+to\s+(?:update|change|edit|set)\s+(?:a\s+|the\s+)?price|want\s+to\s+(?:update|change|edit|set)\s+(?:a\s+|the\s+)?price|(?:update|change|edit)\s+(?:a\s+|the\s+)?price)\b/i.test(
      pLower
    ) &&
    !/\b(who|history|audit|log|what\s+is|how\s+much)\b/i.test(pLower);

  if (wantsUpdatePriceDialog) {
    if (hasInteractiveMutationForm(existingA2ui, ["update_price", "change_price", "set_price"])) {
      return undefined;
    }
    return buildUpdatePriceDialogA2ui(products, {
      surfaceId: `${surfaceId}_update_price`,
      preselectedProductName: mentionedProduct?.name,
    });
  }

  // 3c. Generic or Named Incomplete Add New Product Dialog ("I need to add a new product", "Add ghop ghop")
  const wantsGenericAddProductDialog =
    !hasNumberInPrompt &&
    !mentionedProduct &&
    /^\s*(?:i\s+(?:need|want)\s+to\s+|please\s+|can\s+you\s+|let'?s\s+)?(?:add|create)\s+(?:a\s+)?(?:new\s+)?(?:product|item)\s*[.!?]?\s*$/i.test(
      cleanPrompt
    );

  const namedNewProductMatch =
    !hasExisting &&
    !hasNumberInPrompt &&
    !mentionedProduct &&
    !/\b(stock|price|expense|cost|udhar|udhaar|borrow|due|bill|role|admin|staff|category|fresh|frozen|cold\s*drinks?)\b/i.test(
      pLower
    )
      ? cleanPrompt.match(
          /^\s*(?:please\s+|can\s+you\s+)?(?:add|create)\s+(?:(?:a|an)\s+)?(?:new\s+(?:product|item)\s+(?:called|named)\s+)?["']?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,40})["']?\s*[.!?]?\s*$/i
        )
      : null;

  const extractedNewProductName = namedNewProductMatch?.[1]?.trim() || "";
  const isBlockedGenericPhrase = /^(?:a|an|the|new|product|item|products|items|some|more|it|this|that)$/i.test(
    extractedNewProductName
  );
  const replyAsksProductDetails =
    /\b(?:selling\s+price|initial\s+stock|category|what\s+price|which\s+category|how\s+much)\b/i.test(
      replyText
    );

  if (wantsGenericAddProductDialog || (extractedNewProductName && !isBlockedGenericPhrase && replyAsksProductDetails)) {
    if (hasInteractiveMutationForm(existingA2ui, ["add_product", "create_product", "choose_category", "choose_price", "choose_stock", "pick_option"])) {
      return undefined;
    }
    const prettyPrefill =
      extractedNewProductName && extractedNewProductName === extractedNewProductName.toLowerCase()
        ? extractedNewProductName.replace(/\b\w/g, (c) => c.toUpperCase())
        : extractedNewProductName;
    return buildAddProductDialogA2ui({
      surfaceId: `${surfaceId}_add_product`,
      ...(prettyPrefill ? { preselectedName: prettyPrefill } : {}),
    });
  }

  // 3d. Generic Add Expense / Udhar Dialog ("I need to add an expense", "record an expense", "add udhar")
  const wantsAddExpenseDialog =
    !hasNumberInPrompt &&
    /\b(?:need\s+to\s+(?:add|record|log)\s+(?:an?\s+)?(?:expense|cost|udhar|udhaar)|want\s+to\s+(?:add|record|log)\s+(?:an?\s+)?(?:expense|cost|udhar|udhaar)|(?:add|record|log)\s+(?:an?\s+)?(?:new\s+)?(?:expense|other\s+cost|udhar|udhaar))\b/i.test(
      pLower
    ) &&
    !/\b(who|last|latest|show|list|how\s+much|total)\b/i.test(pLower);

  if (wantsAddExpenseDialog) {
    if (hasInteractiveMutationForm(existingA2ui, ["add_expense", "log_expense", "record_expense"])) {
      return undefined;
    }
    const isUdharEntry = /\b(udhar|udhaar|borrow)\b/i.test(pLower);
    return buildAddExpenseDialogA2ui({
      surfaceId: `${surfaceId}_add_expense`,
      defaultCategory: isUdharEntry ? "borrow" : "expense",
    });
  }

  // If the AI emitted its own valid A2UI for any other case, preserve it untouched
  if (hasExisting) return undefined;

  return undefined;
}
