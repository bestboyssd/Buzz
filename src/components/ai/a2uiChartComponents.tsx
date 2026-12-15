import React, { useId, useMemo } from "react";
import { z } from "zod";
import { createComponentImplementation } from "@a2ui/react";
import { CommonSchemas } from "@a2ui/web_core/v0_9";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { isPerformanceModeEnabled } from "../../lib/utils";

const CHART_TONE_HEX: Record<string, string> = {
  indigo: "#6366f1",
  emerald: "#10b981",
  blue: "#3b82f6",
  amber: "#f59e0b",
  rose: "#f43f5e",
  violet: "#8b5cf6",
};

const DEFAULT_SERIES_PALETTE = [
  "#6366f1", // indigo
  "#10b981", // emerald
  "#3b82f6", // blue
  "#f59e0b", // amber
  "#f43f5e", // rose
  "#8b5cf6", // violet
];

export const ChartApi = {
  name: "Chart",
  schema: z.object({
    chartType: z
      .enum(["bar", "line", "area", "pie", "donut"])
      .optional()
      .default("bar"),
    title: CommonSchemas.DynamicString.optional(),
    subtitle: CommonSchemas.DynamicString.optional(),
    data: z.array(z.record(z.string(), z.union([z.string(), z.number()]))).default([]),
    xKey: z.string().default("label"),
    series: z
      .array(
        z.object({
          key: z.string(),
          label: z.string().optional(),
          tone: z
            .enum(["indigo", "emerald", "blue", "amber", "rose", "violet"])
            .optional(),
        })
      )
      .default([]),
    height: z.number().optional().default(220),
    valuePrefix: z.string().optional(),
    valueSuffix: z.string().optional(),
    showLegend: z.boolean().optional(),
    showGrid: z.boolean().optional().default(true),
    emptyText: CommonSchemas.DynamicString.optional(),
    weight: z.number().optional(),
  }),
};

function formatChartValue(
  raw: unknown,
  prefix?: string,
  suffix?: string
): string {
  const num = Number(raw);
  const formatted = Number.isFinite(num)
    ? num.toLocaleString("en-IN", { maximumFractionDigits: 2 })
    : String(raw ?? "");
  return `${prefix ?? ""}${formatted}${suffix ?? ""}`;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{
    name?: string;
    value?: number | string;
    color?: string;
  }>;
  label?: string | number;
  valuePrefix?: string;
  valueSuffix?: string;
}

