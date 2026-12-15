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
  const mentionsUdhar = /\b(udhar|udhaar|baki|credit|due|borrow)\b/i.test(lower);
  const isMutation =
    /\b(add|record|log|create|set|put|make|delete|remove|clear|mark\s+paid)\b/i.test(lower) &&
    !/\b(who|last|latest|recent|show|check|tell|details|made)\b/i.test(lower);
  return mentionsUdhar && !isMutation;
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
  options: { surfaceId?: string } = {}
): A2uiEnvelope[] {
  const surfaceId = options.surfaceId || "buzz_add_product_dialog";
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
            name: "",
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

  // 2. Lookup queries like "Who made the last udhaar?" -> let AI decide autonomously!
  if (isUdharLookupPrompt(cleanPrompt)) {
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

  // 3c. Generic Add New Product Dialog ("I need to add a new product", "add a product" with NO name/number)
  const wantsGenericAddProductDialog =
    !hasNumberInPrompt &&
    !mentionedProduct &&
    /^\s*(?:i\s+(?:need|want)\s+to\s+|please\s+|can\s+you\s+|let'?s\s+)?(?:add|create)\s+(?:a\s+)?(?:new\s+)?(?:product|item)\s*[.!?]?\s*$/i.test(
      cleanPrompt
    );

  if (wantsGenericAddProductDialog) {
    if (hasInteractiveMutationForm(existingA2ui, ["add_product", "create_product"])) {
      return undefined;
    }
    return buildAddProductDialogA2ui({ surfaceId: `${surfaceId}_add_product` });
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
