import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, useDragControls } from "motion/react";
import {
  X,
  Layers,
  CalendarDays,
  Plus,
  Package,
  Sparkles,
  Check,
  Clock,
} from "lucide-react";
import {
  DEFAULT_FROZEN_EXPIRY_DAYS,
  appendStockBatch,
  buildInitialStockBatchesForProduct,
  computeDefaultExpiryAt,
  createStockBatch,
  formatBatchDateShort,
  getExpiryStatus,
  isFrozenCategory,
  normalizeStockBatches,
  type StockBatch,
} from "../lib/batchUtils";
import { isPerformanceModeEnabled } from "../lib/utils";
import { triggerHaptic } from "../lib/haptics";
import type { Product } from "../lib/ProductsContext";
import { ProductImagePlaceholder } from "./ProductImagePlaceholder";
import { getImageUrl } from "../lib/imageUtils";
import {
  SHEET_BACKDROP_TRANSITION,
  SHEET_VARIANTS,
  SHEET_ITEM_VARIANTS,
} from "./products/productSheetAnimations";

interface BatchDetailsSheetProps {
  isOpen: boolean;
  onClose: () => void;
  product: Product | null;
  onAddBatch?: (product: Product) => void;
  onUpdateBatches?: (
    product: Product,
    nextBatches: StockBatch[],
    trackBatches?: boolean
  ) => void;
}

function formatBatchDate(ms?: number): string {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return "—";
  try {
    return new Date(n).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return formatBatchDateShort(n);
  }
}

function formatRelativeAddedDay(addedMs: number, nowMs = Date.now()): string {
  const todayStart = new Date(nowMs);
  todayStart.setHours(0, 0, 0, 0);
  const addedDayStart = new Date(addedMs);
  addedDayStart.setHours(0, 0, 0, 0);

  const diffDays = Math.round(
    (todayStart.getTime() - addedDayStart.getTime()) / 86400000
  );
  if (diffDays <= 0) return "Added today";
  if (diffDays === 1) return "Added yesterday";
  return `Added ${diffDays}d ago`;
}

