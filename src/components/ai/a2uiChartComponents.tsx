import React, { lazy, Suspense } from "react";
import { z } from "zod";
import { createComponentImplementation } from "@a2ui/react";
import { CommonSchemas } from "@a2ui/web_core/v0_9";

const LazyBuzzChartCanvas = lazy(() =>
  import("./BuzzChartCanvas").then((m) => ({ default: m.BuzzChartCanvas }))
);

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

export const BuzzChart = createComponentImplementation(ChartApi, ({ props }) => (
  <Suspense
    fallback={
      <div className="w-full h-[176px] rounded-xl border border-slate-200/80 dark:border-white/[0.08] bg-slate-100/70 dark:bg-white/[0.03] animate-pulse" />
    }
  >
    <LazyBuzzChartCanvas
      chartType={props.chartType}
      title={props.title}
      subtitle={props.subtitle}
      data={props.data as Array<Record<string, string | number>>}
      xKey={props.xKey}
      series={props.series as Array<{ key: string; label?: string; tone?: string }>}
      height={props.height}
      valuePrefix={props.valuePrefix}
      valueSuffix={props.valueSuffix}
      showLegend={props.showLegend}
      showGrid={props.showGrid}
      emptyText={props.emptyText}
    />
  </Suspense>
));