const BuzzChartTooltip: React.FC<CustomTooltipProps> = ({
  active,
  payload,
  label,
  valuePrefix,
  valueSuffix,
}) => {
  if (!active || !Array.isArray(payload) || payload.length === 0) return null;
  return (
    <div className="rounded-xl bg-white/95 dark:bg-[#0e1322]/95 backdrop-blur-md border border-slate-200/90 dark:border-white/[0.12] shadow-lg px-3 py-2 text-xs min-w-[120px]">
      {label !== undefined && String(label).trim() !== "" ? (
        <p className="font-semibold text-slate-900 dark:text-white mb-1.5 pb-1 border-b border-slate-100 dark:border-white/[0.08]">
          {String(label)}
        </p>
      ) : null}
      <div className="space-y-1">
        {payload.map((entry, idx) => (
          <div
            key={`${String(entry.name)}_${idx}`}
            className="flex items-center justify-between gap-3"
          >
            <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate max-w-[130px]">
              <span
                aria-hidden="true"
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: entry.color || DEFAULT_SERIES_PALETTE[idx % DEFAULT_SERIES_PALETTE.length] }}
              />
              <span className="truncate">{String(entry.name ?? "")}</span>
            </span>
            <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white shrink-0">
              {formatChartValue(entry.value, valuePrefix, valueSuffix)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const BuzzChart = createComponentImplementation(ChartApi, ({ props }) => {
  const gradientPrefix = useId().replace(/:/g, "");
  const perfMode = isPerformanceModeEnabled();
  const chartType = props.chartType ?? "bar";
  const data = useMemo(
    () => (Array.isArray(props.data) ? props.data : []),
    [props.data]
  );
  const xKey = typeof props.xKey === "string" && props.xKey.trim() ? props.xKey.trim() : "label";
  const series = useMemo(() => {
    const raw = (Array.isArray(props.series) ? props.series : []) as Array<{
      key: string;
      label?: string;
      tone?: string;
    }>;
    return raw.map((s, idx) => ({
      key: s.key,
      label: s.label || s.key,
      color:
        (s.tone && CHART_TONE_HEX[s.tone]) ||
        DEFAULT_SERIES_PALETTE[idx % DEFAULT_SERIES_PALETTE.length],
    }));
  }, [props.series]);

  const height =
    typeof props.height === "number" && props.height >= 136 && props.height <= 220
      ? props.height
      : 176;
  const formatYAxisTick = (val: number | string) => {
    const num = Number(val);
    if (!Number.isFinite(num)) return String(val ?? "");
    const abs = Math.abs(num);
    const sign = num < 0 ? "-" : "";
    const prefix = props.valuePrefix || "";
    if (abs >= 100000) return `${sign}${prefix}${(abs / 100000).toFixed(1)}L`;
    if (abs >= 1000) return `${sign}${prefix}${(abs / 1000).toFixed(abs % 1000 === 0 ? 0 : 1)}k`;
    return `${sign}${prefix}${abs}`;
  };
  const showGrid = props.showGrid !== false;
  const showLegend =
    typeof props.showLegend === "boolean"
      ? props.showLegend
      : chartType === "pie" || chartType === "donut" || series.length > 1;

  const pieData = useMemo(() => {
    if (chartType !== "pie" && chartType !== "donut") return [];
    const primaryKey = series[0]?.key || "value";
    const items = data
      .map((pt, idx) => ({
        name: String(pt[xKey] ?? `Item ${idx + 1}`),
        value: Math.max(0, Number(pt[primaryKey] ?? 0) || 0),
        color: DEFAULT_SERIES_PALETTE[idx % DEFAULT_SERIES_PALETTE.length],
      }))
      .filter((item) => item.value > 0);
    const total = items.reduce((sum, item) => sum + item.value, 0);
    return items.map((item) => ({
      ...item,
      percent: total > 0 ? Math.round((item.value / total) * 100) : 0,
    }));
  }, [chartType, data, series, xKey]);

  const hasHeader = Boolean(props.title || props.subtitle);

  if (data.length === 0 || series.length === 0) {
    return (
      <div
        data-buzz-a2ui-chart={chartType}
        className="w-full rounded-xl border border-slate-200/80 dark:border-white/[0.08] bg-slate-50/70 dark:bg-white/[0.02] p-4 text-center"
      >
        {hasHeader ? (
          <div className="mb-2 text-left">
            {props.title ? (
              <p className="text-[13px] font-semibold text-slate-900 dark:text-white">
                {String(props.title)}
              </p>
            ) : null}
            {props.subtitle ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {String(props.subtitle)}
              </p>
            ) : null}
          </div>
        ) : null}
        <p className="text-xs text-slate-500 dark:text-slate-400 py-6">
          {String(props.emptyText ?? "No data points available for this chart.")}
        </p>
      </div>
    );
  }

  return (
    <div
      data-buzz-a2ui-chart={chartType}
      className="w-full min-w-0 max-w-full rounded-xl border border-slate-200/80 dark:border-white/[0.08] bg-slate-50/50 dark:bg-white/[0.02] p-2.5 sm:p-3"
    >
      {hasHeader ? (
        <div className="mb-2 space-y-0.5">
          {props.title ? (
            <h5 className="text-[12.5px] font-semibold tracking-tight text-slate-900 dark:text-white leading-snug">
              {String(props.title)}
            </h5>
          ) : null}
          {props.subtitle ? (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
              {String(props.subtitle)}
            </p>
          ) : null}
        </div>
      ) : null}

      {chartType === "pie" || chartType === "donut" ? (
        <div className="flex flex-col sm:flex-row items-center gap-4 w-full min-w-0">
          <div className="w-full sm:w-1/2 min-w-[160px]" style={{ height }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={pieData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={chartType === "donut" ? "52%" : 0}
                  outerRadius="82%"
                  paddingAngle={pieData.length > 1 ? 2 : 0}
                  stroke="none"
                  isAnimationActive={!perfMode}
                  animationDuration={400}
                >
                  {pieData.map((entry, idx) => (
                    <Cell key={`slice_${idx}`} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  content={
                    <BuzzChartTooltip
                      valuePrefix={props.valuePrefix}
                      valueSuffix={props.valueSuffix}
                    />
                  }
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          {showLegend ? (
            <div className="w-full sm:w-1/2 flex flex-col gap-2 min-w-0">
              {pieData.map((entry, idx) => (
                <div
                  key={`legend_${idx}`}
                  className="flex items-center justify-between gap-2 text-xs min-w-0"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: entry.color }}
                    />
                    <span className="text-slate-700 dark:text-slate-200 truncate">
                      {entry.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {formatChartValue(entry.value, props.valuePrefix, props.valueSuffix)}
                    </span>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500 w-9 text-right">
                      {entry.percent}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="w-full min-w-0" style={{ height }}>
          <ResponsiveContainer width="100%" height="100%">
            {chartType === "line" ? (
              <LineChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 2 }}>
                {showGrid ? (
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="currentColor"
                    className="text-slate-200/80 dark:text-white/[0.08]"
                  />
                ) : null}
                <XAxis
                  dataKey={xKey}
                  tick={{ fontSize: 10.5, fill: "currentColor" }}
                  className="text-slate-500 dark:text-slate-400"
                  axisLine={false}
                  tickLine={false}
                  interval="preserveStartEnd"
                  minTickGap={24}
                  padding={{ left: 6, right: 6 }}
                />
                <YAxis
                  tick={{ fontSize: 10.5, fill: "currentColor" }}
                  tickFormatter={formatYAxisTick}
                  className="text-slate-500 dark:text-slate-400"
                  axisLine={false}
                  tickLine={false}
                  width={48}
                />
                <Tooltip
                  content={
                    <BuzzChartTooltip
                      valuePrefix={props.valuePrefix}
                      valueSuffix={props.valueSuffix}
                    />
                  }
                />
                {showLegend ? (
                  <Legend wrapperStyle={{ fontSize: "11px", paddingTop: "6px" }} />
                ) : null}
                {series.map((s) => (
                  <Line
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={s.label}
                    stroke={s.color}
                    strokeWidth={2.25}
                    dot={{ r: 3, fill: s.color, strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                    isAnimationActive={!perfMode}
                    animationDuration={420}
                  />
                ))}
              </LineChart>
            ) : chartType === "area" ? (
              <AreaChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 2 }}>
                <defs>
                  {series.map((s, idx) => (
                    <linearGradient
                      key={`grad_${s.key}`}
                      id={`${gradientPrefix}_area_${idx}`}
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="1"
                    >
                      <stop offset="5%" stopColor={s.color} stopOpacity={0.32} />
                      <stop offset="95%" stopColor={s.color} stopOpacity={0.02} />
                    </linearGradient>
                  ))}
                </defs>
                {showGrid ? (
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="currentColor"
                    className="text-slate-200/80 dark:text-white/[0.08]"
                  />
                ) : null}
                <XAxis
                  dataKey={xKey}
                  tick={{ fontSize: 10.5, fill: "currentColor" }}
                  className="text-slate-500 dark:text-slate-400"
                  axisLine={false}
                  tickLine={false}
                  interval="preserveStartEnd"
                  minTickGap={24}
                  padding={{ left: 6, right: 6 }}
                />
                <YAxis
                  tick={{ fontSize: 10.5, fill: "currentColor" }}
                  tickFormatter={formatYAxisTick}
                  className="text-slate-500 dark:text-slate-400"
                  axisLine={false}
                  tickLine={false}
                  width={48}
                />
                <Tooltip
                  content={
                    <BuzzChartTooltip
                      valuePrefix={props.valuePrefix}
                      valueSuffix={props.valueSuffix}
                    />
                  }
                />
                {showLegend ? (
                  <Legend wrapperStyle={{ fontSize: "11px", paddingTop: "6px" }} />
                ) : null}
                {series.map((s, idx) => (
                  <Area
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={s.label}
                    stroke={s.color}
                    strokeWidth={2}
                    fill={`url(#${gradientPrefix}_area_${idx})`}
                    isAnimationActive={!perfMode}
                    animationDuration={420}
                  />
                ))}
              </AreaChart>
            ) : (
              <BarChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 2 }}>
                {showGrid ? (
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="currentColor"
                    className="text-slate-200/80 dark:text-white/[0.08]"
                  />
                ) : null}
                <XAxis
                  dataKey={xKey}
                  tick={{ fontSize: 10.5, fill: "currentColor" }}
                  className="text-slate-500 dark:text-slate-400"
                  axisLine={false}
                  tickLine={false}
                  interval="preserveStartEnd"
                  minTickGap={24}
                />
                <YAxis
                  tick={{ fontSize: 10.5, fill: "currentColor" }}
                  tickFormatter={formatYAxisTick}
                  className="text-slate-500 dark:text-slate-400"
                  axisLine={false}
                  tickLine={false}
                  width={48}
                />
                <Tooltip
                  cursor={{ fill: "rgba(99, 102, 241, 0.08)" }}
                  content={
                    <BuzzChartTooltip
                      valuePrefix={props.valuePrefix}
                      valueSuffix={props.valueSuffix}
                    />
                  }
                />
                {showLegend ? (
                  <Legend wrapperStyle={{ fontSize: "11px", paddingTop: "6px" }} />
                ) : null}
                {series.map((s) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    fill={s.color}
                    radius={[6, 6, 0, 0]}
                    maxBarSize={42}
                    isAnimationActive={!perfMode}
                    animationDuration={400}
                  />
                ))}
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
});
