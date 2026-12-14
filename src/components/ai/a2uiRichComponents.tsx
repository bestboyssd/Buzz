import React, { useMemo, useState } from "react";
import { z } from "zod";
import { createComponentImplementation } from "@a2ui/react";
import { CommonSchemas } from "@a2ui/web_core/v0_9";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  Info,
  Minus,
  Search,
  TrendingDown,
  TrendingUp,
} from "lucide-react";

type ChildToken = string | { id: string; basePath?: string };

function renderChildToken(
  token: ChildToken | undefined | null,
  buildChild: (id: string, basePath?: string) => React.ReactNode
): React.ReactNode {
  if (!token) return null;
  if (typeof token === "string") {
    return buildChild(token);
  }
  if (typeof token === "object" && typeof token.id === "string") {
    return buildChild(token.id, token.basePath);
  }
  return null;
}

function renderChildList(
  tokens: unknown,
  buildChild: (id: string, basePath?: string) => React.ReactNode
): React.ReactNode {
  if (!Array.isArray(tokens)) return null;
  return tokens.map((item, idx) => {
    const token = item as ChildToken;
    const key =
      typeof token === "string"
        ? `${token}_${idx}`
        : `${token?.id || "child"}_${token?.basePath || ""}_${idx}`;
    return (
      <React.Fragment key={key}>
        {renderChildToken(token, buildChild)}
      </React.Fragment>
    );
  });
}

export const GridApi = {
  name: "Grid",
  schema: z.object({
    columns: z.union([z.number().int().min(1).max(4), z.literal("auto")]).optional().default(2),
    gap: z.enum(["sm", "md", "lg"]).optional().default("md"),
    children: CommonSchemas.ChildList,
    weight: z.number().optional(),
  }),
};

export const KpiCardApi = {
  name: "KpiCard",
  schema: z.object({
    label: CommonSchemas.DynamicString,
    value: CommonSchemas.DynamicString,
    delta: CommonSchemas.DynamicString.optional(),
    subtitle: CommonSchemas.DynamicString.optional(),
    icon: CommonSchemas.DynamicString.optional(),
    tone: z
      .enum(["neutral", "indigo", "emerald", "blue", "amber", "rose"])
      .optional()
      .default("neutral"),
    trend: z.enum(["up", "down", "flat"]).optional(),
    weight: z.number().optional(),
  }),
};

export const ProgressBarApi = {
  name: "ProgressBar",
  schema: z.object({
    label: CommonSchemas.DynamicString.optional(),
    value: CommonSchemas.DynamicNumber,
    max: z.number().positive().optional().default(100),
    valueLabel: CommonSchemas.DynamicString.optional(),
    tone: z
      .enum(["neutral", "indigo", "emerald", "blue", "amber", "rose"])
      .optional()
      .default("indigo"),
    showPercent: z.boolean().optional().default(true),
    weight: z.number().optional(),
  }),
};

export const AlertApi = {
  name: "Alert",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    message: CommonSchemas.DynamicString,
    tone: z
      .enum(["neutral", "indigo", "emerald", "blue", "amber", "rose"])
      .optional()
      .default("blue"),
    icon: CommonSchemas.DynamicString.optional(),
    weight: z.number().optional(),
  }),
};

export const AccordionApi = {
  name: "Accordion",
  schema: z.object({
    items: z
      .array(
        z.object({
          title: CommonSchemas.DynamicString,
          subtitle: CommonSchemas.DynamicString.optional(),
          badge: CommonSchemas.DynamicString.optional(),
          child: CommonSchemas.ComponentId,
          defaultOpen: z.boolean().optional(),
        })
      )
      .default([]),
    allowMultiple: z.boolean().optional().default(false),
    weight: z.number().optional(),
  }),
};