export function BatchDetailsSheet({
  isOpen,
  onClose,
  product,
  onAddBatch,
  onUpdateBatches,
}: BatchDetailsSheetProps) {
  const perf = isPerformanceModeEnabled();
  const dragControls = useDragControls();

  const totalStock = Math.max(0, Math.floor(Number(product?.stock) || 0));
  const [draftBatches, setDraftBatches] = useState<StockBatch[]>([]);

  useEffect(() => {
    if (!isOpen || !product) return;
    const frozen = isFrozenCategory(product.category);
    const stock = Math.max(0, Math.floor(Number(product.stock) || 0));
    const existing = normalizeStockBatches(product.stockBatches, stock);

    if (existing.length > 0) {
      const trackedSum = existing.reduce((sum, b) => sum + b.remainingQty, 0);
      const untrackedRemainder = Math.max(0, stock - trackedSum);
      if (untrackedRemainder > 0) {
        const earliestAdded = existing.reduce(
          (minTs, b) =>
            Number(b.addedAt) > 0 ? Math.min(minTs, Number(b.addedAt)) : minTs,
          Date.now()
        );
        const rawAnchor = Number(product.createdAt) || earliestAdded;
        const priorAddedAt =
          rawAnchor > 0 && rawAnchor <= earliestAdded
            ? rawAnchor
            : earliestAdded;
        const hydrated = appendStockBatch(
          existing,
          createStockBatch({
            productName: product.name,
            qtyPieces: untrackedRemainder,
            isFrozen: frozen,
            addedAt: priorAddedAt,
          })
        );
        setDraftBatches(hydrated);
      } else {
        setDraftBatches(existing);
      }
    } else if (stock > 0) {
      const rawTs =
        Number(product.updatedAt) || Number(product.createdAt) || Date.now();
      const tenDaysMs = 10 * 86400000;
      const anchorTs = rawTs > Date.now() - tenDaysMs ? rawTs : Date.now();
      const seeded = buildInitialStockBatchesForProduct(
        {
          id: product.id,
          name: product.name,
          category: product.category,
          unitMode: "piece",
          packSize: 1,
          trackBatches: true,
        },
        stock,
        {
          addedAt: anchorTs,
          expiresAt: computeDefaultExpiryAt(
            anchorTs,
            DEFAULT_FROZEN_EXPIRY_DAYS
          ),
          forceTrack: true,
        }
      ).stockBatches;
      setDraftBatches(seeded);
    } else {
      setDraftBatches([]);
    }
  }, [isOpen, product?.id, product?.stock, product?.stockBatches]);

  if (typeof document === "undefined") return null;

  const isFrozen = isFrozenCategory(product?.category);
  const categoryLabel = !isFrozen
    ? product?.category === "cold drinks" || product?.category === "cold-drink"
      ? "Cold Drinks"
      : "Fresh"
    : "";

  return createPortal(
    <AnimatePresence>
      {isOpen && product && (
        <div
          key="batch-sheet-root"
          className="fixed inset-0 z-[10050] flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <motion.div
            initial={perf ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={perf ? undefined : { opacity: 0 }}
            transition={perf ? { duration: 0 } : SHEET_BACKDROP_TRANSITION}
            onClick={onClose}
            className="absolute inset-0 bg-slate-900/45 dark:bg-slate-950/70 backdrop-blur-md transform-gpu will-change-[opacity]"
          />
          <motion.div
            key="batch-sheet-panel"
            drag={perf ? false : "y"}
            dragControls={dragControls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.08, bottom: 0.45 }}
            onDragEnd={(_, info) => {
              if (
                info.offset.y > 85 ||
                (info.offset.y > 40 && info.velocity.y > 400)
              ) {
                triggerHaptic("light");
                onClose();
              }
            }}
            variants={perf ? undefined : SHEET_VARIANTS}
            initial={perf ? false : "hidden"}
            animate={perf ? undefined : "visible"}
            exit={perf ? undefined : "exit"}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[88dvh] relative z-10 flex flex-col rounded-t-[32px] sm:rounded-[30px] bg-white dark:bg-[#0c101b] border border-slate-200/80 dark:border-white/[0.08] shadow-[0_24px_80px_-16px_rgba(2,6,23,0.7)] overflow-hidden transform-gpu will-change-transform"
          >
            {/* Mobile Drag Handle */}
            <motion.div
              variants={perf ? undefined : SHEET_ITEM_VARIANTS}
              onPointerDown={(e) => !perf && dragControls.start(e)}
              className="flex justify-center pt-3 pb-1 cursor-row-resize touch-none select-none sm:hidden shrink-0"
            >
              <div className="w-11 h-1.5 rounded-full bg-slate-300/90 dark:bg-white/15" />
            </motion.div>

            {/* Clean Header */}
            <motion.div
              variants={perf ? undefined : SHEET_ITEM_VARIANTS}
              onPointerDown={(e) => !perf && dragControls.start(e)}
              className="px-5 pt-3.5 pb-4 border-b border-slate-200/70 dark:border-white/[0.07] flex items-center gap-3.5 touch-none sm:touch-auto shrink-0"
            >
              <div className="w-12 h-12 rounded-2xl overflow-hidden bg-slate-100 dark:bg-slate-800/90 ring-1 ring-slate-200/80 dark:ring-white/10 shadow-sm shrink-0">
                {getImageUrl(product.image) ? (
                  <img
                    src={getImageUrl(product.image)!}
                    alt={product.name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <ProductImagePlaceholder
                    name={product.name}
                    category={product.category || "fresh"}
                    className="w-full h-full"
                  />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h3 className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white truncate">
                    {product.name}
                  </h3>
                  {categoryLabel && (
                    <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-slate-100 dark:bg-white/[0.08] text-slate-600 dark:text-slate-300 shrink-0">
                      {categoryLabel}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-bold tabular-nums text-slate-700 dark:text-slate-200">
                    {totalStock} in stock
                  </span>
                  <span className="text-slate-300 dark:text-slate-600">•</span>
                  <span className="font-medium">
                    {draftBatches.length}{" "}
                    {draftBatches.length === 1 ? "batch" : "batches"}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  triggerHaptic("light");
                  onClose();
                }}
                className="w-9 h-9 rounded-full bg-slate-100 dark:bg-white/[0.06] hover:bg-slate-200 dark:hover:bg-white/[0.12] flex items-center justify-center text-slate-500 dark:text-slate-300 transition-colors cursor-pointer shrink-0"
                aria-label="Close batches sheet"
              >
                <X className="w-4 h-4" />
              </button>
            </motion.div>

            {/* Scrollable Body */}
            <motion.div
              variants={perf ? undefined : SHEET_ITEM_VARIANTS}
              className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5 py-4 space-y-3.5"
            >
              {/* Proportional Batch Overview Card */}
              {draftBatches.length > 0 && totalStock > 0 && (
                <div className="rounded-2xl p-4 bg-slate-50/90 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.07]">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                      <div className="w-6 h-6 rounded-lg bg-indigo-500/12 dark:bg-indigo-400/15 flex items-center justify-center text-indigo-600 dark:text-indigo-300">
                        <Layers className="w-3.5 h-3.5" />
                      </div>
                      <span className="text-xs font-bold tracking-tight text-slate-800 dark:text-slate-100">
                        Stock Distribution
                      </span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/10 dark:bg-indigo-400/15 text-[11px] font-mono font-bold tabular-nums text-indigo-600 dark:text-indigo-300">
                      {totalStock} total
                    </span>
                  </div>

                  {/* Multi-Segment Bar */}
                  <div className="h-2 w-full rounded-full bg-slate-200/85 dark:bg-white/[0.06] overflow-hidden flex gap-0.5 p-[2px]">
                    {draftBatches.map((b, idx) => {
                      const rem = Math.max(0, Number(b.remainingQty) || 0);
                      const pct =
                        totalStock > 0
                          ? Math.max(8, Math.round((rem / totalStock) * 100))
                          : 0;
                      const addedMs = Number(b.addedAt) || Date.now();
                      const expMs =
                        Number(b.expiresAt) > 0
                          ? Number(b.expiresAt)
                          : isFrozen
                            ? computeDefaultExpiryAt(
                                addedMs,
                                DEFAULT_FROZEN_EXPIRY_DAYS
                              )
                            : 0;
                      const st = getExpiryStatus(expMs);
                      const barColor =
                        st.hasExpiry && st.tone === "red"
                          ? "bg-gradient-to-r from-rose-500 to-red-500"
                          : st.hasExpiry && st.tone === "amber"
                            ? "bg-gradient-to-r from-amber-400 to-orange-500"
                            : idx === 0
                              ? "bg-gradient-to-r from-indigo-500 to-violet-500"
                              : idx % 2 === 1
                                ? "bg-gradient-to-r from-cyan-500 to-sky-500"
                                : "bg-gradient-to-r from-emerald-500 to-teal-500";
                      return (
                        <div
                          key={b.id || idx}
                          style={{ width: `${pct}%` }}
                          className={`h-full rounded-full transition-all ${barColor}`}
                          title={`Batch ${idx + 1}: ${rem} in stock`}
                        />
                      );
                    })}
                  </div>

                  {/* Subtle Inline Legend */}
                  <div className="mt-2.5 flex items-center gap-x-3.5 gap-y-1.5 flex-wrap">
                    {draftBatches.map((b, idx) => {
                      const rem = Math.max(0, Number(b.remainingQty) || 0);
                      const addedMs = Number(b.addedAt) || Date.now();
                      const expMs =
                        Number(b.expiresAt) > 0
                          ? Number(b.expiresAt)
                          : isFrozen
                            ? computeDefaultExpiryAt(
                                addedMs,
                                DEFAULT_FROZEN_EXPIRY_DAYS
                              )
                            : 0;
                      const st = getExpiryStatus(expMs);
                      const dotColor =
                        st.hasExpiry && st.tone === "red"
                          ? "bg-rose-500"
                          : st.hasExpiry && st.tone === "amber"
                            ? "bg-amber-500"
                            : idx === 0
                              ? "bg-indigo-500"
                              : idx % 2 === 1
                                ? "bg-cyan-500"
                                : "bg-emerald-500";
                      return (
                        <span
                          key={b.id || idx}
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300"
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                          <span className="font-bold text-slate-800 dark:text-slate-100">
                            #{idx + 1}
                          </span>
                          <span className="font-mono font-semibold tabular-nums">
                            {rem}
                          </span>
                          <span className="text-slate-400 dark:text-slate-500">
                            • {formatBatchDateShort(addedMs)}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Empty State or Batch Cards */}
              {draftBatches.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-slate-300/90 dark:border-white/10 bg-slate-50/50 dark:bg-white/[0.02] p-7 text-center">
                  <div className="w-11 h-11 rounded-2xl bg-slate-200/70 dark:bg-white/[0.06] flex items-center justify-center mx-auto text-slate-400 dark:text-slate-400 mb-3">
                    <Package className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                    No active batches in stock
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-xs mx-auto leading-relaxed">
                    Whenever you add stock, a batch automatically records the
                    day added and its expiry date.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {draftBatches.map((batch, idx) => {
                    const rem = Math.max(0, Number(batch.remainingQty) || 0);
                    const init = Math.max(
                      rem,
                      Number(batch.initialQty) || rem
                    );
                    const soldFromBatch = Math.max(0, init - rem);
                    const remainPct =
                      init > 0
                        ? Math.min(100, Math.round((rem / init) * 100))
                        : 100;
                    const addedMs = Number(batch.addedAt) || Date.now();
                    const relativeAdded = formatRelativeAddedDay(addedMs);

                    const resolvedExpMs =
                      Number(batch.expiresAt) > 0
                        ? Number(batch.expiresAt)
                        : isFrozen
                          ? computeDefaultExpiryAt(
                              addedMs,
                              DEFAULT_FROZEN_EXPIRY_DAYS
                            )
                          : 0;
                    const expStatus = getExpiryStatus(resolvedExpMs);

                    const cardTint =
                      expStatus.hasExpiry && expStatus.tone === "red"
                        ? "bg-rose-500/[0.04] dark:bg-rose-500/[0.06] border-rose-500/25"
                        : expStatus.hasExpiry && expStatus.tone === "amber"
                          ? "bg-amber-500/[0.04] dark:bg-amber-500/[0.05] border-amber-500/25"
                          : "bg-white dark:bg-[#131929]/95 border-slate-200/80 dark:border-white/[0.08]";

                    const statusChipCls =
                      expStatus.hasExpiry && expStatus.tone === "red"
                        ? "bg-rose-500/12 text-rose-600 dark:text-rose-300 border-rose-500/25"
                        : expStatus.hasExpiry && expStatus.tone === "amber"
                          ? "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25"
                          : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20";

                    const batchBadgeCls =
                      expStatus.hasExpiry && expStatus.tone === "red"
                        ? "bg-rose-600 text-white"
                        : expStatus.hasExpiry && expStatus.tone === "amber"
                          ? "bg-amber-500 text-white"
                          : idx === 0
                            ? "bg-indigo-600 text-white"
                            : idx % 2 === 1
                              ? "bg-cyan-600 dark:bg-cyan-500 text-white"
                              : "bg-emerald-600 dark:bg-emerald-500 text-white";

                    const progressFillCls =
                      expStatus.hasExpiry && expStatus.tone === "red"
                        ? "bg-gradient-to-r from-rose-500 to-red-500"
                        : expStatus.hasExpiry && expStatus.tone === "amber"
                          ? "bg-gradient-to-r from-amber-400 to-orange-500"
                          : idx === 0
                            ? "bg-gradient-to-r from-indigo-500 to-violet-500"
                            : idx % 2 === 1
                              ? "bg-gradient-to-r from-cyan-500 to-sky-500"
                              : "bg-gradient-to-r from-emerald-500 to-teal-500";

                    return (
                      <div
                        key={batch.id || `batch_${idx}`}
                        className={`rounded-2xl border p-4 space-y-3.5 shadow-2xs transition-colors ${cardTint}`}
                      >
                        {/* Top Row: Batch Title + FEFO Tag + Status Pill */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-bold tracking-tight shadow-xs ${batchBadgeCls}`}
                            >
                              Batch {idx + 1}
                            </span>
                            {idx === 0 && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/10 dark:bg-indigo-400/12 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
                                <Sparkles className="w-2.5 h-2.5 shrink-0" />
                                Selling First
                              </span>
                            )}
                          </div>

                          {expStatus.hasExpiry && (
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border whitespace-nowrap shrink-0 ${statusChipCls}`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  expStatus.tone === "red"
                                    ? "bg-rose-500"
                                    : expStatus.tone === "amber"
                                      ? "bg-amber-500"
                                      : "bg-emerald-500"
                                }`}
                              />
                              {expStatus.label}
                            </span>
                          )}
                        </div>

                        {/* Hero Stock Count + Progress Bar */}
                        <div className="space-y-1.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <div className="flex items-baseline gap-1.5">
                              <span className="text-xl font-extrabold font-mono tabular-nums tracking-tight text-slate-900 dark:text-white">
                                {rem}
                              </span>
                              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                left in batch
                              </span>
                            </div>
                            <span className="text-[11px] font-mono font-semibold tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {soldFromBatch > 0
                                ? `${soldFromBatch} sold • ${init} added`
                                : `${init} added`}
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-white/[0.07] overflow-hidden">
                            <div
                              style={{ width: `${remainPct}%` }}
                              className={`h-full rounded-full transition-all ${progressFillCls}`}
                            />
                          </div>
                        </div>

                        {/* Unified Two-Column Read-Only Date Timeline */}
                        <div className="rounded-xl bg-slate-50/90 dark:bg-white/[0.035] border border-slate-200/70 dark:border-white/[0.06] grid grid-cols-2 divide-x divide-slate-200/70 dark:divide-white/[0.07]">
                          <div className="p-3 min-w-0">
                            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 whitespace-nowrap">
                              <CalendarDays className="w-3 h-3 shrink-0" />
                              <span>Added On</span>
                            </div>
                            <p className="text-sm font-extrabold text-slate-900 dark:text-white mt-1 truncate">
                              {formatBatchDate(addedMs)}
                            </p>
                            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                              {relativeAdded}
                            </p>
                          </div>

                          <div className="p-3 min-w-0">
                            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 whitespace-nowrap">
                              <Clock className="w-3 h-3 shrink-0" />
                              <span>Expires On</span>
                            </div>
                            <p className="text-sm font-extrabold text-slate-900 dark:text-white mt-1 truncate">
                              {resolvedExpMs > 0
                                ? formatBatchDate(resolvedExpMs)
                                : "No expiry set"}
                            </p>
                            <p
                              className={`text-[11px] font-bold mt-0.5 truncate ${
                                expStatus.hasExpiry &&
                                expStatus.tone === "red"
                                  ? "text-rose-600 dark:text-rose-300"
                                  : expStatus.hasExpiry &&
                                      expStatus.tone === "amber"
                                    ? "text-amber-600 dark:text-amber-300"
                                    : "text-emerald-600 dark:text-emerald-400"
                              }`}
                            >
                              {expStatus.hasExpiry
                                ? expStatus.daysLeft < 0
                                  ? `Expired ${Math.abs(expStatus.daysLeft)}d ago`
                                  : expStatus.daysLeft === 0
                                    ? "Expires today"
                                    : expStatus.daysLeft === 1
                                      ? "Expires tomorrow"
                                      : `${expStatus.daysLeft} days left`
                                : "Standard shelf life"}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.div>

            {/* Footer CTA */}
            <motion.div
              variants={perf ? undefined : SHEET_ITEM_VARIANTS}
              className="px-4 sm:px-5 py-3.5 border-t border-slate-200/70 dark:border-white/[0.07] bg-white dark:bg-[#0c101b] flex items-center gap-2.5 pb-[max(0.95rem,env(safe-area-inset-bottom))] shrink-0"
            >
              {onAddBatch && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("medium");
                    onClose();
                    onAddBatch(product);
                  }}
                  className="px-4 py-3 rounded-2xl border border-slate-200/90 dark:border-white/10 bg-slate-100/85 dark:bg-white/[0.06] hover:bg-slate-200/80 dark:hover:bg-white/[0.11] text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Stock Batch
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("success");
                  onClose();
                }}
                className="flex-1 py-3 px-4 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-xs sm:text-sm shadow-lg shadow-indigo-500/25 flex items-center justify-center gap-1.5 transition-all active:scale-[0.98] cursor-pointer"
              >
                <Check className="w-4 h-4" />
                Done
              </button>
            </motion.div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}