export const TableApi = {
  name: "Table",
  schema: z.object({
    title: CommonSchemas.DynamicString.optional(),
    columns: z
      .array(
        z.object({
          key: z.string(),
          label: z.string(),
          align: z.enum(["left", "center", "right"]).optional().default("left"),
          format: z
            .enum(["text", "currency", "number", "percent", "badge"])
            .optional()
            .default("text"),
        })
      )
      .default([]),
    rows: z
      .array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])))
      .default([]),
    sortable: z.boolean().optional().default(true),
    searchable: z.boolean().optional().default(false),
    emptyText: CommonSchemas.DynamicString.optional(),
    weight: z.number().optional(),
  }),
};

export function createBuzzRichComponents(
  resolveIconComponent: (
    name: unknown
  ) => React.ComponentType<{ size?: number; className?: string }>
) {
  const BuzzGrid = createComponentImplementation(GridApi, ({ props, buildChild }) => {
    const cols = props.columns ?? 2;
    const gap = props.gap ?? "sm";

    const colClass =
      cols === 1
        ? "grid-cols-1"
        : cols === 2
          ? "grid-cols-2"
          : cols === 3
            ? "grid-cols-2 sm:grid-cols-3"
            : cols === 4
              ? "grid-cols-2 sm:grid-cols-4"
              : "grid-cols-[repeat(auto-fit,minmax(136px,1fr))]";

    const gapClass = gap === "sm" ? "gap-2" : gap === "lg" ? "gap-3" : "gap-2 sm:gap-2.5";

    return (
      <div
        data-buzz-a2ui-grid={String(cols)}
        className={`grid ${colClass} ${gapClass} w-full min-w-0 max-w-full items-stretch`}
      >
        {renderChildList(props.children, buildChild)}
      </div>
    );
  });

  const BuzzKpiCard = createComponentImplementation(KpiCardApi, ({ props }) => {
    const tone = typeof props.tone === "string" ? props.tone : "neutral";
    const deltaText = typeof props.delta === "string" ? props.delta.trim() : "";
    const inferredTrend =
      props.trend ||
      (deltaText.startsWith("+")
        ? "up"
        : deltaText.startsWith("-")
          ? "down"
          : undefined);

    // Gravitas / Unslop: calm neutral surfaces; semantic color only on key figures
    const valueToneClass: Record<string, string> = {
      neutral: "text-slate-950 dark:text-white",
      indigo: "text-slate-950 dark:text-white",
      emerald: "text-emerald-700 dark:text-emerald-400",
      blue: "text-slate-950 dark:text-white",
      amber: "text-amber-700 dark:text-amber-400",
      rose: "text-rose-700 dark:text-rose-400",
    };

    return (
      <div
        data-buzz-a2ui-kpi="true"
        className="flex flex-col justify-between gap-1 rounded-xl border border-slate-200/80 dark:border-white/[0.08] bg-slate-50/65 dark:bg-white/[0.025] px-2.5 py-2 min-w-0 h-full"
      >
        <div className="flex items-center justify-between gap-1.5 min-w-0">
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-tight truncate">
            {String(props.label ?? "")}
          </span>
          {deltaText ? (
            <span
              className={`inline-flex items-center gap-0.5 text-[10.5px] font-mono font-semibold tabular-nums shrink-0 ${
                inferredTrend === "down"
                  ? "text-rose-600 dark:text-rose-400"
                  : inferredTrend === "up"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-slate-500 dark:text-slate-400"
              }`}
            >
              {inferredTrend === "up" ? (
                <TrendingUp size={10} aria-hidden="true" />
              ) : inferredTrend === "down" ? (
                <TrendingDown size={10} aria-hidden="true" />
              ) : (
                <Minus size={10} aria-hidden="true" />
              )}
              <span>{deltaText}</span>
            </span>
          ) : null}
        </div>

        <span
          className={`text-[15px] sm:text-base font-bold font-mono tabular-nums tracking-tight leading-tight [overflow-wrap:anywhere] ${
            valueToneClass[tone] || valueToneClass.neutral
          }`}
        >
          {String(props.value ?? "")}
        </span>

        {props.subtitle ? (
          <p className="text-[10.5px] text-slate-400 dark:text-slate-500 leading-tight truncate">
            {String(props.subtitle)}
          </p>
        ) : null}
      </div>
    );
  });

  const BuzzProgressBar = createComponentImplementation(ProgressBarApi, ({ props }) => {
    const rawValue = typeof props.value === "number" && Number.isFinite(props.value) ? props.value : 0;
    const max = typeof props.max === "number" && Number.isFinite(props.max) && props.max > 0 ? props.max : 100;
    const clamped = Math.max(0, Math.min(max, rawValue));
    const pct = Math.round((clamped / max) * 100);
    const tone = typeof props.tone === "string" ? props.tone : "indigo";

    const fillClasses: Record<string, string> = {
      neutral: "bg-slate-700 dark:bg-slate-200",
      indigo: "bg-indigo-600 dark:bg-indigo-400",
      emerald: "bg-emerald-600 dark:bg-emerald-400",
      blue: "bg-blue-600 dark:bg-blue-400",
      amber: "bg-amber-500 dark:bg-amber-400",
      rose: "bg-rose-600 dark:bg-rose-400",
    };

    const rightText = props.valueLabel
      ? String(props.valueLabel)
      : props.showPercent !== false
        ? `${pct}%`
        : `${clamped}/${max}`;

    return (
      <div className="flex flex-col gap-1 w-full min-w-0 py-0.5">
        <div className="flex items-center justify-between gap-2 text-[11.5px]">
          <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
            {String(props.label ?? "Progress")}
          </span>
          <span className="font-mono font-semibold tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
            {rightText}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label={String(props.label ?? "Progress")}
          aria-valuenow={clamped}
          aria-valuemin={0}
          aria-valuemax={max}
          className="w-full h-1.5 rounded-full bg-slate-200/85 dark:bg-white/[0.1] overflow-hidden"
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 ease-out ${
              fillClasses[tone] || fillClasses.indigo
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    );
  });

  const BuzzAlert = createComponentImplementation(AlertApi, ({ props }) => {
    const tone = typeof props.tone === "string" ? props.tone : "blue";

    const containerTone: Record<string, string> = {
      neutral:
        "bg-slate-50/85 dark:bg-white/[0.03] border-slate-200/80 dark:border-white/[0.09] text-slate-800 dark:text-slate-200",
      blue:
        "bg-blue-50/60 dark:bg-blue-500/[0.07] border-blue-200/75 dark:border-blue-500/20 text-blue-950 dark:text-blue-100",
      indigo:
        "bg-indigo-50/60 dark:bg-indigo-500/[0.07] border-indigo-200/75 dark:border-indigo-500/20 text-indigo-950 dark:text-indigo-100",
      emerald:
        "bg-emerald-50/60 dark:bg-emerald-500/[0.07] border-emerald-200/75 dark:border-emerald-500/20 text-emerald-950 dark:text-emerald-100",
      amber:
        "bg-amber-50/70 dark:bg-amber-500/[0.07] border-amber-200/80 dark:border-amber-500/20 text-amber-950 dark:text-amber-100",
      rose:
        "bg-rose-50/70 dark:bg-rose-500/[0.07] border-rose-200/80 dark:border-rose-500/20 text-rose-950 dark:text-rose-100",
    };

    const iconTone: Record<string, string> = {
      neutral: "text-slate-500 dark:text-slate-400",
      blue: "text-blue-600 dark:text-blue-400",
      indigo: "text-indigo-600 dark:text-indigo-400",
      emerald: "text-emerald-600 dark:text-emerald-400",
      amber: "text-amber-600 dark:text-amber-400",
      rose: "text-rose-600 dark:text-rose-400",
    };

    const DefaultIcon =
      tone === "emerald"
        ? CheckCircle2
        : tone === "amber"
          ? AlertTriangle
          : tone === "rose"
            ? AlertCircle
            : Info;
    const IconComp = props.icon ? resolveIconComponent(props.icon) : DefaultIcon;

    return (
      <div
        role={tone === "rose" || tone === "amber" ? "alert" : "status"}
        data-buzz-a2ui-alert={tone}
        className={`flex items-start gap-2 w-full min-w-0 rounded-xl border px-3 py-2 text-[12px] leading-snug ${
          containerTone[tone] || containerTone.blue
        }`}
      >
        <IconComp
          size={14}
          aria-hidden="true"
          className={`mt-0.5 shrink-0 ${iconTone[tone] || iconTone.blue}`}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          {props.title ? (
            <p className="font-semibold text-[12px] leading-snug [overflow-wrap:anywhere]">
              {String(props.title)}
            </p>
          ) : null}
          <p className="opacity-85 [overflow-wrap:anywhere]">{String(props.message ?? "")}</p>
        </div>
      </div>
    );
  });

  const BuzzAccordion = createComponentImplementation(
    AccordionApi,
    ({ props, buildChild }) => {
      const items = useMemo(
        () =>
          (Array.isArray(props.items) ? props.items : []) as Array<{
            title?: string;
            subtitle?: string;
            badge?: string;
            child?: unknown;
            defaultOpen?: boolean;
          }>,
        [props.items]
      );
      const allowMultiple = Boolean(props.allowMultiple);
      const [openIndices, setOpenIndices] = useState<number[]>(() => {
        const defaults: number[] = [];
        items.forEach((it, idx) => {
          if (it.defaultOpen) defaults.push(idx);
        });
        return defaults.length > 0 ? (allowMultiple ? defaults : [defaults[0]]) : [];
      });

      if (items.length === 0) return null;

      const toggleIndex = (idx: number) => {
        setOpenIndices((prev) => {
          const isOpen = prev.includes(idx);
          if (isOpen) return prev.filter((i) => i !== idx);
          return allowMultiple ? [...prev, idx] : [idx];
        });
      };

      return (
        <div
          data-buzz-a2ui-accordion="true"
          className="w-full min-w-0 rounded-xl border border-slate-200/85 dark:border-white/[0.09] divide-y divide-slate-200/75 dark:divide-white/[0.08] overflow-hidden bg-slate-50/50 dark:bg-white/[0.02]"
        >
          {items.map((item, idx) => {
            const isOpen = openIndices.includes(idx);
            return (
              <div key={`${String(item.title)}_${idx}`} className="w-full min-w-0">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => toggleIndex(idx)}
                  className="w-full min-h-[40px] flex items-center justify-between gap-2.5 px-3 py-2 text-left cursor-pointer hover:bg-slate-100/80 dark:hover:bg-white/[0.04] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/50"
                >
                  <div className="min-w-0 flex-1">
                    <span className="text-[12.5px] font-semibold text-slate-900 dark:text-white leading-snug block truncate">
                      {String(item.title ?? `Section ${idx + 1}`)}
                    </span>
                    {item.subtitle ? (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug truncate">
                        {String(item.subtitle)}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.badge ? (
                      <span className="text-[11px] font-mono font-medium text-slate-400 dark:text-slate-500 tabular-nums whitespace-nowrap">
                        {String(item.badge)}
                      </span>
                    ) : null}
                    <ChevronDown
                      size={14}
                      aria-hidden="true"
                      className={`text-slate-400 dark:text-slate-500 shrink-0 transition-transform duration-200 ${
                        isOpen ? "rotate-180 text-slate-700 dark:text-slate-200" : ""
                      }`}
                    />
                  </div>
                </button>
                {isOpen ? (
                  <div className="px-3 pb-2.5 pt-1.5 border-t border-slate-100 dark:border-white/[0.06] bg-white/70 dark:bg-black/15">
                    {renderChildToken(item.child as unknown as ChildToken, buildChild)}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      );
    }
  );

  const BuzzTable = createComponentImplementation(TableApi, ({ props }) => {
    const columns = useMemo(
      () =>
        (Array.isArray(props.columns) ? props.columns : []) as Array<{
          key: string;
          label: string;
          align?: "left" | "center" | "right";
          format?: "text" | "currency" | "number" | "percent" | "badge";
        }>,
      [props.columns]
    );
    const rows = useMemo(
      () =>
        (Array.isArray(props.rows) ? props.rows : []) as Array<
          Record<string, unknown>
        >,
      [props.rows]
    );
    const sortable = props.sortable !== false;
    const showSearch = Boolean(props.searchable) || rows.length > 6;

    const [query, setQuery] = useState("");
    const [sortKey, setSortKey] = useState<string | null>(null);
    const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

    const filteredAndSorted = useMemo(() => {
      let list = rows;
      if (showSearch && query.trim()) {
        const q = query.trim().toLowerCase();
        list = list.filter((row) =>
          columns.some((col) =>
            String(row[col.key] ?? "")
              .toLowerCase()
              .includes(q)
          )
        );
      }
      if (sortable && sortKey) {
        list = [...list].sort((a, b) => {
          const av = a[sortKey];
          const bv = b[sortKey];
          const an = typeof av === "number" ? av : Number(String(av ?? "").replace(/[₹,%\s]/g, ""));
          const bn = typeof bv === "number" ? bv : Number(String(bv ?? "").replace(/[₹,%\s]/g, ""));
          if (Number.isFinite(an) && Number.isFinite(bn) && String(av ?? "").trim() !== "" && String(bv ?? "").trim() !== "") {
            return sortDir === "asc" ? an - bn : bn - an;
          }
          const cmp = String(av ?? "").localeCompare(String(bv ?? ""), undefined, {
            numeric: true,
            sensitivity: "base",
          });
          return sortDir === "asc" ? cmp : -cmp;
        });
      }
      return list;
    }, [rows, columns, showSearch, query, sortable, sortKey, sortDir]);

    const handleSort = (key: string) => {
      if (!sortable) return;
      if (sortKey === key) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setSortKey(key);
        setSortDir("asc");
      }
    };

    const formatCell = (val: unknown, format?: string): string => {
      if (val === undefined || val === null) return "—";
      if (format === "currency") {
        const num = Number(val);
        if (Number.isFinite(num)) {
          return `₹${num.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
        }
      }
      if (format === "number") {
        const num = Number(val);
        if (Number.isFinite(num)) {
          return num.toLocaleString("en-IN", { maximumFractionDigits: 2 });
        }
      }
      if (format === "percent") {
        const num = Number(val);
        if (Number.isFinite(num)) {
          return `${num}%`;
        }
      }
      return String(val);
    };

    if (columns.length === 0) return null;

    return (
      <div
        data-buzz-a2ui-table="true"
        className="w-full min-w-0 max-w-full rounded-xl border border-slate-200/85 dark:border-white/[0.09] bg-white/80 dark:bg-white/[0.02] overflow-hidden"
      >
        {props.title || showSearch ? (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 px-3 py-2 border-b border-slate-100 dark:border-white/[0.07]">
            {props.title ? (
              <h5 className="text-[12.5px] font-semibold text-slate-900 dark:text-white leading-snug">
                {String(props.title)}
              </h5>
            ) : (
              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 tabular-nums">
                {filteredAndSorted.length} {filteredAndSorted.length === 1 ? "row" : "rows"}
              </span>
            )}
            {showSearch ? (
              <div className="relative flex items-center sm:w-44 w-full">
                <Search
                  size={12}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 text-slate-400 dark:text-slate-500"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter rows..."
                  aria-label={props.title ? `Filter ${String(props.title)}` : "Filter table rows"}
                  className="w-full min-h-[30px] rounded-lg border border-slate-200/90 dark:border-white/[0.12] bg-slate-50/90 dark:bg-white/[0.04] pl-7 pr-2 py-1 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-400/60"
                />
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="w-full max-h-[196px] overflow-auto overscroll-contain">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-[#111524]">
              <tr className="border-b border-slate-200/80 dark:border-white/[0.08]">
                {columns.map((col) => {
                  const isNumericCol =
                    col.align === "right" ||
                    col.format === "currency" ||
                    col.format === "number" ||
                    col.format === "percent";
                  const alignCls =
                    col.align === "center"
                      ? "text-center"
                      : isNumericCol
                        ? "text-right"
                        : "text-left";
                  const isSorted = sortKey === col.key;
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      className={`px-2.5 py-1.5 font-semibold text-[10.5px] uppercase tracking-[0.04em] text-slate-500 dark:text-slate-400 whitespace-nowrap ${alignCls}`}
                    >
                      {sortable ? (
                        <button
                          type="button"
                          onClick={() => handleSort(col.key)}
                          className={`inline-flex items-center gap-1 cursor-pointer hover:text-slate-900 dark:hover:text-white transition-colors ${
                            isNumericCol ? "flex-row-reverse" : ""
                          }`}
                        >
                          <span>{col.label}</span>
                          {isSorted ? (
                            sortDir === "asc" ? (
                              <ArrowUp size={11} className="text-indigo-500 dark:text-indigo-400" />
                            ) : (
                              <ArrowDown size={11} className="text-indigo-500 dark:text-indigo-400" />
                            )
                          ) : (
                            <ArrowUpDown size={11} className="opacity-45" />
                          )}
                        </button>
                      ) : (
                        col.label
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              {filteredAndSorted.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length}
                    className="px-3.5 py-6 text-center text-xs text-slate-500 dark:text-slate-400"
                  >
                    {query.trim()
                      ? `No matching rows for "${query.trim()}".`
                      : String(props.emptyText ?? "No data available.")}
                  </td>
                </tr>
              ) : (
                filteredAndSorted.map((row, rowIdx) => (
                  <tr
                    key={rowIdx}
                    className="hover:bg-slate-50/90 dark:hover:bg-white/[0.03] transition-colors"
                  >
                    {columns.map((col) => {
                      const raw = row[col.key];
                      const isNumericCol =
                        col.align === "right" ||
                        col.format === "currency" ||
                        col.format === "number" ||
                        col.format === "percent";
                      const alignCls =
                        col.align === "center"
                          ? "text-center"
                          : isNumericCol
                            ? "text-right font-mono tabular-nums"
                            : "text-left";
                      const text = formatCell(raw, col.format);
                      const isBadge = col.format === "badge";
                      const badgeColor =
                        /out|low|critical|error|due/i.test(text)
                          ? "text-rose-600 dark:text-rose-400 font-semibold whitespace-nowrap"
                          : /warn|pending|udhar|udhaar|baki/i.test(text)
                            ? "text-amber-600 dark:text-amber-400 font-semibold whitespace-nowrap"
                            : /ok|good|active|paid|completed|settled|fresh|in stock/i.test(text)
                              ? "text-emerald-600 dark:text-emerald-400 font-semibold whitespace-nowrap"
                              : "text-indigo-600 dark:text-indigo-300 font-medium whitespace-nowrap";

                      return (
                        <td
                          key={col.key}
                          className={`px-2.5 py-1.5 text-[12px] leading-snug ${alignCls} ${
                            isBadge
                              ? badgeColor
                              : isNumericCol
                                ? "text-slate-900 dark:text-white font-medium whitespace-nowrap"
                                : "text-slate-700 dark:text-slate-200"
                          }`}
                        >
                          {text}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  });

  return {
    BuzzGrid,
    BuzzKpiCard,
    BuzzProgressBar,
    BuzzAlert,
    BuzzAccordion,
    BuzzTable,
  };
}
